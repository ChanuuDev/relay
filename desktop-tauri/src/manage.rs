use crate::{role, switch, windows::Windows, Trial};
use serde_json::Value;
use std::{fs, io::Write, os::windows::fs::MetadataExt};
use tauri::{AppHandle, Manager, WebviewWindow};

const BUSY: &str = "다른 작업이 진행 중입니다. 잠시 후 다시 시도하세요.";
const DENIED: &str = "서버 설정 창에서만 사용할 수 있습니다.";
const UNAVAILABLE: &str = "서버 상태를 확인할 수 없습니다. 다시 연결해 주세요.";
pub const WORKING: &str = "봇 작업이 끝났는지 확인한 뒤 다시 시도하세요.";

pub fn change_error(error: crate::runtime::Failure, fallback: &'static str) -> &'static str {
    if error == crate::runtime::Failure::ActiveWork {
        WORKING
    } else {
        fallback
    }
}

fn directory(app: &AppHandle, kind: &str) -> Result<std::path::PathBuf, &'static str> {
    let trial = app.state::<Trial>();
    let path = match kind {
        "data" => trial.data.clone(),
        "logs" => trial.logs.clone(),
        _ => return Err(DENIED),
    };
    if kind == "logs" && !path.exists() {
        fs::create_dir(&path).map_err(|_| "로그 폴더를 만들 수 없습니다.")?;
    }
    if !fs::symlink_metadata(&path).is_ok_and(|m| m.is_dir() && m.file_attributes() & 0x400 == 0) {
        return Err(DENIED);
    }
    Ok(path)
}

pub fn folder(app: &AppHandle, kind: &str) -> Result<(), &'static str> {
    let path = directory(app, kind)?;
    let owner = app
        .get_webview_window("port")
        .or_else(|| app.state::<Trial>().window(app, "main"))
        .ok_or(DENIED)?;
    crate::pins::stack::launch(&owner, &path).map_err(|_| "폴더를 열지 못했습니다.")
}

fn record(app: &AppHandle, action: &str, ok: bool) {
    let Ok(dir) = directory(app, "logs") else {
        return;
    };
    let file = dir.join("preview.log");
    if let Ok(info) = fs::symlink_metadata(&file) {
        if !info.is_file() || info.file_attributes() & 0x400 != 0 {
            return;
        }
        if info.len() > 512 * 1024 && fs::rename(&file, dir.join("preview.previous.log")).is_err() {
            return;
        }
    }
    if let Ok(mut log) = fs::OpenOptions::new().create(true).append(true).open(file) {
        let _ = writeln!(
            log,
            "{} {} {}",
            time::OffsetDateTime::now_utc().unix_timestamp(),
            action,
            if ok { "ok" } else { "failed" }
        );
    }
}

pub fn maintenance(app: &AppHandle, action: &str) -> Result<(), &'static str> {
    let trial = app.state::<Trial>();
    let _guard = trial.opening.try_lock().map_err(|_| BUSY)?;
    let runtime = trial.runtime();
    let result = match action {
        "restart" => {
            if runtime.owned() {
                for page in app
                    .webview_windows()
                    .values()
                    .filter(|p| role(p) == "main" || role(p).starts_with("app-"))
                {
                    if switch::eval(page,"window.__previewSaving===false && dispatchEvent(new Event('relay:preview-freeze',{cancelable:true}))").ok()!=Some(Value::Bool(true)){
                        return Err("저장이나 편집을 마친 뒤 다시 시도하세요.");
                    }
                }
            }
            runtime.restart().map_err(|e| change_error(e, UNAVAILABLE))
        }
        "flush" => runtime
            .flush()
            .map_err(|_| "전송 결과를 확인할 수 없습니다. 대기열을 확인하세요."),
        _ => return Err(DENIED),
    };
    record(app, action, result.is_ok());
    result
}

