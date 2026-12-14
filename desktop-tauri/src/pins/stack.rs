use super::{Shelf, Target};
use crate::{windows::Windows, Trial};
use serde_json::{json, Value};
use std::{
    path::{Path, PathBuf},
    sync::Mutex,
};
use tauri::{AppHandle, Manager, PhysicalPosition, WebviewWindow};
use windows::{
    core::{w, HSTRING},
    Win32::UI::{Shell::ShellExecuteW, WindowsAndMessaging::SW_SHOWNORMAL},
};

#[derive(Default)]
pub struct Stack(Mutex<View>);
#[derive(Default)]
struct View {
    id: String,
    turn: u64,
    folders: Vec<PathBuf>,
    entries: Vec<Item>,
    anchor: (f64, f64),
}
#[derive(Clone)]
enum Item {
    App(String),
    File(PathBuf),
}

pub fn current(app: &AppHandle) -> Option<String> {
    let stack = app.state::<Stack>();
    let view = stack.0.lock().unwrap();
    (!view.id.is_empty()).then(|| view.id.clone())
}

pub fn fold(app: &AppHandle) {
    let state = app.state::<Stack>();
    {
        let mut view = state.0.lock().unwrap();
        if view.id.is_empty() {
            return;
        }
        *view = View {
            turn: view.turn + 1,
            ..Default::default()
        };
    }
    if let Some(page) = app.state::<Trial>().window(app, "stack") {
        let _ = page.hide();
        let _ =
            page.eval("dispatchEvent(new CustomEvent('relay:panel-state',{detail:{type:'fold'}}))");
    }
    crate::windows::schedule(app);
}

fn launch(w: &WebviewWindow, path: &Path) -> Result<(), &'static str> {
    if !path.is_absolute() || !path.exists() {
        return Err("missing");
    }
    let file = HSTRING::from(path.as_os_str());
    let owner = w.hwnd().map_err(|_| "closed")?;
    let (tx, rx) = std::sync::mpsc::channel();
    let hwnd = owner.0 as usize;
    w.run_on_main_thread(move || unsafe {
        let owner = windows::Win32::Foundation::HWND(hwnd as _);
        let result = ShellExecuteW(Some(owner), w!("open"), &file, None, None, SW_SHOWNORMAL);
        let _ = tx.send(result.0 as usize > 32);
    })
    .map_err(|_| "closed")?;
    rx.recv().ok().filter(|ok| *ok).map(|_| ()).ok_or("open")
}

pub fn open_external(w: &WebviewWindow, id: &str) -> Result<Value, &'static str> {
    let shelf = w.state::<Shelf>();
    let root = shelf.root.as_ref().ok_or("storage")?;
    let path = shelf
        .pins
        .lock()
        .unwrap()
        .iter()
        .find(|p| p.id == id)
        .and_then(|p| p.path(root))
        .ok_or("pin")?;
    launch(w, &path)?;
    Ok(Value::Null)
}

fn basename(path: &Path) -> String {
    path.file_name()
        .and_then(|s| s.to_str())
        .unwrap_or("폴더")
        .to_owned()
}

fn render(w: &WebviewWindow) -> Result<(), &'static str> {
    let state = w.state::<Stack>();
    let shelf = w.state::<Shelf>();
    let prefs = w
        .state::<Windows>()
        .preferences
        .lock()
        .unwrap()
        .dock
        .clone();
    let mut view = state.0.lock().unwrap();
    if view.id.is_empty() {
        return Ok(());
    }
    let mut entries = vec![];
    let mut shown = vec![];
    let mut more = 0;
    let title;
    let group;
    if let Some(dir) = view.folders.last() {
        group = false;
        title = basename(dir);
        let mut files = std::fs::read_dir(dir)
            .map_err(|_| "folder")?
            .flatten()
            .map(|e| {
                (
                    e.file_type().is_ok_and(|t| t.is_dir()),
                    e.file_name().to_string_lossy().into_owned(),
                    e.path(),
                )
            })
            .collect::<Vec<_>>();
        files.sort_by_cached_key(|(dir, name, _)| (!*dir, name.to_lowercase()));
        more = files.len().saturating_sub(200);
        for (folder, name, path) in files.into_iter().take(200) {
            shown.push(json!({"name":name,"kind":if folder{"folder"}else{"file"}}));
            entries.push(Item::File(path));
        }
    } else {
        group = true;
        let pins = shelf.pins.lock().unwrap();
        let root = shelf.root.as_ref().ok_or("storage")?;
        let parent = pins.iter().find(|p| p.id == view.id).ok_or("pin")?;
        title = parent.name.clone().unwrap_or_else(|| "새 폴더".into());
        for p in pins.iter().filter(|p| p.parent.as_ref() == Some(&view.id)) {
            if let Target::App(id) = &p.target {
                entries.push(Item::App(id.clone()));
                shown.push(json!({"name":id,"kind":"app","app":id}));
            } else if let Some(path) = p.path(root) {
                let name = p.name.clone().unwrap_or_else(|| match &p.target {
                    Target::Link(url) => url.host_str().unwrap_or("링크").to_owned(),
                    Target::Shortcut(file) => basename(file),
                    _ => basename(&path),
                });
                shown.push(json!({"name":name,"kind":if path.is_dir(){"folder"}else{"file"}}));
                entries.push(Item::File(path));
            }
        }
    }
    view.entries = entries;
    view.turn += 1;
    let detail = json!({"type":"stack","turn":view.turn,"title":title,"group":group,"back":view.folders.len()>if view.id.starts_with("group-"){0}else{1},
        "side":prefs.get("side").and_then(Value::as_str).unwrap_or("bottom"),"layout":prefs.get("stack").and_then(Value::as_str).unwrap_or("grid"),
        "anchor":{"x":view.anchor.0,"y":view.anchor.1},"entries":shown,"more":more,"appear":true});
    drop(view);
    w.eval(format!(
        "dispatchEvent(new CustomEvent('relay:panel-state',{{detail:{detail}}}))"
    ))
    .map_err(|_| "stack")
}

