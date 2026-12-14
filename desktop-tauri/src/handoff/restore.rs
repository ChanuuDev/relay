use super::*;
use serde_json::Map;

use std::{collections::BTreeSet, io::BufRead, os::windows::io::AsRawHandle};
use windows::Win32::{
    Foundation::HANDLE,
    Storage::FileSystem::{GetFileType, FILE_TYPE_PIPE},
};

type Items = Map<String, Value>;
const DRAFTS: &str = "relay-chat-drafts-v1";

fn merge(base: &Items, from: &Items, to: &Items) -> Result<Items> {
    let mut result = Items::new();
    for key in base
        .keys()
        .chain(from.keys())
        .chain(to.keys())
        .collect::<BTreeSet<_>>()
    {
        let (old, a, b) = (base.get(key), from.get(key), to.get(key));
        let chosen = if a == b || b == old {
            a
        } else if a == old {
            b
        } else {
            return Err(CONFLICT);
        };
        if let Some(value) = chosen {
            result.insert(key.clone(), value.clone());
        }
    }
    Ok(result)
}

fn settings(value: &Value) -> Result<(Items, Items)> {
    let mut keys = value.as_object().ok_or(INVALID)?.clone();
    if keys.values().any(|item| !item.is_string()) {
        return Err(INVALID);
    }
    let drafts = match keys.remove(DRAFTS) {
        None => Items::new(),
        Some(text) => serde_json::from_str(text.as_str().ok_or(INVALID)?).map_err(|_| INVALID)?,
    };
    Ok((keys, drafts))
}

fn images(rows: &Value) -> Result<Items> {
    let mut items = Items::new();
    for row in rows.as_array().ok_or(INVALID)? {
        let id = row["meta"]["id"].as_str().ok_or(INVALID)?;
        if items.insert(id.into(), row.clone()).is_some() {
            return Err(INVALID);
        }
    }
    Ok(items)
}

fn plan(base: &Value, from: &Value, to: &Value) -> Result<Value> {
    let (bk, bd) = settings(&base["settings"])?;
    let (fk, fd) = settings(&from["settings"])?;
    let (tk, td) = settings(&to["settings"])?;
    let mut keys = merge(&bk, &fk, &tk)?;
    let drafts = merge(&bd, &fd, &td)?;
    if drafts.len() > 60 {
        return Err("capacity");
    }
    let cutoff = (time::OffsetDateTime::now_utc().unix_timestamp_nanos() / 1_000_000) as i64
        - 30 * 86_400_000;
    for draft in drafts.values() {
        if draft["at"].as_i64().ok_or(INVALID)? < cutoff {
            return Err("expired");
        }
    }
    if !drafts.is_empty() {
        keys.insert(DRAFTS.into(), json!(Value::Object(drafts).to_string()));
    }
    let merged = merge(
        &images(&base["images"])?,
        &images(&from["images"])?,
        &images(&to["images"])?,
    )?;
    let bytes = merged
        .values()
        .try_fold(0u64, |n, item| {
            n.checked_add(item["meta"]["size"].as_u64()?)
        })
        .ok_or(INVALID)?;
    if merged.len() > 20 || bytes > 48 * 1024 * 1024 {
        return Err("capacity");
    }
    if let Some(text) = keys.get("relay-wallpaper") {
        let selection: Value =
            serde_json::from_str(text.as_str().ok_or(INVALID)?).map_err(|_| INVALID)?;
        if selection["kind"] == "custom"
            && !merged.contains_key(
                selection["id"]
                    .as_str()
                    .filter(|s| !s.is_empty())
                    .unwrap_or("custom"),
            )
        {
            return Err(CONFLICT);
        }
    }
    Ok(json!({"settings":keys,"images":merged.into_values().collect::<Vec<_>>()}))
}

fn source(page: &WebviewWindow) -> Result<Value> {
    let settings = switch::snapshot(page)?;
    let mut images = vec![];
    let mut total = 0;
    for (index, meta) in wallpaper::inspect(page)?.into_iter().enumerate() {
        let size = meta["size"].as_u64().ok_or(INVALID)? as usize;
        total += size;
        if total > 48 * 1024 * 1024 {
            return Err("capacity");
        }
        let mut chunks = vec![];
        for offset in (0..size).step_by(393216) {
            chunks.push(wallpaper::call(
                page,
                &format!("'chunk',{index},{offset},393216"),
            )?);
        }
        images.push(json!({"meta":meta,"chunks":chunks}));
    }
    if switch::snapshot(page)? != settings || wallpaper::call(page, "'verify'")? != true {
        return Err(CONFLICT);
    }
    Ok(json!({"settings":settings,"images":images}))
}

