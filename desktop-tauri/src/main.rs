#![cfg_attr(not(debug_assertions), windows_subsystem = "windows")]

mod dock;
mod origin;
mod pins;
mod process;
mod remote;
mod runtime;
mod setup;
use serde_json::{json, Value};
use std::{env, path::PathBuf, sync::Mutex};
use tauri::{
    webview::NewWindowResponse, AppHandle, Manager, Url, WebviewUrl, WebviewWindow,
    WebviewWindowBuilder,
};

struct Trial {
    runtime: std::sync::Arc<runtime::Runtime>,
    origin: String,
    profile: PathBuf,
    opening: Mutex<()>,
}

fn valid(id: &str) -> bool {
    id.len() <= 32
        && id.starts_with(|c: char| c.is_ascii_lowercase())
        && id
            .bytes()
            .all(|c| c.is_ascii_lowercase() || c.is_ascii_digit() || c == b'-')
}

fn route(label: &str) -> Option<String> {
    match label {
        "main" => Some("/".into()),
        "dock" => Some("/dock".into()),
        "panel" => Some("/dock-settings".into()),
        _ => label
            .strip_prefix("app-")
            .filter(|id| valid(id))
            .map(|id| format!("/?window={id}")),
    }
}

fn allowed(origin: &str, label: &str, url: &Url) -> bool {
    route(label).is_some_and(|path| url.as_str() == format!("{origin}{path}"))
}

fn authorize(window: &WebviewWindow, role: &str) -> Result<(), &'static str> {
    let label = window.label();
    if window.state::<Trial>().runtime.active()
        && (label == role || (role == "main" && label.starts_with("app-")))
        && allowed(
            &window.state::<Trial>().origin,
            label,
            &window.url().map_err(|_| "closed")?,
        )
    {
        Ok(())
    } else {
        Err("denied")
    }
}

fn create(app: &AppHandle, label: &str) -> Result<WebviewWindow, &'static str> {
    let trial = app.state::<Trial>();
    let target = format!("{}{}", trial.origin, route(label).ok_or("invalid")?);
    let url = Url::parse(&target).map_err(|_| "invalid")?;
    let handle = app.clone();
    let role = label.to_owned();
    let script = include_str!("bridge.js").replace("__TARGET__", &json!(target).to_string());
    let mut builder = WebviewWindowBuilder::new(app, label, WebviewUrl::External(url.clone()))
        .disable_drag_drop_handler()
        .title(format!("Relay Preview · {label}"))
        .data_directory(trial.profile.clone())
        .initialization_script(script)
        .on_navigation(move |url| {
            if url.as_str() != target {
                return false;
            }
            handle.state::<pins::Shelf>().reset_page(&role);
            true
        })
        .on_new_window(|_, _| NewWindowResponse::Deny)
        .inner_size(1000., 720.)
        .min_inner_size(420., 320.);
    if label == "dock" {
        let monitor = app.primary_monitor().ok().flatten().ok_or("monitor")?;
        let area = monitor.work_area();
        let scale = monitor.scale_factor();
        builder = builder
            .visible(false)
            .decorations(false)
            .transparent(true)
            .focusable(false)
            .focused(false)
            .skip_taskbar(true)
            .always_on_top(true)
            .resizable(false)
            .shadow(false)
            .min_inner_size(1., 1.)
            .inner_size(area.size.width as f64 / scale, 200.)
            .position(
                area.position.x as f64 / scale,
                (area.position.y as f64 + area.size.height as f64) / scale - 200.,
            );
    } else if label == "panel" {
        builder = builder.inner_size(800., 650.);
    }
    let window = builder.build().map_err(|_| "create")?;
    origin::restrict(&window, url.clone()).map_err(|_| "origin")?;
    if matches!(label, "dock" | "panel") {
        pins::attach(&window, url.to_string()).map_err(|_| "drop")?;
    }
    Ok(window)
}

#[tauri::command]
async fn open_app(window: WebviewWindow, id: String) -> Result<&'static str, &'static str> {
    authorize(&window, "main")?;
    open(window.app_handle(), &id)
}

fn open(app: &AppHandle, id: &str) -> Result<&'static str, &'static str> {
    if !valid(id) {
        return Err("invalid");
    }
    let trial = app.state::<Trial>();
    let _guard = trial.opening.lock().map_err(|_| "busy")?;
    let label = format!("app-{id}");
    if let Some(existing) = app.get_webview_window(&label) {
        existing
            .unminimize()
            .and_then(|_| existing.set_focus())
            .map_err(|_| "closed")?;
        Ok("focused")
    } else {
        create(app, &label)?;
        Ok("opened")
    }
}