#[tauri::command]
pub async fn manage_server(
    window: WebviewWindow,
    action: String,
    enabled: Option<bool>,
    input: Option<crate::remote::Input>,
) -> Result<Value, &'static str> {
    if window.label() != "port"
        || window.url().map_err(|_| DENIED)?.as_str() != "http://tauri.localhost/port.html"
    {
        return Err(DENIED);
    }
    let app = window.app_handle();
    let trial = app.state::<Trial>();
    if trial.switching() {
        return Err(BUSY);
    }
    let state = app.state::<Windows>();
    match action.as_str() {
        "status" => {}
        "startup" => crate::shell::startup(app, enabled.ok_or(DENIED)?)
            .map_err(|_| "시작 설정을 저장하지 못했습니다.")?,
        "preview" | "migrate" => {
            if trial.live {
                return Err(DENIED);
            }
            let _guard = trial.opening.try_lock().map_err(|_| BUSY)?;
            let result = trial.runtime().migrate(&trial, action == "preview");
            record(app, &action, result.is_ok());
            return result;
        }
        "centralChat" => {
            if !trial.live || input.is_some() {
                return Err(DENIED);
            }
            let _guard = trial.opening.try_lock().map_err(|_| BUSY)?;
            let result = trial.runtime().enable_central_chat(app);
            record(app, &action, result.is_ok());
            result?;
        }
        "local" | "remote" => {
            let _guard = trial.opening.try_lock().map_err(|_| BUSY)?;
            if (action == "remote") != input.is_some() {
                return Err(DENIED);
            }
            trial.migration.lock().unwrap().take();
            let result = trial.runtime().change_mode(app, input);
            record(app, &action, result.is_ok());
            result?;
        }
        "hooks" | "skills" => {
            let _guard = trial.opening.try_lock().map_err(|_| BUSY)?;
            let report = trial.runtime().install_integration(action == "hooks");
            record(
                app,
                &action,
                report.as_ref().is_ok_and(|r| r["skipped"] == 0),
            );
            return report.map_err(|_| {
                if action == "hooks" {
                    "시험 훅 설치 결과를 확인하지 못했습니다."
                } else {
                    "시험 스킬 설치 결과를 확인하지 못했습니다."
                }
            });
        }
        "restart" | "flush" => maintenance(app, &action)?,
        "logs" | "data" => {
            folder(app, &action)?;
            return Ok(Value::Null);
        }
        "quit" => {
            let runtime = trial.runtime();
            if runtime.owned() && !state.preferences.lock().unwrap().keep_server_running {
                runtime
                    .require_idle()
                    .map_err(|e| change_error(e, UNAVAILABLE))?;
            }
            if !crate::tray::request_quit(app) {
                return Err("트레이에 종료 요청을 보내지 못했습니다.");
            }
            return Ok(Value::Null);
        }
        "tray" | "keepServerRunning" => {
            let mut prefs = state.preferences.lock().unwrap();
            let mut next = prefs.clone();
            let enabled = enabled.ok_or(DENIED)?;
            if action == "tray" {
                next.quit_on_close = !enabled;
            } else {
                next.keep_server_running = enabled;
            }
            state
                .store(&next)
                .map_err(|_| "설정을 저장하지 못했습니다.")?;
            *prefs = next;
        }
        "main" => {
            crate::shell::show_mode(app).map_err(|_| UNAVAILABLE)?;
            window.close().map_err(|_| DENIED)?;
            return Ok(Value::Null);
        }
        _ => return Err(DENIED),
    }
    let mut status = trial.runtime().status().map_err(|_| UNAVAILABLE)?;
    let prefs = state.preferences.lock().unwrap();
    status["tray"] = Value::Bool(!prefs.quit_on_close);
    status["keepServerRunning"] = Value::Bool(prefs.keep_server_running);
    status["startup"] = Value::Bool(prefs.auto_launch);
    status["canRegister"] = Value::Bool(trial.live || crate::remote::endpoint().is_some());
    if trial.live {
        status["connection"] = trial.runtime().connection_settings()?;
    }
    Ok(status)
}
