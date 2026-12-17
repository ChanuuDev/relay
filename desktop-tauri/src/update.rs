use crate::{role, switch, windows::Windows, Trial};
use base64::{engine::general_purpose::STANDARD, Engine};
use serde_json::Value;
use std::{
    env,
    io::{BufRead, BufReader, Write},
    os::windows::process::CommandExt,
    path::PathBuf,
    process::{Command, Stdio},
    sync::Mutex,
};
use tauri::{Manager, WebviewWindow};
use windows::Win32::System::Threading::CREATE_NO_WINDOW;

static INSTALL: Mutex<()> = Mutex::new(());
type Result<T> = std::result::Result<T, &'static str>;

fn idle(status: &Value) -> Result<()> {
    if status["idle"] != true {
        return Err("busy");
    }
    if status["remote"] == true && (status["reachable"] != true || status["pending"] != 0) {
        return Err("pending");
    }
    Ok(())
}

pub fn install(window: WebviewWindow, release: String) -> Result<()> {
    let _install = INSTALL.try_lock().map_err(|_| "busy")?;
    let app = window.app_handle();
    let trial = app.state::<Trial>();
    let path = PathBuf::from(env::var_os("LOCALAPPDATA").ok_or("denied")?)
        .join("Programs/RelayTauri/Relay.exe");
    if !trial.live
        || crate::stage::staging().is_some()
        || !matches!(role(&window), "main" | "app-settings")
        || env::current_exe()
            .map_err(|_| "denied")?
            .canonicalize()
            .ok()
            != Some(path.canonicalize().map_err(|_| "denied")?)
        || release.len() > 120
        || !release.starts_with("r-")
        || !release
            .bytes()
            .all(|c| c.is_ascii_alphanumeric() || b"-._".contains(&c))
    {
        return Err("denied");
    }
    let runtime = trial.runtime();
    idle(&runtime.status().map_err(|_| "server")?)?;

    // 설치 도우미는 서명과 파일을 확인한 뒤 허가를 기다린다. 파이프가 끊기면 설치하지 않는다.
    let script: Vec<u8> = include_str!("update.ps1")
        .encode_utf16()
        .flat_map(u16::to_le_bytes)
        .collect();
    let shell = PathBuf::from(env::var_os("SystemRoot").ok_or("denied")?)
        .join("System32/WindowsPowerShell/v1.0/powershell.exe");
    let mut child = Command::new(shell)
        .args(["-NoProfile", "-NonInteractive", "-EncodedCommand"])
        .arg(STANDARD.encode(script))
        .env("RELAY_UPDATE_PARENT", std::process::id().to_string())
        .env("RELAY_UPDATE_RELEASE", release)
        .env("RELAY_DATA_DIR", &trial.data)
        .env_remove("RELAY_RELEASE_FILE")
        .env_remove("PSModulePath")
        .creation_flags(CREATE_NO_WINDOW.0)
        .stdin(Stdio::piped())
        .stdout(Stdio::piped())
        .stderr(Stdio::null())
        .spawn()
        .map_err(|_| "helper")?;
    let mut line = String::new();
    BufReader::new(child.stdout.take().ok_or("helper")?)
        .read_line(&mut line)
        .map_err(|_| "helper")?;
    if line.trim() != "ready" {
        return Err("download");
    }
    let _opening = trial.opening.try_lock().map_err(|_| "busy")?;
    crate::authorize(&window, "main")?;
    let mut frozen = Vec::<WebviewWindow>::new();
    let result = (|| {
        for page in app
            .webview_windows()
            .into_values()
            .filter(|p| role(p) == "main" || role(p).starts_with("app-"))
        {
            frozen.push(page.clone());
            if switch::eval(
                &page,
                r#"(() => {
                const root = document.documentElement;
                if (root.inert || window.__previewSaving !== false ||
                    !dispatchEvent(new Event('relay:update-freeze', {cancelable:true}))) return false;
                root.dataset.updating = '1';
                return root.inert = true;
            })()"#,
            )? != true
            {
                return Err("unsaved");
            }
        }
        idle(&runtime.status().map_err(|_| "server")?)?;
        app.state::<Windows>().save_open(app);
        // 설치 파일이 기존 서버의 포트와 자료 폴더를 보존해 재시작한다.
        runtime.on_quit(true).map_err(|_| "server")?;
        child
            .stdin
            .take()
            .ok_or("helper")?
            .write_all(b"install\r\n")
            .map_err(|_| "helper")?;
        app.exit(0);
        Ok(())
    })();
    if result.is_err() {
        for page in frozen {
            let _ = page.eval("if(document.documentElement.dataset.updating){delete document.documentElement.dataset.updating;document.documentElement.inert=false}");
        }
    }
    result
}

#[test]
fn update_requires_idle_and_empty_outbox() {
    use serde_json::json;
    assert!(idle(&json!({"idle":true,"remote":false})).is_ok());
    assert!(idle(&json!({"idle":false,"remote":false})).is_err());
    assert!(idle(&json!({"idle":true,"remote":true,"pending":0,"reachable":true})).is_ok());
    for status in [
        json!({"pending":1,"reachable":true}),
        json!({"pending":0,"reachable":false}),
        json!({"reachable":true}),
    ] {
        let mut value = status;
        value["idle"] = true.into();
        value["remote"] = true.into();
        assert!(idle(&value).is_err());
    }
}
