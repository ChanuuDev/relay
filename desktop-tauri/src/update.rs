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

// Only the requesting window can cancel, and only until the helper is ready.
static PREPARING: Mutex<Option<(String, PathBuf)>> = Mutex::new(None);

pub fn cancel(window: &WebviewWindow) -> Result<()> {
    cancel_for(window.label())
}

fn cancel_for(label: &str) -> Result<()> {
    let state = PREPARING.lock().map_err(|_| "helper")?;
    let (owner, marker) = state.as_ref().ok_or("late")?;
    if owner != label {
        return Err("denied");
    }
    std::fs::File::create_new(marker).map_err(|_| "helper")?;
    Ok(())
}

struct Download(PathBuf);
impl Drop for Download {
    fn drop(&mut self) {
        if let Ok(mut state) = PREPARING.lock() {
            state.take();
        }
        let _ = std::fs::remove_file(&self.0);
    }
}

// 직접 누른 업데이트는 다시 뜬 서버가 이어 읽는 봇 작업을 기다리지 않는다.
fn idle(status: &Value, manual: bool) -> Result<()> {
    if status["idle"] != true && !(manual && status["resumable"] == true) {
        return Err("busy");
    }
    if status["remote"] == true && (status["reachable"] != true || status["pending"] != 0) {
        return Err("pending");
    }
    Ok(())
}

fn install_guard() -> Result<std::sync::MutexGuard<'static, ()>> {
    INSTALL.try_lock().map_err(|_| "busy")
}

pub fn install(window: WebviewWindow, release: String, manual: bool) -> Result<()> {
    let _install = install_guard()?;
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
    idle(&runtime.status().map_err(|_| "server")?, manual)?;

    // 설치 도우미는 서명과 파일을 확인한 뒤 허가를 기다린다. 파이프가 끊기면 설치하지 않는다.
    let script: Vec<u8> = include_str!("update.ps1")
        .encode_utf16()
        .flat_map(u16::to_le_bytes)
        .collect();
    let shell = PathBuf::from(env::var_os("SystemRoot").ok_or("denied")?)
        .join("System32/WindowsPowerShell/v1.0/powershell.exe");
    let stamp = std::time::SystemTime::now()
        .duration_since(std::time::UNIX_EPOCH)
        .map_err(|_| "helper")?
        .as_nanos();
    let download =
        Download(env::temp_dir().join(format!("relay-cancel-{}-{stamp}", std::process::id())));
    *PREPARING.lock().map_err(|_| "helper")? =
        Some((window.label().to_owned(), download.0.clone()));
    let mut child = Command::new(shell)
        .args(["-NoProfile", "-NonInteractive", "-EncodedCommand"])
        .arg(STANDARD.encode(script))
        .env("RELAY_UPDATE_PARENT", std::process::id().to_string())
        .env("RELAY_UPDATE_RELEASE", release)
        .env("RELAY_UPDATE_CANCEL", &download.0)
        .env("RELAY_DATA_DIR", &trial.data)
        .env_remove("RELAY_RELEASE_FILE")
        .env_remove("PSModulePath")
        .creation_flags(CREATE_NO_WINDOW.0)
        .stdin(Stdio::piped())
        .stdout(Stdio::piped())
        .stderr(Stdio::null())
        .spawn()
        .map_err(|_| "helper")?;
    let reader = BufReader::new(child.stdout.take().ok_or("helper")?);
    let mut ready = false;
    for line in reader.lines() {
        let line = line.map_err(|_| "helper")?;
        if line.trim() == "ready" {
            ready = true;
            break;
        }
        if let Some(percent) = line
            .strip_prefix("progress ")
            .and_then(|n| n.trim().parse::<u8>().ok())
        {
            let _ = window.eval(&format!(
                "dispatchEvent(new CustomEvent('relay:update-progress',{{detail:{percent}}}))"
            ));
        }
    }
    PREPARING.lock().map_err(|_| "helper")?.take();
    if download.0.exists() {
        return Err("cancelled");
    }
    if !ready {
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
        idle(&runtime.status().map_err(|_| "server")?, manual)?;
        // Pass only window roles to the one restart, never URLs or document contents.
        let visible = frozen
            .iter()
            .any(|page| role(page) == "main" && page.is_visible().unwrap_or(true));
        let apps = frozen
            .iter()
            .filter_map(|page| role(page).strip_prefix("app-"))
            .filter(|id| crate::valid(id))
            .collect::<Vec<_>>()
            .join(",");
        let install = format!(
            "install {} {apps}\r\n",
            if visible { "visible" } else { "hidden" }
        );
        app.state::<Windows>().save_open(app);
        // 설치 파일이 기존 서버의 포트와 자료 폴더를 보존해 재시작한다.
        runtime.on_quit(true).map_err(|_| "server")?;
        child
            .stdin
            .take()
            .ok_or("helper")?
            .write_all(install.as_bytes())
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
fn concurrent_window_update_and_cancel() {
    let first = install_guard().unwrap();
    let download =
        Download(env::temp_dir().join(format!("relay-test-cancel-{}", std::process::id())));
    *PREPARING.lock().unwrap() = Some(("p1-main".into(), download.0.clone()));
    std::thread::spawn(|| {
        assert_eq!(install_guard().unwrap_err(), "busy");
        assert_eq!(cancel_for("p1-app-settings"), Err("denied"));
    })
    .join()
    .unwrap();
    assert!(!download.0.exists());
    cancel_for("p1-main").unwrap();
    assert!(download.0.exists());
    drop(download);
    assert_eq!(cancel_for("p1-main"), Err("late"));
    drop(first);
    assert!(install_guard().is_ok());
}

#[test]
fn update_requires_idle_and_empty_outbox() {
    use serde_json::json;
    assert!(idle(&json!({"idle":true,"remote":false}), false).is_ok());
    assert!(idle(&json!({"idle":false,"remote":false}), false).is_err());
    assert!(idle(
        &json!({"idle":true,"remote":true,"pending":0,"reachable":true}),
        false
    )
    .is_ok());
    // 이어지는 봇 작업은 직접 누른 업데이트만 넘긴다. 알리지 않는 옛 서버와 끊기는 일은 기다린다.
    let working = json!({"idle":false,"resumable":true,"remote":false});
    assert!(idle(&working, true).is_ok());
    assert!(idle(&working, false).is_err());
    assert!(idle(&json!({"idle":false,"resumable":false}), true).is_err());
    assert!(idle(&json!({"idle":false}), true).is_err());
    for status in [
        json!({"pending":1,"reachable":true}),
        json!({"pending":0,"reachable":false}),
        json!({"reachable":true}),
    ] {
        let mut value = status;
        value["idle"] = true.into();
        value["remote"] = true.into();
        assert!(idle(&value, false).is_err());
        assert!(idle(&value, true).is_err());
    }
}
