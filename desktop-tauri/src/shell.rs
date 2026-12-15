use crate::{
    role, valid,
    windows::{self, Preferences, Windows},
    Trial,
};
use serde_json::{json, Value};
use std::{
    sync::{
        atomic::{AtomicBool, Ordering},
        Arc,
    },
    thread,
    time::Duration,
};
use tauri::{AppHandle, Manager, PhysicalPosition, PhysicalSize, WebviewWindow};

fn prefs(app: &AppHandle) -> Preferences {
    app.state::<Windows>().preferences.lock().unwrap().clone()
}

fn mode(p: &Preferences) -> &'static str {
    if p.desktop() {
        "desktop"
    } else {
        "dock"
    }
}

pub fn sync(page: &WebviewWindow) {
    let p = prefs(page.app_handle());
    let top = p.dock.get("alwaysOnTop") != Some(&Value::Bool(false));
    let hide = p.dock.get("autoHide") == Some(&Value::Bool(true));
    let flags = format!(
        "{}{}panel",
        if top { "top " } else { "" },
        if hide { "hide " } else { "" }
    );
    let _=page.eval(format!("Object.assign(document.documentElement.dataset,{{desktopShell:'{}',desktopDock:'{flags}',desktopPopout:'1',desktopStartup:'{}'}})",mode(&p),u8::from(p.auto_launch)));
}

const RUN_KEY: &str = r"HKCU\Software\Microsoft\Windows\CurrentVersion\Run";

pub fn query_live_autostart() -> bool {
    use std::{
        os::windows::process::CommandExt,
        process::{Command, Stdio},
    };
    let Ok(exe) = std::env::current_exe() else {
        return false;
    };
    let Ok(output) = Command::new("reg.exe")
        .args(["query", RUN_KEY, "/v", "Relay"])
        .creation_flags(::windows::Win32::System::Threading::CREATE_NO_WINDOW.0)
        .stdin(Stdio::null())
        .stderr(Stdio::null())
        .stdout(Stdio::piped())
        .output()
    else {
        return false;
    };
    if !output.status.success() {
        return false;
    }
    let text = String::from_utf8_lossy(&output.stdout).to_ascii_lowercase();
    text.contains(&exe.to_string_lossy().to_ascii_lowercase())
}

fn set_live_autostart(on: bool) -> Result<(), &'static str> {
    use std::{
        os::windows::process::CommandExt,
        process::{Command, Stdio},
    };
    let mut cmd = Command::new("reg.exe");
    if on {
        let exe = std::env::current_exe().map_err(|_| "startup")?;
        let value = format!("\"{}\" --hidden", exe.display());
        cmd.args([
            "add", RUN_KEY, "/v", "Relay", "/t", "REG_SZ", "/d", &value, "/f",
        ]);
    } else {
        cmd.args(["delete", RUN_KEY, "/v", "Relay", "/f"]);
    }
    let status = cmd
        .creation_flags(::windows::Win32::System::Threading::CREATE_NO_WINDOW.0)
        .stdin(Stdio::null())
        .stdout(Stdio::null())
        .stderr(Stdio::null())
        .status()
        .map_err(|_| "startup")?;
    if status.success() || !on {
        Ok(())
    } else {
        Err("startup")
    }
}

pub fn startup(app: &AppHandle, on: bool) -> Result<(), &'static str> {
    let trial = app.state::<Trial>();
    let _guard = trial.opening.try_lock().map_err(|_| "busy")?;
    if trial.live && std::env::var_os("RELAY_HIDDEN_DESKTOP").is_none() {
        set_live_autostart(on)?;
    }
    let state = app.state::<Windows>();
    {
        let mut current = state.preferences.lock().unwrap();
        if current.auto_launch != on {
            let mut next = current.clone();
            next.auto_launch = on;
            state.store(&next)?;
            *current = next;
        }
    }
    for page in app.webview_windows().values() {
        if role(page) == "main" || role(page).starts_with("app-") {
            sync(page);
        }
    }
    if let Some(settings) = app.get_webview_window("port") {
        let _ = settings.eval("dispatchEvent(new Event('relay:startup-changed'))");
    }
    Ok(())
}