// 중단된 쓰기는 각 키가 복귀 전 또는 복귀 후 값인 경우에만 이어서 적용한다.
fn compatible(now: &Value, before: &Value, after: &Value) -> Result<()> {
    let keys = now["settings"].as_object().ok_or(INVALID)?;
    let old = before["settings"].as_object().ok_or(INVALID)?;
    let new = after["settings"].as_object().ok_or(INVALID)?;
    for key in keys.keys().chain(old.keys()).chain(new.keys()) {
        if keys.get(key) != old.get(key) && keys.get(key) != new.get(key) {
            return Err(CONFLICT);
        }
    }
    let actual = images(&now["images"])?;
    if actual != images(&before["images"])? && actual != images(&after["images"])? {
        return Err(CONFLICT);
    }
    Ok(())
}

// 각 방향의 마지막 원본이 다음 전환의 기준이다. 대상에만 남은 편집을 삭제로 오인하지 않는다.
fn previous(root: &Path) -> Result<(u64, Value)> {
    let mut generations = Vec::new();
    for file in fs::read_dir(root).map_err(|_| INVALID)? {
        let name = file.map_err(|_| INVALID)?.file_name();
        let name = name.to_string_lossy();
        if let Some(id) = name
            .strip_prefix("preview-cycle-")
            .and_then(|s| s.strip_suffix(".done"))
        {
            generations.push(id.parse::<u64>().map_err(|_| INVALID)?);
        }
    }
    generations.sort_unstable();
    if generations.iter().copied().ne(1..=generations.len() as u64) {
        return Err(CONFLICT);
    }
    let Some(&last) = generations.last() else {
        let base = serde_json::from_slice(&read(&root.join("preview-transfer.done"))?)
            .map_err(|_| INVALID)?;
        return Ok((1, base));
    };
    let mut record: Value =
        serde_json::from_slice(&read(&root.join(format!("preview-cycle-{last}.done")))?)
            .map_err(|_| INVALID)?;
    if record["generation"] != last || record["previous"] != last - 1 {
        return Err(CONFLICT);
    }
    Ok((last + 1, record["from"].take()))
}

fn apply_webview(page: &WebviewWindow, target: &Value, result: &Value) -> Result<()> {
    let rows = result["images"].as_array().ok_or(INVALID)?;
    if images(&target["images"])? != images(&result["images"])? {
        wallpaper::restore(page, rows, true)?;
        let mut expected: Vec<_> = rows.iter().map(|row| row["meta"].clone()).collect();
        expected.sort_by(|a, b| a["id"].as_str().cmp(&b["id"].as_str()));
        if wallpaper::inspect(page)? != expected {
            return Err(INVALID);
        }
    }
    if std::env::var("RELAY_TRIAL_CHECKPOINT").as_deref() == Ok("reenter-images") {
        return Err("paused");
    }
    if switch::snapshot(page)? != target["settings"] {
        return Err(CONFLICT);
    }
    let script = format!(
        r#"(() => {{
      const [old,next]=JSON.parse({});
      const keys=Array.from(new Set([...Object.keys(old),...Object.keys(next)]));
      keys.sort((a,b)=>Number(a==="relay-wallpaper")-Number(b==="relay-wallpaper"));
      for(const key of keys){{
        if (localStorage.getItem(key)!==(old[key]??null))return false;
        if (old[key]===next[key])continue;
        if (Object.hasOwn(next,key))localStorage.setItem(key,next[key]);
        else localStorage.removeItem(key);
      }}
      return true;
    }})()"#,
        json!(json!([target["settings"], result["settings"]]).to_string())
    );
    if eval(page, &script)? != true
        || switch::snapshot(page)? != result["settings"]
        || wallpaper::call(page, "'verify'")? != true
    {
        return Err(CONFLICT);
    }
    Ok(())
}

