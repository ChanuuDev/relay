use super::{Shelf, Target};
use crate::{windows::Windows, Trial};
use serde_json::{json, Value};
use std::{
    path::{Path, PathBuf},
    sync::Mutex,
};
use tauri::{AppHandle, Manager, WebviewWindow};
use windows::{
    core::{w, HSTRING},
    Win32::{
        Foundation::HWND,
        UI::{
            Shell::ShellExecuteW,
            WindowsAndMessaging::{
                SetWindowPos, HWND_TOPMOST, SWP_NOACTIVATE, SWP_NOZORDER, SW_SHOWNORMAL,
            },
        },
    },
};

const MIN_INNER_W: u32 = 260;
const MIN_INNER_H: u32 = 220;
const MARGIN: u32 = 32;

#[derive(Clone, Copy, Debug, Default, PartialEq, Eq)]
struct Rect {
    left: i32,
    top: i32,
    width: u32,
    height: u32,
}

fn set_bounds(page: &WebviewWindow, rect: Rect, topmost: bool) -> Result<(), &'static str> {
    let hwnd = page.hwnd().map_err(|_| "closed")?.0 as usize;
    let (tx, rx) = std::sync::mpsc::channel();
    page.run_on_main_thread(move || unsafe {
        let flags = if topmost {
            SWP_NOACTIVATE
        } else {
            SWP_NOZORDER | SWP_NOACTIVATE
        };
        let after = topmost.then_some(HWND_TOPMOST);
        let ok = SetWindowPos(
            HWND(hwnd as _),
            after,
            rect.left,
            rect.top,
            rect.width as i32,
            rect.height as i32,
            flags,
        )
        .is_ok();
        let _ = tx.send(ok);
    })
    .map_err(|_| "closed")?;
    rx.recv().ok().filter(|ok| *ok).map(|_| ()).ok_or("size")
}

fn resize_rect(
    base: Rect,
    area: Rect,
    edge: &str,
    dx: i32,
    dy: i32,
    min_w: u32,
    min_h: u32,
) -> Option<Rect> {
    match edge {
        "n" | "s" | "e" | "w" | "ne" | "nw" | "se" | "sw" => {}
        _ => return None,
    }
    let mut left = base.left;
    let mut top = base.top;
    let mut right = base.left + base.width as i32;
    let mut bottom = base.top + base.height as i32;
    let area_right = area.left + area.width as i32;
    let area_bottom = area.top + area.height as i32;
    let min_w = min_w.min(area.width) as i32;
    let min_h = min_h.min(area.height) as i32;
    if edge.contains('w') {
        left = (base.left + dx).clamp(area.left, right - min_w);
    }
    if edge.contains('e') {
        right = (right + dx).clamp(left + min_w, area_right);
    }
    if edge.contains('n') {
        top = (base.top + dy).clamp(area.top, bottom - min_h);
    }
    if edge.contains('s') {
        bottom = (bottom + dy).clamp(top + min_h, area_bottom);
    }
    Some(Rect {
        left,
        top,
        width: (right - left) as u32,
        height: (bottom - top) as u32,
    })
}

#[derive(Default)]
pub struct Stack(Mutex<View>);
#[derive(Default)]
struct View {
    id: String,
    turn: u64,
    groups: Vec<String>,
    folders: Vec<PathBuf>,
    entries: Vec<Item>,
    pin_ids: Vec<String>,
    anchor: Anchor,
    drag: Option<(u64, Rect)>,
    closed: Option<(String, std::time::Instant)>,
}
#[derive(Clone, Copy, Default)]
struct Anchor {
    x: f64,
    y: f64,
    half_w: f64,
    half_h: f64,
    scale: f64,
    left: i32,
    top: i32,
    width: u32,
    height: u32,
}
impl Anchor {
    fn area(self) -> Rect {
        Rect {
            left: self.left,
            top: self.top,
            width: self.width,
            height: self.height,
        }
    }