pub fn panel_state(app: &AppHandle) -> Value {
    let p = prefs(app);
    let primary = app.primary_monitor().ok().flatten();
    let displays:Vec<_>=app.available_monitors().unwrap_or_default().into_iter().enumerate().map(|(index,m)|{
        json!({"id":index,"name":m.name().map(String::as_str).unwrap_or("화면"),"width":m.size().width,"height":m.size().height,"primary":primary.as_ref().is_some_and(|p|p.position()==m.position())})
    }).collect();
    json!({"type":"state","mode":mode(&p),"settings":p.dock,"pins":app.state::<crate::pins::Shelf>().shown(),"displays":displays})
}

pub fn change(app: &AppHandle, change: &Value, reset: bool) -> Result<(), &'static str> {
    let trial = app.state::<Trial>();
    let _guard = trial.opening.try_lock().map_err(|_| "busy")?;
    if change["settings"] == true {
        let panel = match trial.window(app, "panel") {
            Some(panel) => panel,
            None => crate::create(app, "panel")?,
        };
        let _ = panel.unminimize();
        return panel.set_focus().map_err(|_| "panel");
    }
    let state = app.state::<Windows>();
    // 통합 화면에서 독바 모드로 바꿀 때 미저장 편집이나 보류 작업이 있으면 전환을 취소한다(E08).
    if !reset && change["mode"] == "dock" && state.preferences.lock().unwrap().desktop() {
        crate::dock::ensure(app)?;
        if let Some(main) = trial.window(app, "main") {
            if main.is_visible().unwrap_or(false)
                && crate::switch::eval(
                    &main,
                    "window.__previewSaving===false && dispatchEvent(new Event('relay:preview-freeze',{cancelable:true}))",
                )
                .ok()
                    != Some(Value::Bool(true))
            {
                let _ = main.show();
                let _ = main.unminimize();
                let _ = main.set_focus();
                return Err("unsaved");
            }
        }
    }
    {
        let mut current = state.preferences.lock().unwrap();
        let mut p = current.clone();
        if reset {
            let display = p.dock.get("displayId").cloned();
            p.dock.clear();
            if let Some(id) = display {
                p.dock.insert("displayId".into(), id);
            }
        } else {
            for (key, value) in change.as_object().ok_or("invalid")? {
                let value = match key.as_str() {
                    "mode" => {
                        p.dock_fallback = false;
                        p.integrated = match value.as_str() {
                            Some("desktop") => true,
                            Some("dock") => false,
                            _ => return Err("invalid"),
                        };
                        continue;
                    }
                    "alwaysOnTop" | "autoHide" | "labels" | "dots" | "bounce"
                        if value.is_boolean() =>
                    {
                        value.clone()
                    }
                    "displayId" if value.is_null() || value.as_u64().is_some_and(|id| id < 64) => {
                        value.clone()
                    }
                    "side"
                        if matches!(value.as_str(), Some("bottom" | "top" | "left" | "right")) =>
                    {
                        value.clone()
                    }
                    "align" if matches!(value.as_str(), Some("start" | "center" | "end")) => {
                        value.clone()
                    }
                    "speed" if matches!(value.as_str(), Some("slow" | "normal" | "fast")) => {
                        value.clone()
                    }
                    "stack" if matches!(value.as_str(), Some("list" | "grid")) => value.clone(),
                    "gap" | "size" | "magnify" | "fill" => {
                        let (min, max) = match key.as_str() {
                            "gap" => (0., 32.),
                            "size" => (32., 64.),
                            "magnify" => (100., 200.),
                            _ => (30., 100.),
                        };
                        json!(value.as_f64().ok_or("invalid")?.round().clamp(min, max) as u32)
                    }
                    "hidden" => json!(value
                        .as_array()
                        .ok_or("invalid")?
                        .iter()
                        .filter_map(Value::as_str)
                        .filter(|id| valid(id))
                        .take(32)
                        .collect::<Vec<_>>()),
                    _ => continue,
                };
                p.dock.insert(key.to_owned(), value);
            }
        }
        state.store(&p)?;
        *current = p;
    }
    if change["mode"] == "desktop" {
        trial
            .hidden
            .store(false, std::sync::atomic::Ordering::Release);
    }
    apply(app)?;
    if change["mode"] == "dock" {
        if let Some(main) = trial.window(app, "main") {
            main.hide().map_err(|_| "hide")?;
            trial
                .hidden
                .store(true, std::sync::atomic::Ordering::Release);
        }
    }
    Ok(())
}