pub(super) fn run(page: &WebviewWindow, root: &Path, runtime: &Runtime) -> Result<()> {
    let pending = root.join("preview-return.bin");
    let reenter = std::env::args_os()
        .nth(1)
        .is_some_and(|a| a == "--trial-reenter");
    let (generation, baseline) = previous(root)?;
    let done = root.join(format!("preview-cycle-{generation}.done"));
    if reenter != (generation % 2 == 0)
        || root
            .join("preview-return.done")
            .try_exists()
            .map_err(|_| INVALID)?
    {
        return Err(CONFLICT);
    }
    let input = std::io::stdin();
    let output = std::io::stdout();
    // 설정과 초안은 내보내기 도구의 전용 파이프로만 전달한다.
    for handle in [input.as_raw_handle(), output.as_raw_handle()] {
        if unsafe { GetFileType(HANDLE(handle)) } != FILE_TYPE_PIPE {
            return Err(INVALID);
        }
    }
    let mut reader = input.lock();
    let mut bytes = Vec::new();
    reader
        .by_ref()
        .take(LIMIT + 1)
        .read_until(b'\n', &mut bytes)
        .map_err(|_| INVALID)?;
    if bytes.len() as u64 > LIMIT {
        return Err(INVALID);
    }
    let mut electron: Value = serde_json::from_slice(&bytes).map_err(|_| INVALID)?;
    let pid = runtime.attached_pid().ok_or(INVALID)?;
    if electron["pid"] != pid {
        return Err(INVALID);
    }
    let store = runtime.handoff_store()?;
    check_store(&baseline, &store, pid)?;
    electron["store"] = store.clone();
    for snapshot in [&baseline, &electron] {
        if snapshot["format"] != 1
            || (snapshot["source"] != "electron" && snapshot["source"] != "tauri")
            || snapshot["port"] != runtime.port
            || snapshot["scope"] != root.file_name().and_then(|s| s.to_str()).ok_or(INVALID)?
        {
            return Err(INVALID);
        }
    }
    let url = format!("http://127.0.0.1:{}/api/v1/health", runtime.port);
    switch::ready(
        page,
        &format!(
            "location.href==={} && document.readyState==='complete'",
            json!(url)
        ),
    )?;
    if electron["source"] != "electron"
        || baseline["source"] != if reenter { "tauri" } else { "electron" }
    {
        return Err(CONFLICT);
    }
    validate(page, &electron)?;
    let mut webview = source(page)?;
    for key in ["format", "scope", "port", "pid", "store"] {
        webview[key] = electron[key].clone();
    }
    webview["source"] = json!("tauri");
    let (from, target) = if reenter {
        (electron, webview)
    } else {
        (webview, electron)
    };
    let resume = pending.try_exists().map_err(|_| INVALID)?;
    let before = if resume {
        let mut saved: Value = serde_json::from_slice(&read(&pending)?).map_err(|_| INVALID)?;
        check_store(&saved["from"], &store, pid)?;
        saved["from"]["pid"] = json!(pid);
        saved["from"]["store"] = store.clone();
        if saved["generation"] != generation || saved["from"] != from {
            return Err(CONFLICT);
        }
        saved["before"].take()
    } else {
        target.clone()
    };
    let result = plan(&baseline, &from, &before)?;
    compatible(&target, &before, &result)?;
    if !runtime.active() || runtime.require_idle().is_err() || runtime.handoff_store()? != store {
        return Err(INVALID);
    }
    if !resume {
        let backup = serde_json::to_vec(
            &json!({"generation":generation,"previous":generation-1,"from":from,"before":before}),
        )
        .map_err(|_| INVALID)?;
        if backup.len() as u64 > LIMIT * 2 {
            return Err("capacity");
        }
        save(root, &pending, &backup)?;
    }
    if reenter {
        apply_webview(page, &target, &result)?;
        if !runtime.active() || runtime.require_idle().is_err() || runtime.handoff_store()? != store
        {
            return Err(CONFLICT);
        }
        fs::rename(pending, done).map_err(|_| INVALID)?;
        return Ok(());
    }
    let mut writer = output.lock();
    serde_json::to_writer(&mut writer, &result).map_err(|_| INVALID)?;
    writer
        .write_all(b"\n")
        .and_then(|_| writer.flush())
        .map_err(|_| INVALID)?;
    let mut ack = [0u8; 2];
    reader.read_exact(&mut ack).map_err(|_| INVALID)?;
    if &ack != b"ok" || runtime.require_idle().is_err() || runtime.handoff_store()? != store {
        return Err(CONFLICT);
    }
    fs::rename(pending, done).map_err(|_| INVALID)?;
    Ok(())
}
