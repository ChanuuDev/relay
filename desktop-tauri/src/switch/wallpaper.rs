use super::{eval, ready, Result, UNSAVED};
use serde_json::{json, Value};
use tauri::WebviewWindow;

pub(crate) fn call(page: &WebviewWindow, command: &str) -> Result<Value> {
    if eval(page, &format!("window.__relayWallpapers.run({command})"))? != true {
        return Err(UNSAVED);
    }
    ready(
        page,
        "window.__relayWallpapers.status==='ready'?true:window.__relayWallpapers.status",
    )?;
    eval(page, "window.__relayWallpapers.result")
}

pub(crate) fn inspect(page: &WebviewWindow) -> Result<Vec<Value>> {
    if eval(page, include_str!("../wallpaper.js"))? != true {
        return Err(UNSAVED);
    }
    let assets = call(page, "'inspect'")?;
    assets.as_array().cloned().ok_or(UNSAVED)
}

pub(super) fn verify(page: &WebviewWindow) -> Result<()> {
    if call(page, "'verify'")? != true {
        return Err(UNSAVED);
    }
    Ok(())
}

pub(crate) fn rollback(page: &WebviewWindow) {
    let _ = call(page, "'rollback'");
}

pub(crate) fn restore(page: &WebviewWindow, images: &[Value], replace: bool) -> Result<()> {
    for image in images {
        for part in image["chunks"].as_array().ok_or(UNSAVED)? {
            if eval(page, &format!("window.__relayWallpapers.append({part})"))? != true {
                return Err(UNSAVED);
            }
        }
        if eval(
            page,
            &format!(
                "window.__relayWallpapers.finish(JSON.parse({}))",
                json!(image["meta"].to_string())
            ),
        )? != true
        {
            return Err(UNSAVED);
        }
    }
    if call(page, if replace { "'replace'" } else { "'save'" })? != true {
        return Err(UNSAVED);
    }
    Ok(())
}

pub(super) fn copy(source: &WebviewWindow, target: &WebviewWindow, images: &[Value]) -> Result<()> {
    // WebView2 콜백 하나에 전체 파일을 싣지 않는다. 각 조각은 대상 창에서 바로 Blob으로 조립한다.
    const CHUNK: usize = 384 * 1024;
    for (index, image) in images.iter().enumerate() {
        let size = image["size"]
            .as_u64()
            .filter(|n| *n > 0 && *n <= 25 * 1024 * 1024)
            .ok_or(UNSAVED)? as usize;
        for offset in (0..size).step_by(CHUNK) {
            let part = call(source, &format!("'chunk',{index},{offset},{CHUNK}"))?;
            if part
                .as_str()
                .is_none_or(|s| s.len() != (size - offset).min(CHUNK).div_ceil(3) * 4)
                || eval(target, &format!("window.__relayWallpapers.append({part})"))? != true
            {
                return Err(UNSAVED);
            }
        }
        if eval(
            target,
            &format!(
                "window.__relayWallpapers.finish(JSON.parse({}))",
                json!(image.to_string())
            ),
        )? != true
        {
            return Err(UNSAVED);
        }
    }
    if call(target, "'save'")? != true {
        return Err(UNSAVED);
    }
    Ok(())
}