pub fn show_current(app: &AppHandle) -> Result<(), &'static str> {
    match show_mode(app) {
        Err("offline") => crate::switch::settings(app),
        result => result,
    }
}

pub fn show_mode(app: &AppHandle) -> Result<(), &'static str> {
    let window = if let Some(wizard) = app.get_webview_window("wizard") {
        wizard
    } else {
        let trial = app.try_state::<Trial>().ok_or("startup")?;
        let _guard = trial.opening.lock().unwrap();
        if trial.switching() {
            return Err("busy");
        }
        let runtime = trial.runtime();
        if !runtime.active() && runtime.reconnect_if_suspended().is_err() {
            return Err("offline");
        }
        if prefs(app).desktop() {
            trial
                .hidden
                .store(false, std::sync::atomic::Ordering::Release);
            let main = trial.window(app, "main").ok_or("main")?;
            crate::origin::reopen_main(&main).map_err(|_| "offline")?;
            main
        } else {
            if !runtime.dock_load.lock().unwrap().is_ready() {
                // 기동·재시도 중에는 준비 신호를 받은 뒤 apply가 독바를 표시한다.
                return Ok(());
            }
            return trial
                .window(app, "dock")
                .ok_or("dock")?
                .show()
                .map_err(|_| "show");
        }
    };
    window
        .show()
        .and_then(|_| window.unminimize())
        .and_then(|_| window.set_focus())
        .map_err(|_| "show")
}

pub fn apply(app: &AppHandle) -> Result<(), &'static str> {
    let trial = app.state::<Trial>();
    let p = prefs(app);
    for page in app.webview_windows().values() {
        let label = role(page);
        if label == "main" || label.starts_with("app-") {
            sync(page);
        }
    }
    if let Some(panel) = trial.window(app, "panel") {
        let detail = panel_state(app);
        let _ = panel.eval(format!(
            "dispatchEvent(new CustomEvent('relay:panel-state',{{detail:{detail}}}))"
        ));
    }
    let Some(dock) = trial.window(app, "dock") else {
        return Ok(());
    };
    if p.desktop() {
        let main = match trial.window(app, "main") {
            Some(w) => w,
            None => crate::create(app, "main")?,
        };
        if !trial.hidden.load(std::sync::atomic::Ordering::Acquire) {
            main.show().map_err(|_| "show")?;
            main.unminimize().map_err(|_| "show")?;
        }
        dock.hide().map_err(|_| "hide")?;
    } else {
        if !trial.runtime().dock_load.lock().unwrap().is_ready() {
            return Ok(());
        }
        let monitor = p
            .dock
            .get("displayId")
            .and_then(Value::as_u64)
            .and_then(|id| app.available_monitors().ok()?.into_iter().nth(id as usize))
            .or_else(|| app.primary_monitor().ok().flatten())
            .ok_or("monitor")?;
        let area = monitor.work_area();
        let side = p
            .dock
            .get("side")
            .and_then(Value::as_str)
            .unwrap_or("bottom");
        let vertical = matches!(side, "left" | "right");
        let depth = (200. * monitor.scale_factor()).round() as u32;
        let (width, height) = if vertical {
            (depth, area.size.height)
        } else {
            (area.size.width, depth)
        };
        let mut pos = area.position;
        if side == "right" {
            pos.x += area.size.width.saturating_sub(width) as i32;
        }
        if side == "bottom" {
            pos.y += area.size.height.saturating_sub(height) as i32;
        }
        dock.set_size(PhysicalSize::new(width, height))
            .map_err(|_| "size")?;
        dock.set_position(PhysicalPosition::new(pos.x, pos.y))
            .map_err(|_| "position")?;
        dock.set_always_on_top(p.dock.get("alwaysOnTop") != Some(&Value::Bool(false)))
            .map_err(|_| "top")?;
        dock.show().map_err(|_| "show")?;
    }
    windows::schedule(app);
    Ok(())
}

