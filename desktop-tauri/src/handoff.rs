//! 같은 격리 서버에 연결된 Electron과 WebView2 사이의 인계와 복귀.
mod restore;
use crate::{
    runtime::Runtime,
    switch::{self, eval, wallpaper},
    Trial,
};
use serde_json::{json, Value};
use std::{
    fs,
    io::{Read, Write},
    os::windows::fs::MetadataExt,
    path::{Path, PathBuf},
    sync::{atomic::AtomicBool, Arc, Mutex},
};
use tauri::{AppHandle, Manager, WebviewUrl, WebviewWindow, WebviewWindowBuilder};
use windows::{
    core::PCWSTR,
    Win32::{
        Foundation::{LocalFree, HLOCAL},
        Security::Cryptography::{
            CryptProtectData, CryptUnprotectData, CRYPTPROTECT_UI_FORBIDDEN, CRYPT_INTEGER_BLOB,
        },
    },
};

type Result<T> = std::result::Result<T, &'static str>;
const INVALID: &str = "invalid";
const CONFLICT: &str = "conflict";
const LIMIT: u64 = 80 * 1024 * 1024;

fn protect(bytes: &[u8], seal: bool) -> Result<Vec<u8>> {
    let input = CRYPT_INTEGER_BLOB {
        cbData: bytes.len().try_into().map_err(|_| INVALID)?,
        pbData: bytes.as_ptr().cast_mut(),
    };
    let mut output = CRYPT_INTEGER_BLOB::default();
    // 사용자 계정 범위의 DPAPI. 원문과 복호화 오류 세부 정보는 기록하지 않는다.
    unsafe {
        if seal {
            CryptProtectData(
                &input,
                PCWSTR::null(),
                None,
                None,
                None,
                CRYPTPROTECT_UI_FORBIDDEN,
                &mut output,
            )
        } else {
            CryptUnprotectData(
                &input,
                None,
                None,
                None,
                None,
                CRYPTPROTECT_UI_FORBIDDEN,
                &mut output,
            )
        }
        .map_err(|_| INVALID)?;
        if output.pbData.is_null() {
            return Err(INVALID);
        }
        let result = std::slice::from_raw_parts(output.pbData, output.cbData as usize).to_vec();
        let _ = LocalFree(Some(HLOCAL(output.pbData.cast())));
        Ok(result)
    }
}

fn read(path: &Path) -> Result<Vec<u8>> {
    let info = fs::symlink_metadata(path).map_err(|_| INVALID)?;
    if !info.is_file() || info.file_attributes() & 0x400 != 0 || info.len() > LIMIT * 2 + 8192 {
        return Err(INVALID);
    }
    protect(&fs::read(path).map_err(|_| INVALID)?, false)
}

fn save(root: &Path, path: &Path, bytes: &[u8]) -> Result<()> {
    let stage = root.join("preview-transfer.tmp");
    let encoded = protect(bytes, true)?;
    let mut file = fs::File::create_new(&stage).map_err(|_| CONFLICT)?;
    file.write_all(&encoded)
        .and_then(|_| file.sync_all())
        .map_err(|_| INVALID)?;
    drop(file);
    if read(&stage)? != bytes {
        return Err(INVALID);
    }
    fs::rename(stage, path).map_err(|_| INVALID)
}

fn validate(page: &WebviewWindow, bundle: &Value) -> Result<()> {
    let saved = &bundle["settings"];
    let entries = saved.as_object().ok_or(INVALID)?;
    if entries.values().any(|v| !v.is_string()) {
        return Err(INVALID);
    }
    // 출처가 제공한 키 목록을 그대로 신뢰하지 않고 포트 변경과 같은 허용 목록으로 다시 거른다.
    let validate = format!(
        r#"((values) => {{
            const localStorage = new Proxy(values, {{
                get: (target, key) => key === "getItem" ? name => target[name] : target[key]
            }});
            return {};
        }})(JSON.parse({}))"#,
        include_str!("switch/snapshot.js")
            .trim()
            .trim_end_matches(';'),
        json!(saved.to_string())
    );
    if eval(page, &validate)? != *saved {
        return Err(INVALID);
    }
    let images = bundle["images"]
        .as_array()
        .filter(|a| a.len() <= 20)
        .ok_or(INVALID)?;
    for image in images {
        use base64::{engine::general_purpose::STANDARD, Engine};
        use sha2::{Digest, Sha256};
        let meta = &image["meta"];
        let mut hash = Sha256::new();
        let mut size = 0usize;
        for part in image["chunks"].as_array().ok_or(INVALID)? {
            let data = STANDARD
                .decode(part.as_str().ok_or(INVALID)?)
                .map_err(|_| INVALID)?;
            if data.len() > 384 * 1024 {
                return Err(INVALID);
            }
            hash.update(&data);
            size += data.len();
        }
        if size == 0
            || size > 25 * 1024 * 1024
            || meta["size"] != size
            || meta["hash"]
                != hash
                    .finalize()
                    .iter()
                    .map(|b| format!("{b:02x}"))
                    .collect::<String>()
        {
            return Err(INVALID);
        }
    }
    Ok(())
}

fn check_store(snapshot: &Value, store: &Value, pid: u32) -> Result<()> {
    // 기존 기록은 같은 프로세스에서만 허용한다.
    let matches = match snapshot.get("store") {
        Some(saved) => saved == store,
        None => snapshot["pid"] == pid,
    };
    if !matches {
        return Err(CONFLICT);
    }
    Ok(())
}