    fn place(
        self,
        page: &WebviewWindow,
        count: usize,
        side: &str,
        list: bool,
        saved: Option<(u32, u32)>,
    ) -> Result<(f64, f64), &'static str> {
        let (width, height) = if let Some((w, h)) = saved {
            (w.clamp(MIN_INNER_W, 3840) as usize, h.clamp(MIN_INNER_H, 2160) as usize)
        } else if list {
            (
                300,
                60 + count.clamp(1, 11) * 36 + if count == 0 { 60 } else { 0 },
            )
        } else {
            let columns = ((count as f64 * 1.4).sqrt().ceil() as usize).clamp(3, 6);
            let rows = count.div_ceil(columns).max(1);
            (
                columns * 98 + 24,
                62 + if rows > 4 { 440 } else { rows * 100 },
            )
        };
        let width = (((width + MARGIN as usize) as f64 * self.scale).round() as u32).min(self.width);
        let height = (((height + MARGIN as usize) as f64 * self.scale).round() as u32).min(self.height);
        let (w, h) = (width as f64, height as f64);
        let (left, top) = match side {
            "top" => (self.x - w / 2., self.y + self.half_h - 8. * self.scale),
            "left" => (self.x + self.half_w - 8. * self.scale, self.y - h / 2.),
            "right" => (self.x - self.half_w - w + 8. * self.scale, self.y - h / 2.),
            _ => (self.x - w / 2., self.y - self.half_h - h + 8. * self.scale),
        };
        let left = (left as i32).clamp(self.left, self.left + (self.width - width) as i32);
        let top = (top as i32).clamp(self.top, self.top + (self.height - height) as i32);
        set_bounds(
            page,
            Rect {
                left,
                top,
                width,
                height,
            },
            true,
        )?;
        Ok((
            (self.x - left as f64) / self.scale,
            (self.y - top as f64) / self.scale,
        ))
    }
}

#[derive(Clone)]
enum Item {
    Group(String),
    App(String),
    File(PathBuf),
}

impl View {
    fn current_id(&self) -> &str {
        self.groups.last().unwrap_or(&self.id)
    }
}

pub(super) fn active(app: &AppHandle, turn: u64) -> bool {
    let state = app.state::<Stack>();
    let view = state.0.lock().unwrap();
    view.turn == turn && !view.id.is_empty()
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
            closed: Some((view.id.clone(), std::time::Instant::now())),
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

pub(crate) fn launch(w: &WebviewWindow, path: &Path) -> Result<(), &'static str> {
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

pub fn reveal_pin(w: &WebviewWindow, id: &str) -> Result<(), &'static str> {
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
    reveal(w, &path)
}

fn reveal(w: &WebviewWindow, path: &Path) -> Result<(), &'static str> {
    use windows::Win32::{
        System::Com::CoTaskMemFree,
        UI::Shell::{SHOpenFolderAndSelectItems, SHParseDisplayName},
    };
    let file = HSTRING::from(path.as_os_str());
    let (tx, rx) = std::sync::mpsc::channel();
    w.run_on_main_thread(move || unsafe {
        let mut item = std::ptr::null_mut();
        let result = SHParseDisplayName(&file, None, &mut item, 0, None)
            .and_then(|_| SHOpenFolderAndSelectItems(item, None, 0));
        CoTaskMemFree(Some(item.cast()));
        let _ = tx.send(result.is_ok());
    })
    .map_err(|_| "closed")?;
    rx.recv()
        .ok()
        .filter(|ok| *ok)
        .map(|_| ())
        .ok_or("location")
}

fn basename(path: &Path) -> String {
    path.file_name()
        .and_then(|s| s.to_str())
        .unwrap_or("폴더")
        .to_owned()
}

const LIMIT: usize = 300;