// 자동 숨김일 때만 포인터가 작업 영역 가장자리를 지나는지 확인하고, 전체 화면 앱이 있으면 독바를 물린다.
pub fn watch_edge(app: &AppHandle) {
    let away = Arc::new(AtomicBool::new(false));
    {
        let app = app.clone();
        let away = away.clone();
        thread::spawn(move || {
            let mut last = false;
            loop {
                thread::sleep(Duration::from_secs(2));
                let trial = app.state::<Trial>();
                if trial.switching() {
                    continue;
                }
                let state = app.state::<Windows>();
                let (active_dock, always_on_top, auto_hide) = {
                    let p = state.preferences.lock().unwrap();
                    (
                        !p.desktop(),
                        p.dock.get("alwaysOnTop") != Some(&Value::Bool(false)),
                        p.dock.get("autoHide") == Some(&Value::Bool(true)),
                    )
                };
                let Some(dock) = trial.window(&app, "dock") else {
                    break;
                };
                if !active_dock || (!always_on_top && !auto_hide) {
                    if last {
                        last = false;
                        away.store(false, Ordering::Release);
                    }
                    continue;
                }
                let runtime = trial.runtime();
                if !runtime.active() {
                    continue;
                }
                let url = format!("http://127.0.0.1:{}/api/local/full-screen", runtime.port);
                let full = ureq::Agent::config_builder()
                    .timeout_global(Some(Duration::from_millis(1200)))
                    .build()
                    .new_agent()
                    .get(&url)
                    .call()
                    .ok()
                    .and_then(|mut r| r.body_mut().read_to_string().ok())
                    .and_then(|s| serde_json::from_str::<Value>(&s).ok())
                    .is_some_and(|v| v["fullScreen"] == Value::Bool(true));
                if full != last {
                    last = full;
                    away.store(full, Ordering::Release);
                    let _ = dock.set_always_on_top(!full && always_on_top);
                }
            }
        });
    }
    let app = app.clone();
    thread::spawn(move || {
        let mut previous = false;
        loop {
            thread::sleep(Duration::from_millis(90));
            let trial = app.state::<Trial>();
            if trial.switching() {
                continue;
            }
            crate::dock::tick(&app, &trial);
            let state = app.state::<Windows>();
            let (enabled, side) = {
                let p = state.preferences.lock().unwrap();
                let enabled = !p.desktop() && p.dock.get("autoHide") == Some(&Value::Bool(true));
                if !previous && !enabled {
                    continue;
                }
                (
                    enabled,
                    p.dock
                        .get("side")
                        .and_then(Value::as_str)
                        .map(str::to_owned),
                )
            };
            let Some(dock) = trial.window(&app, "dock") else {
                break;
            };
            let (Ok(cursor), Ok(pos), Ok(size)) = (
                app.cursor_position(),
                dock.outer_position(),
                dock.outer_size(),
            ) else {
                continue;
            };
            let x = cursor.x - pos.x as f64;
            let y = cursor.y - pos.y as f64;
            let width = size.width as f64;
            let height = size.height as f64;
            let edge = enabled
                && !away.load(Ordering::Acquire)
                && match side.as_deref() {
                    Some("left") => (0.0..height).contains(&y) && (-4.0..4.0).contains(&x),
                    Some("right") => {
                        (0.0..height).contains(&y) && (width - 4.0..width + 4.0).contains(&x)
                    }
                    Some("top") => (0.0..width).contains(&x) && (-4.0..4.0).contains(&y),
                    _ => (0.0..width).contains(&x) && (height - 4.0..height + 4.0).contains(&y),
                };
            if previous != edge {
                previous = edge;
                let _ = dock.eval(format!(
                    "dispatchEvent(new CustomEvent('relay:dock-edge',{{detail:{edge}}}))"
                ));
            }
        }
    });
}