pub fn toggle(w: &WebviewWindow, data: &Value, scale: f64) -> Result<Value, &'static str> {
    let app = w.app_handle();
    let trial = app.state::<Trial>();
    let _guard = trial.opening.try_lock().map_err(|_| "busy")?;
    let id = data["id"].as_str().ok_or("id")?;
    let shelf = app.state::<Shelf>();
    let pin = shelf
        .pins
        .lock()
        .unwrap()
        .iter()
        .find(|p| p.id == id && p.parent.is_none())
        .cloned()
        .ok_or("pin")?;
    let closing = current(app).as_deref() == Some(id);
    fold(app);
    if closing {
        return Ok(Value::Null);
    }
    let mut folders = vec![];
    if let Some(path) = pin.path(shelf.root.as_ref().ok_or("storage")?) {
        if !path.is_dir() {
            launch(w, &path)?;
            return Ok(Value::Null);
        }
        folders.push(path);
    } else if !matches!(pin.target, Target::Group) {
        return Err("target");
    }
    let monitor = w.current_monitor().ok().flatten().ok_or("display")?;
    let area = monitor.work_area();
    let pos = w.outer_position().map_err(|_| "position")?;
    let rect = &data["rect"];
    let coord = |key: &str| rect[key].as_f64().unwrap_or(0.).clamp(-32000., 32000.);
    let s = scale.clamp(0.5, 8.);
    let x = pos.x as f64 + (coord("x") + coord("width") / 2.) * s;
    let y = pos.y as f64 + (coord("y") + coord("height") / 2.) * s;
    let page = match trial.window(app, "stack") {
        Some(page) => page,
        None => crate::create(app, "stack")?,
    };
    let size = page.outer_size().map_err(|_| "size")?;
    let prefs = app
        .state::<Windows>()
        .preferences
        .lock()
        .unwrap()
        .dock
        .clone();
    let (width, height) = (size.width as f64, size.height as f64);
    let (left, top) = match prefs.get("side").and_then(Value::as_str) {
        Some("top") => (x - width / 2., y + coord("height") * s / 2.),
        Some("left") => (x + coord("width") * s / 2., y - height / 2.),
        Some("right") => (x - coord("width") * s / 2. - width, y - height / 2.),
        _ => (x - width / 2., y - coord("height") * s / 2. - height),
    };
    let left = (left as i32).clamp(
        area.position.x,
        area.position.x + area.size.width.saturating_sub(size.width) as i32,
    );
    let top = (top as i32).clamp(
        area.position.y,
        area.position.y + area.size.height.saturating_sub(size.height) as i32,
    );
    page.set_position(PhysicalPosition::new(left, top))
        .map_err(|_| "position")?;
    {
        let state = app.state::<Stack>();
        let mut view = state.0.lock().unwrap();
        view.id = id.into();
        view.folders = folders;
        view.anchor = ((x - left as f64) / s, (y - top as f64) / s);
    }
    if let Err(e) = render(&page) {
        fold(app);
        return Err(e);
    }
    page.show()
        .and_then(|_| page.set_focus())
        .map_err(|_| "show")?;
    crate::windows::schedule(app);
    Ok(Value::Null)
}

#[tauri::command]
pub async fn stack(window: WebviewWindow, data: Value) -> Result<(), &'static str> {
    let action = data["type"].as_str().ok_or("action")?;
    if action == "ready" {
        crate::check_origin(&window, "stack")?;
        return render(&window);
    }
    crate::authorize(&window, "stack")?;
    let app = window.app_handle();
    let state = app.state::<Stack>();
    let mut view = state.0.lock().unwrap();
    if view.id.is_empty() || data["turn"].as_u64() != Some(view.turn) {
        return Err("stale");
    }
    match action {
        "fold" => {
            drop(view);
            fold(app);
            return Ok(());
        }
        "back" => {
            if view.folders.len() <= if view.id.starts_with("group-") { 0 } else { 1 } {
                return Ok(());
            }
            view.folders.pop();
        }
        "rename" if view.folders.is_empty() => {
            let id = view.id.clone();
            drop(view);
            super::update(&window, "rename", &json!({"id":id,"name":data["name"]}))?;
            return render(&window);
        }
        "explore" => {
            let path = view.folders.last().ok_or("folder")?.clone();
            drop(view);
            fold(app);
            return launch(&window, &path);
        }
        "open" => {
            let idx = data["index"].as_u64().ok_or("index")? as usize;
            match view.entries.get(idx).ok_or("index")?.clone() {
                Item::App(id) => {
                    drop(view);
                    fold(app);
                    return crate::open(app, &id).map(|_| ());
                }
                Item::File(path) if path.is_dir() && view.folders.len() < 64 => {
                    view.folders.push(path)
                }
                Item::File(path) => {
                    drop(view);
                    fold(app);
                    return launch(&window, &path);
                }
            }
        }
        _ => return Err("action"),
    }
    drop(view);
    render(&window)
}