fn directory(dir: &Path) -> Result<Vec<(bool, String, PathBuf)>, &'static str> {
    use windows::Win32::Globalization::{CompareStringEx, SORT_DIGITSASNUMBERS};
    let mut files = std::fs::read_dir(dir)
        .map_err(|_| "folder")?
        .flatten()
        .filter_map(|entry| {
            let mut name = entry.file_name().to_string_lossy().into_owned();
            let lower = name.to_ascii_lowercase();
            if name.starts_with('.')
                || name.starts_with("~$")
                || matches!(lower.as_str(), "desktop.ini" | "thumbs.db")
            {
                return None;
            }
            if lower.ends_with(".lnk") || lower.ends_with(".url") {
                name.truncate(name.len() - 4);
            }
            let key: Vec<u16> = name.encode_utf16().collect();
            Some((
                entry.file_type().is_ok_and(|t| t.is_dir()),
                name,
                entry.path(),
                key,
            ))
        })
        .collect::<Vec<_>>();
    files.sort_by(|a, b| {
        b.0.cmp(&a.0).then_with(|| unsafe {
            CompareStringEx(
                w!("ko-KR"),
                SORT_DIGITSASNUMBERS,
                &a.3,
                &b.3,
                None,
                None,
                None,
            )
            .0
            .cmp(&2)
        })
    });
    Ok(files
        .into_iter()
        .map(|(folder, name, path, _)| (folder, name, path))
        .collect())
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
    let mut pin_ids = vec![];
    let mut shown = vec![];
    let mut more = 0;
    let title;
    let group;
    if let Some(dir) = view.folders.last() {
        group = false;
        title = if view.folders.len() == 1 && !view.id.starts_with("group-") {
            shelf
                .pins
                .lock()
                .unwrap()
                .iter()
                .find(|p| p.id == view.id)
                .and_then(|p| p.name.clone())
                .unwrap_or_else(|| basename(dir))
        } else {
            basename(dir)
        };
        let turn = view.turn;
        let path = dir.clone();
        drop(view);
        let files = directory(&path)?;
        view = state.0.lock().unwrap();
        if view.turn != turn || view.folders.last() != Some(&path) {
            return Ok(());
        }
        more = files.len().saturating_sub(LIMIT);
        for (folder, name, path) in files.into_iter().take(LIMIT) {
            shown.push(json!({"name":name,"kind":if folder{"folder"}else{"file"}}));
            entries.push(Item::File(path));
        }
    } else {
        group = true;
        let pins = shelf.pins.lock().unwrap();
        let root = shelf.root.as_ref().ok_or("storage")?;
        let parent = pins
            .iter()
            .find(|p| p.id == view.current_id())
            .ok_or("pin")?;
        title = parent.name.clone().unwrap_or_else(|| "새 폴더".into());
        for p in pins.iter().filter(|p| p.parent.as_ref() == Some(&parent.id)) {
            pin_ids.push(p.id.clone());
            if matches!(p.target, Target::Group) {
                entries.push(Item::Group(p.id.clone()));
                shown.push(json!({"name":p.name.as_deref().unwrap_or("새 폴더"),"kind":"group"}));
            } else if let Target::App(id) = &p.target {
                entries.push(Item::App(id.clone()));
                shown.push(json!({"name":id,"kind":"app","app":id}));
            } else if let Some(path) = p.path(root) {
                let name = p.name.clone().unwrap_or_else(|| match &p.target {
                    Target::Link(url) => url.host_str().unwrap_or("링크").to_owned(),
                    Target::Shortcut(file) => file
                        .file_stem()
                        .and_then(|s| s.to_str())
                        .map(str::to_owned)
                        .unwrap_or_else(|| basename(file)),
                    _ => basename(&path),
                });
                shown.push(json!({"name":name,"kind":if path.is_dir(){"folder"}else{"file"}}));
                entries.push(Item::File(path));
            }
        }
    }
    view.pin_ids = pin_ids;
    view.entries = entries;
    view.turn += 1;
    let side = prefs
        .get("side")
        .and_then(Value::as_str)
        .unwrap_or("bottom");
    let layout = prefs.get("stack").and_then(Value::as_str).unwrap_or("grid");
    let saved = prefs
        .get("stackWidth")
        .and_then(Value::as_u64)
        .zip(prefs.get("stackHeight").and_then(Value::as_u64))
        .map(|(w, h)| (w as u32, h as u32));
    let anchor = view
        .anchor
        .place(w, shown.len(), side, layout == "list", saved)?;
    let detail = json!({"type":"stack","turn":view.turn,"title":title,"group":group,"back":!view.groups.is_empty() || view.folders.len()>if view.id.starts_with("group-"){0}else{1},
        "side":side,"layout":layout,
        "anchor":{"x":anchor.0,"y":anchor.1},"entries":shown,"more":more,"appear":true});
    let turn = view.turn;
    let entries = view.entries.clone();
    drop(view);
    w.eval(format!(
        "dispatchEvent(new CustomEvent('relay:panel-state',{{detail:{detail}}}))"
    ))
    .map_err(|_| "stack")?;
    for (index, item) in entries.into_iter().enumerate() {
        if let Item::File(path) = item {
            super::icons::entry(w.app_handle(), turn, index, path);
        }
    }
    Ok(())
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
    if app
        .state::<Stack>()
        .0
        .lock()
        .unwrap()
        .closed
        .as_ref()
        .is_some_and(|(last, at)| last == id && at.elapsed().as_millis() < 250)
    {
        return Ok(Value::Null);
    }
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
    {
        let state = app.state::<Stack>();
        let mut view = state.0.lock().unwrap();
        view.id = id.into();
        view.groups.clear();
        view.folders = folders;
        view.anchor = Anchor {
            x,
            y,
            half_w: coord("width") * s / 2.,
            half_h: coord("height") * s / 2.,
            scale: s,
            left: area.position.x,
            top: area.position.y,
            width: area.size.width,
            height: area.size.height,
        };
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
            if view.folders.len() > if view.id.starts_with("group-") { 0 } else { 1 } {
                view.folders.pop();
            } else if view.groups.pop().is_none() {
                return Ok(());
            }
        }
        "rename" if view.folders.is_empty() => {
            let id = view.current_id().to_owned();
            drop(view);
            super::update(&window, "rename", &json!({"id":id,"name":data["name"]}))?;
            render(&window)?;
            let _ = window.set_focus();
            return Ok(());
        }
        "explore" => {
            let path = view.folders.last().ok_or("folder")?.clone();
            drop(view);
            fold(app);
            return launch(&window, &path);
        }
        "menu" => {
            let idx = data["index"].as_u64().ok_or("index")? as usize;
            let item = view.entries.get(idx).ok_or("index")?.clone();
            let pin = view.pin_ids.get(idx).cloned();
            let turn = view.turn;
            let parent = view.current_id().to_owned();
            drop(view);
            let mut items = vec![(1, "열기", true, false)];
            if matches!(item, Item::File(_)) {
                items.push((2, "파일 위치 열기", true, false));
            }
            items.push((0, "", true, false));
            if pin.is_some() {
                items.push((3, "폴더에서 꺼내기", true, false));
                items.push((crate::menu::GROUP, "다른 폴더로 옮기기", true, false));
                if matches!(item, Item::File(_)) {
                    items.push((4, "독바에서 빼기", true, false));
                }
            } else {
                items.push((5, "독바에 올리기", true, false));
            }
            let (choice, group) = crate::menu::choose(&window, items, Some(&parent))?;
            if !active(app, turn) {
                return Err("stale");
            }
            match (choice, item) {
                (0, _) => {
                    let _ = window.set_focus();
                    return Ok(());
                }
                (1, Item::Group(id)) => {
                    let mut view = state.0.lock().unwrap();
                    if view.turn != turn {
                        return Err("stale");
                    }
                    view.groups.push(id);
                }
                (1, Item::App(id)) => {
                    fold(app);
                    return crate::open(app, &id).map(|_| ());
                }
                (1, Item::File(path)) => {
                    fold(app);
                    return launch(&window, &path);
                }
                (2, Item::File(path)) => {
                    fold(app);
                    return reveal(&window, &path);
                }
                (5, Item::File(path)) => {
                    let (tx, rx) = std::sync::mpsc::channel();
                    window
                        .run_on_main_thread(move || {
                            let _ = tx.send(super::storage::file_target(path));
                        })
                        .map_err(|_| "closed")?;
                    let target = rx.recv().map_err(|_| "file")?;
                    let event =
                        unsafe { windows::Win32::System::Com::CoCreateGuid() }.map_err(|_| "id")?;
                    if !window.state::<Shelf>().insert(
                        &format!("{event:?}"),
                        None,
                        None,
                        vec![target],
                    ) {
                        return Err("save");
                    }
                    super::refresh(&window);
                }
                (3, _) => {
                    super::update(&window, "put", &json!({"id":pin,"into":null}))?;
                }
                (4, _) => {
                    super::update(&window, "remove", &json!({"id":pin}))?;
                }
                _ if group.is_some() => {
                    super::update(&window, "into", &json!({"pin":pin,"group":group}))?;
                }
                _ => return Err("menu"),
            }
            render(&window)?;
            let _ = window.set_focus();
            return Ok(());
        }
        "resize" => {
            if data["reset"] == true {
                view.drag = None;
                drop(view);
                let win_state = app.state::<Windows>();
                let mut current = win_state.preferences.lock().unwrap();
                let mut next = current.clone();
                let changed = next.dock.remove("stackWidth").is_some()
                    | next.dock.remove("stackHeight").is_some();
                if changed {
                    win_state.store(&next)?;
                    *current = next;
                }
                drop(current);
                return render(&window);
            }
            let edge = data["edge"].as_str().ok_or("edge")?;
            let drag = data["drag"].as_u64().ok_or("drag")?;
            let dx = data["dx"].as_f64().filter(|v| v.is_finite()).ok_or("dx")?;
            let dy = data["dy"].as_f64().filter(|v| v.is_finite()).ok_or("dy")?;
            let commit = data["commit"] == true;
            let anchor = view.anchor;
            let base = match view.drag {
                Some((id, rect)) if id == drag => rect,
                _ => {
                    let pos = window.outer_position().map_err(|_| "position")?;
                    let size = window.outer_size().map_err(|_| "size")?;
                    let rect = Rect {
                        left: pos.x,
                        top: pos.y,
                        width: size.width,
                        height: size.height,
                    };
                    view.drag = Some((drag, rect));
                    rect
                }
            };
            if commit {
                view.drag = None;
            }
            drop(view);
            let scale = anchor.scale.clamp(0.5, 8.);
            let min_w = ((MIN_INNER_W + MARGIN) as f64 * scale).round() as u32;
            let min_h = ((MIN_INNER_H + MARGIN) as f64 * scale).round() as u32;
            let next = resize_rect(
                base,
                anchor.area(),
                edge,
                (dx * scale).round() as i32,
                (dy * scale).round() as i32,
                min_w,
                min_h,
            )
            .ok_or("edge")?;
            set_bounds(&window, next, false)?;
            if commit {
                let logical_w = ((next.width as f64 / scale) - MARGIN as f64)
                    .round()
                    .clamp(MIN_INNER_W as f64, 3840.) as u32;
                let logical_h = ((next.height as f64 / scale) - MARGIN as f64)
                    .round()
                    .clamp(MIN_INNER_H as f64, 2160.) as u32;
                let win_state = app.state::<Windows>();
                let mut current = win_state.preferences.lock().unwrap();
                let mut prefs = current.clone();
                prefs.dock.insert("stackWidth".into(), json!(logical_w));
                prefs.dock.insert("stackHeight".into(), json!(logical_h));
                win_state.store(&prefs)?;
                *current = prefs;
            }
            return Ok(());
        }
        "open" => {
            let idx = data["index"].as_u64().ok_or("index")? as usize;
            match view.entries.get(idx).ok_or("index")?.clone() {
                Item::Group(id) => view.groups.push(id),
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

#[test]
fn resize_rect_clamps_to_min_and_work_area() {
    let area = Rect {
        left: 0,
        top: 0,
        width: 1200,
        height: 800,
    };
    let base = Rect {
        left: 400,
        top: 200,
        width: 500,
        height: 400,
    };
    assert_eq!(
        resize_rect(base, area, "e", 150, 0, 292, 252),
        Some(Rect {
            left: 400,
            top: 200,
            width: 650,
            height: 400,
        })
    );
    assert_eq!(
        resize_rect(base, area, "w", -500, 0, 292, 252),
        Some(Rect {
            left: 0,
            top: 200,
            width: 900,
            height: 400,
        })
    );
    assert_eq!(
        resize_rect(base, area, "w", 400, 0, 292, 252),
        Some(Rect {
            left: 608,
            top: 200,
            width: 292,
            height: 400,
        })
    );
    assert_eq!(
        resize_rect(base, area, "nw", -100, -300, 292, 252),
        Some(Rect {
            left: 300,
            top: 0,
            width: 600,
            height: 600,
        })
    );
    assert_eq!(
        resize_rect(base, area, "se", 900, 500, 292, 252),
        Some(Rect {
            left: 400,
            top: 200,
            width: 800,
            height: 600,
        })
    );
    assert_eq!(resize_rect(base, area, "invalid", 10, 10, 292, 252), None);
}