#[tauri::command]
async fn dock(
    window: WebviewWindow,
    action: String,
    data: Value,
    scale: f64,
) -> Result<Value, &'static str> {
    authorize(&window, "dock")?;
    match action.as_str() {
        "ready" => {
            let apps = data.as_array().ok_or("invalid")?;
            if apps.is_empty() || !apps.iter().all(|v| v["id"].as_str().is_some_and(valid)) {
                return Err("invalid");
            }
            window.show().map_err(|_| "closed")?;
            Ok(json!({"pins":window.state::<pins::Shelf>().shown()}))
        }
        "shape" => {
            dock::shape(&window, data.as_array().ok_or("invalid")?, scale).map(|_| Value::Null)
        }
        "activate" => {
            open(window.app_handle(), data["app"].as_str().ok_or("invalid")?).map(Value::from)
        }
        _ => Err("denied"),
    }
}

#[tauri::command]
async fn panel(window: WebviewWindow, action: String) -> Result<Value, &'static str> {
    authorize(&window, "panel")?;
    match action.as_str() {
        "ready" => Ok(
            json!({"type":"state","mode":"dock","settings":{},"pins":window.state::<pins::Shelf>().shown(),"displays":[]}),
        ),
        "close" => window.close().map(|_| Value::Null).map_err(|_| "closed"),
        _ => Err("denied"),
    }
}

fn main() {
    let port: u16 = env::var("RELAY_TRIAL_PORT")
        .expect("use trial launcher")
        .parse()
        .unwrap();
    let profile = PathBuf::from(env::var_os("RELAY_TRIAL_PROFILE").expect("use trial launcher"));
    let context = tauri::generate_context!();
    let prepared =
        runtime::Runtime::prepare(&profile, port, context.package_info().version.to_string())
            .unwrap_or_else(reject);
    let lock = prepared.lock().unwrap_or_else(reject);
    let setup = env::var_os("RELAY_TRIAL_SETUP").is_some();
    let server = if setup {
        None
    } else {
        Some(prepared.start().unwrap_or_else(reject))
    };
    tauri::Builder::default()
        .invoke_system(include_str!("transport.js"))
        .manage(lock)
        .manage(pins::Shelf::default())
        .invoke_handler(tauri::generate_handler![
            open_app,
            dock,
            panel,
            pins::receive_drop,
            pins::commit_drop,
            setup::start_local,
            setup::revise_remote,
            setup::verify_remote,
            setup::start_remote
        ])
        .setup(move |app| {
            if let Some(runtime) = server {
                open_shell(app.handle(), profile, port, runtime)?;
            } else {
                setup::show(app.handle(), profile, port)?;
            }
            Ok(())
        })
        .run(context)
        .expect("preview");
}

fn reject<T>(reason: runtime::Failure) -> T {
    eprintln!("preview rejected: {reason:?}");
    std::process::exit(3)
}

fn open_shell(
    app: &AppHandle,
    profile: PathBuf,
    port: u16,
    runtime: std::sync::Arc<runtime::Runtime>,
) -> Result<(), Box<dyn std::error::Error>> {
    let origin = format!("http://127.0.0.1:{port}");
    app.manage(Trial {
        runtime,
        origin: origin.clone(),
        profile,
        opening: Mutex::new(()),
    });
    for (id, windows, permission) in [
        ("apps", vec!["main", "app-*"], "allow-open-app"),
        ("dock", vec!["dock"], "allow-dock"),
        ("panel", vec!["panel"], "allow-panel"),
    ] {
        let mut permissions = vec![permission];
        if id != "apps" {
            permissions.extend(["allow-receive-drop", "allow-commit-drop"]);
        }
        app.add_capability(
            json!({"identifier":id,"windows":windows,"local":false,
                    "remote":{"urls":[format!("{origin}/*")]},"permissions":permissions})
            .to_string(),
        )?;
    }
    for label in ["main", "app-notes", "app-chat", "dock", "panel"] {
        create(app, label).map_err(std::io::Error::other)?;
    }
    Ok(())
}

#[test]
fn bound_to_role_and_origin() {
    let base = "http://127.0.0.1:55001";
    let check = |url: &str| allowed(base, "app-new-1", &Url::parse(url).unwrap());
    assert!(check("http://127.0.0.1:55001/?window=new-1"));
    assert!(!check("http://127.0.0.1:55002/?window=new-1"));
    assert!(!check("http://127.0.0.1:55001/?window=new-1&window=new-1"));
    assert!(!valid("Notes") && !valid("../x") && !valid(&"x".repeat(33)));
}