fn run(page: &WebviewWindow, root: &Path, runtime: &Runtime) -> Result<()> {
    let pending = root.join("preview-transfer.bin");
    let done = root.join("preview-transfer.done");
    if done.try_exists().map_err(|_| INVALID)? {
        return Err(CONFLICT);
    }
    let resume = pending.try_exists().map_err(|_| INVALID)?;
    let bytes = if resume {
        read(&pending)?
    } else {
        let mut data = Vec::new();
        std::io::stdin()
            .take(LIMIT + 1)
            .read_to_end(&mut data)
            .map_err(|_| INVALID)?;
        if data.len() as u64 > LIMIT {
            return Err(INVALID);
        }
        data
    };
    let mut bundle: Value = serde_json::from_slice(&bytes).map_err(|_| INVALID)?;
    let pid = runtime.attached_pid().ok_or(INVALID)?;
    let store = runtime.handoff_store()?;
    if resume {
        check_store(&bundle, &store, pid)?;
    } else if bundle["pid"] != pid {
        return Err(INVALID);
    }
    if bundle["format"] != 1
        || bundle["source"] != "electron"
        || bundle["port"] != runtime.port
        || bundle["scope"] != root.file_name().and_then(|v| v.to_str()).ok_or(INVALID)?
    {
        return Err(INVALID);
    }
    let url = format!("http://127.0.0.1:{}/api/v1/health", runtime.port);
    switch::ready(
        page,
        &format!(
            "location.href==={} && document.readyState==='complete'",
            json!(url)
        ),
    )?;
    bundle["store"] = store.clone();
    validate(page, &bundle)?;
    let saved = &bundle["settings"];
    let entries = saved.as_object().ok_or(INVALID)?;
    let current = switch::snapshot(page)?;
    if eval(page, "localStorage.length")? != current.as_object().ok_or(INVALID)?.len()
        || current
            .as_object()
            .unwrap()
            .iter()
            .any(|(k, v)| !resume || saved[k] != *v)
    {
        return Err(CONFLICT);
    }
    let images = bundle["images"]
        .as_array()
        .filter(|a| a.len() <= 20)
        .ok_or(INVALID)?;
    let expected: Vec<_> = images.iter().map(|i| i["meta"].clone()).collect();
    if entries.is_empty() && images.is_empty() {
        return Err(INVALID);
    }
    if let Some(text) = saved["relay-wallpaper"].as_str() {
        let selection: Value = serde_json::from_str(text).map_err(|_| INVALID)?;
        if selection["kind"] == "custom"
            && !expected.iter().any(|m| {
                m["id"]
                    == selection["id"]
                        .as_str()
                        .filter(|s| !s.is_empty())
                        .unwrap_or("custom")
            })
        {
            return Err(INVALID);
        }
    }
    let previous = wallpaper::inspect(page)?;
    if !previous.is_empty() && (!resume || previous != expected) {
        return Err(CONFLICT);
    }
    runtime.require_idle().map_err(|_| CONFLICT)?;
    if !resume {
        save(
            root,
            &pending,
            &serde_json::to_vec(&bundle).map_err(|_| INVALID)?,
        )?;
    }
    if previous.is_empty() && !images.is_empty() {
        wallpaper::restore(page, images, false)?;
    }
    if wallpaper::inspect(page)? != expected {
        return Err(INVALID);
    }
    if std::env::var("RELAY_TRIAL_CHECKPOINT").as_deref() == Ok("handoff-images") {
        return Err("paused");
    }
    let apply = format!(
        r#"(() => {{
        const values=JSON.parse({});
        const keys=Object.keys(values).sort((a,b)=>Number(a==="relay-wallpaper")-Number(b==="relay-wallpaper"));
        for (const key of keys) {{
            const current=localStorage.getItem(key);
            if(current===null) localStorage.setItem(key,values[key]);
            else if(current!==values[key]) return false;
        }}
        return true;
    }})()"#,
        json!(saved.to_string())
    );
    if eval(page, &apply)? != true
        || switch::snapshot(page)? != *saved
        || !runtime.active()
        || runtime.handoff_store()? != store
        || runtime.require_idle().is_err()
    {
        return Err(CONFLICT);
    }
    fs::rename(pending, done).map_err(|_| INVALID)?;
    Ok(())
}

pub fn open(
    app: &AppHandle,
    profile: PathBuf,
    runtime: Arc<Runtime>,
    returning: bool,
) -> tauri::Result<()> {
    let url =
        tauri::Url::parse(&format!("http://127.0.0.1:{}/api/v1/health", runtime.port)).unwrap();
    let target = url.clone();
    let root = profile.parent().unwrap().to_path_buf();
    app.manage(Trial {
        current: std::sync::RwLock::new(runtime.clone()),
        switching: AtomicBool::new(true),
        hidden: AtomicBool::new(true),
        profile: profile.clone(),
        data: root.join("data"),
        logs: root.join("logs"),
        live: false,
        opening: Mutex::new(()),
        migration: Mutex::default(),
    });
    let page = WebviewWindowBuilder::new(app, "handoff", WebviewUrl::External(url.clone()))
        .visible(false)
        .data_directory(profile.clone())
        .on_navigation(move |address| address == &target)
        .on_new_window(|_, _| tauri::webview::NewWindowResponse::Deny)
        .build()?;
    crate::origin::restrict(&page, url)?;
    let app = app.clone();
    std::thread::spawn(move || {
        let task = if returning { restore::run } else { run };
        let result = task(&page, profile.parent().unwrap(), &runtime);
        let code = match result {
            Ok(()) => 0,
            Err("paused") => 4,
            Err("conflict") => 5,
            Err("expired") => 8,
            Err("capacity") => 9,
            Err(_) => 6,
        };
        app.exit(code);
    });
    Ok(())
}
