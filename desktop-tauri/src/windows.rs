use crate::{role, valid, Trial};
use serde::{Deserialize, Serialize};
use serde_json::{json, Value};
use std::{
    collections::HashMap,
    fs,
    io::Write,
    path::PathBuf,
    sync::{
        atomic::{AtomicBool, Ordering},
        Mutex,
    },
    thread,
    time::{Duration, Instant},
};
use tauri::{AppHandle, Manager, PhysicalPosition, PhysicalSize, WebviewWindow, WindowEvent};

mod placement;

#[derive(Deserialize, Clone)]
#[serde(rename_all = "camelCase")]
struct Hint {
    id: String,
    title: String,
    width: f64,
    height: f64,
    min_width: f64,
    min_height: f64,
}

#[derive(Serialize, Deserialize, Clone, Copy, PartialEq)]
struct Place {
    x: i32,
    y: i32,
    width: u32,
    height: u32,
    maximized: bool,
}

#[derive(Default, Serialize, Deserialize, Clone)]
pub struct Preferences {
    places: HashMap<String, Place>,
    pub integrated: bool,
    #[serde(skip)]
    pub dock_fallback: bool,
    #[serde(default)]
    pub quit_on_close: bool,
    #[serde(default)]
    pub keep_server_running: bool,
    #[serde(default)]
    pub auto_launch: bool,
    pub dock: serde_json::Map<String, Value>,
}

impl Preferences {
    pub fn desktop(&self) -> bool {
        self.integrated || self.dock_fallback
    }
}

pub struct Windows {
    pub full_screen: AtomicBool,
    path: PathBuf,
    pub preferences: Mutex<Preferences>,
    hints: Mutex<HashMap<String, Hint>>,
    opened: Mutex<HashMap<String, Instant>>,
    scheduled: AtomicBool,
    save_at: Mutex<Option<Instant>>,
}

pub fn set_app_id(w: &WebviewWindow, id: &str) {
    use ::windows::{
        core::GUID,
        Win32::{
            Foundation::{HWND, PROPERTYKEY},
            System::Com::StructuredStorage::PROPVARIANT,
            UI::Shell::PropertiesSystem::{IPropertyStore, SHGetPropertyStoreForWindow},
        },
    };
    const PKEY_APP_USER_MODEL_ID: PROPERTYKEY = PROPERTYKEY {
        fmtid: GUID::from_u128(0x9F4C2855_9F79_4B39_A8D0_E1D42DE1D5F3),
        pid: 5,
    };
    let Ok(handle) = w.hwnd() else { return };
    let group = if crate::stage::staging().is_some() {
        "stage"
    } else {
        "desktop"
    };
    let value = format!("dev.relay.{group}.{id}");
    unsafe {
        if let Ok(store) = SHGetPropertyStoreForWindow::<IPropertyStore>(HWND(handle.0)) {
            let prop = PROPVARIANT::from(value.as_str());
            let _ = store.SetValue(&PKEY_APP_USER_MODEL_ID, &prop);
            let _ = store.Commit();
        }
    }
}

pub fn app_icon(id: &str) -> Option<tauri::image::Image<'static>> {
    let icon = match id {
        "sessions" => tauri::include_image!("../src/web/public/icons/sessions.png"),
        "activity" => tauri::include_image!("../src/web/public/icons/activity.png"),
        "office" => tauri::include_image!("../src/web/public/icons/office.png"),
        "notes" => tauri::include_image!("../src/web/public/icons/notes.png"),
        "blueprint" => tauri::include_image!("../src/web/public/icons/blueprint.png"),
        "chat" => tauri::include_image!("../src/web/public/icons/chat.png"),
        "messenger" => tauri::include_image!("../src/web/public/icons/messenger.png"),
        "inventory" => tauri::include_image!("../src/web/public/icons/inventory.png"),
        "bots" => tauri::include_image!("../src/web/public/icons/bots.png"),
        "tasks" => tauri::include_image!("../src/web/public/icons/tasks.png"),
        "board" => tauri::include_image!("../src/web/public/icons/board.png"),
        "calendar" => tauri::include_image!("../src/web/public/icons/calendar.png"),
        "files" => tauri::include_image!("../src/web/public/icons/files.png"),
        "git" => tauri::include_image!("../src/web/public/icons/git.png"),
        "viewer" => tauri::include_image!("../src/web/public/icons/viewer.png"),
        "calculator" => tauri::include_image!("../src/web/public/icons/calculator.png"),
        "settings" => tauri::include_image!("../src/web/public/icons/settings.png"),
        _ => return None,
    };
    Some(if crate::stage::staging().is_some() {
        crate::stage::mark_icon(icon)
    } else {
        icon
    })
}

impl Windows {
    pub fn apps(&self) -> Vec<(String, String)> {
        let mut apps: Vec<_> = self
            .hints
            .lock()
            .unwrap()
            .values()
            .filter(|h| !matches!(h.id.as_str(), "command" | "youtube"))
            .map(|h| (h.id.clone(), h.title.replace('&', "&&")))
            .collect();
        apps.sort_by(|a, b| a.1.cmp(&b.1));
        apps
    }
    pub fn title(&self, w: &WebviewWindow, id: &str) {
        let hint = self.hints.lock().unwrap().get(id).cloned();
        let suffix = crate::stage::name(w.state::<Trial>().live);
        if let Some(h) = hint {
            let _ = w.set_title(&format!("{} · {suffix}", h.title));
        }
    }
    pub fn close(&self, w: &WebviewWindow) -> Result<(), &'static str> {
        let id = role(w).strip_prefix("app-").ok_or("denied")?;
        self.remember(w, id);
        self.flush();
        w.destroy().map_err(|_| "closed")
    }
    pub fn load(path: PathBuf) -> Self {
        let preferences = fs::read(&path)
            .ok()
            .and_then(|b| serde_json::from_slice(&b).ok())
            .unwrap_or_default();
        Self {
            full_screen: AtomicBool::new(false),
            path,
            preferences: Mutex::new(preferences),
            hints: Mutex::default(),
            opened: Mutex::default(),
            scheduled: AtomicBool::new(false),
            save_at: Mutex::default(),
        }
    }
    pub fn load_live(path: PathBuf) -> Self {
        let mut preferences = fs::read(&path)
            .ok()
            .and_then(|b| serde_json::from_slice(&b).ok())
            .unwrap_or_else(|| Preferences {
                integrated: true,
                ..Default::default()
            });
        if std::env::var_os("RELAY_HIDDEN_DESKTOP").is_none() {
            preferences.auto_launch = crate::shell::query_live_autostart();
        }
        Self {
            full_screen: AtomicBool::new(false),
            path,
            preferences: Mutex::new(preferences),
            hints: Mutex::default(),
            opened: Mutex::default(),
            scheduled: AtomicBool::new(false),
            save_at: Mutex::default(),
        }
    }
    pub fn store(&self, prefs: &Preferences) -> Result<(), &'static str> {
        let tmp = self
            .path
            .with_extension(format!("{}.tmp", std::process::id()));
        let mut file = fs::OpenOptions::new()
            .create_new(true)
            .write(true)
            .open(&tmp)
            .map_err(|_| "save")?;
        let result = file
            .write_all(&serde_json::to_vec(prefs).unwrap())
            .and_then(|_| file.sync_all());
        drop(file);
        result
            .and_then(|_| fs::rename(&tmp, &self.path))
            .map_err(|_| {
                let _ = fs::remove_file(tmp);
                "save"
            })
    }
    pub fn learn(&self, apps: Value) -> Result<(), &'static str> {
        let list: Vec<Hint> = serde_json::from_value(apps).map_err(|_| "invalid")?;
        if list.is_empty()
            || list.len() > 64
            || list.iter().any(|h| {
                !valid(&h.id) || h.title.len() > 200 || h.title.chars().any(char::is_control)
            })
        {
            return Err("invalid");
        }
        let mut hints = self.hints.lock().unwrap();
        for hint in list {
            hints.insert(hint.id.clone(), hint);
        }
        Ok(())
    }
    fn remember(&self, w: &WebviewWindow, id: &str) -> bool {
        let Some(place) = Place::read(w) else {
            return false;
        };
        self.preferences
            .lock()
            .unwrap()
            .places
            .insert(id.to_owned(), place)
            != Some(place)
    }

    fn flush(&self) {
        *self.save_at.lock().unwrap() = None;
        let _ = self.store(&self.preferences.lock().unwrap());
    }

    pub fn save_open(&self, app: &AppHandle) {
        for w in app.webview_windows().values() {
            if let Some(id) = role(w).strip_prefix("app-") {
                self.remember(w, id);
            }
        }
        self.flush();
    }

    fn save_later(&self, app: &AppHandle) {
        let deadline = Instant::now() + Duration::from_millis(500);
        if self.save_at.lock().unwrap().replace(deadline).is_some() {
            return;
        }
        let app = app.clone();
        thread::spawn(move || {
            let state = app.state::<Windows>();
            loop {
                let mut pending = state.save_at.lock().unwrap();
                let Some(at) = *pending else { return };
                if at <= Instant::now() {
                    *pending = None;
                    drop(pending);
                    let _ = state.store(&state.preferences.lock().unwrap());
                    return;
                }
                drop(pending);
                thread::sleep(at.saturating_duration_since(Instant::now()));
            }
        });
    }

    pub fn layout(
        &self,
        w: &WebviewWindow,
        id: &str,
        reset: bool,
        source: Option<&WebviewWindow>,
    ) -> Result<(), &'static str> {
        let monitors = w.available_monitors().map_err(|_| "monitor")?;
        let near = w
            .app_handle()
            .cursor_position()
            .ok()
            .and_then(|pt| w.monitor_from_point(pt.x, pt.y).ok().flatten())
            .or_else(|| w.current_monitor().ok().flatten())
            .or_else(|| monitors.first().cloned())
            .ok_or("monitor")?;
        let scale = near.scale_factor();
        let near = near.work_area();
        let hint = self.hints.lock().unwrap().get(id).cloned();
        let saved = self.preferences.lock().unwrap().places.get(id).copied();
        let mut width = 1000.;
        let mut height = 720.;
        if let Some(h) = hint {
            let suffix = crate::stage::name(w.state::<Trial>().live);
            let _ = w.set_title(&format!("{} · {suffix}", h.title));
            width = h.width.clamp(200., 8000.);
            height = h.height.clamp(150., 8000.);
            let _ = w.set_min_size(Some(tauri::LogicalSize::new(
                h.min_width.clamp(200., 1600.),
                h.min_height.clamp(150., 1200.),
            )));
        }
        if reset {
            let _ = w.unmaximize();
        }
        let width = ((width * scale) as u32).min(near.size.width);
        let height = ((height * scale) as u32).min(near.size.height);
        let visible = |p: Place| {
            monitors.iter().any(|m| {
                let a = m.work_area();
                p.visible(a.position.x, a.position.y, a.size.width, a.size.height)
            })
        };
        let mut pos = saved
            .filter(|p| visible(*p))
            .or_else(|| {
                source
                    .and_then(|from| Place::near_source(from, width, height))
                    .filter(|p| visible(*p))
            })
            .unwrap_or_else(|| {
                let valid = saved.filter(|p| p.valid_size());
                let width = valid.map_or(width, |p| p.width.min(near.size.width));
                let height = valid.map_or(height, |p| p.height.min(near.size.height));
                Place {
                    x: near.position.x + ((near.size.width - width) / 2) as i32,
                    y: near.position.y + ((near.size.height - height) / 2) as i32,
                    width,
                    height,
                    maximized: valid.is_some_and(|p| p.maximized),
                }
            });
        let taken: Vec<_> = w
            .app_handle()
            .webview_windows()
            .values()
            .filter(|other| other.label() != w.label() && role(other).starts_with("app-"))
            .filter_map(|other| other.outer_position().ok())
            .collect();
        pos.avoid_overlap(&taken, visible);
        w.set_size(PhysicalSize::new(pos.width, pos.height))
            .and_then(|_| w.set_position(PhysicalPosition::new(pos.x, pos.y)))
            .map_err(|_| "layout")?;
        if pos.maximized {
            let _ = w.maximize();
        }
        Ok(())
    }

    pub fn reset_one(&self, app: &AppHandle, id: &str) -> Result<(), &'static str> {
        {
            let mut prefs = self.preferences.lock().unwrap();
            let mut next = prefs.clone();
            next.places.remove(id);
            self.store(&next)?;
            *prefs = next;
        }
        if let Some(w) = app.state::<Trial>().window(app, &format!("app-{id}")) {
            self.layout(&w, id, true, None)?;
        }
        Ok(())
    }
    pub fn reset(&self, app: &AppHandle) -> Result<(), &'static str> {
        {
            let mut prefs = self.preferences.lock().unwrap();
            let mut next = prefs.clone();
            next.places.clear();
            self.store(&next)?;
            *prefs = next;
        }
        for w in app.webview_windows().values() {
            if let Some(id) = role(w).strip_prefix("app-") {
                self.layout(w, id, true, None)?;
            }
        }
        Ok(())
    }

    pub fn activate(&self, app: &AppHandle, id: &str) -> Result<Value, &'static str> {
        let trial = app.state::<Trial>();
        if let Some(w) = trial.window(app, &format!("app-{id}")) {
            if self
                .opened
                .lock()
                .unwrap()
                .get(id)
                .is_some_and(|at| at.elapsed() < Duration::from_millis(600))
            {
                return Ok(json!("ignored"));
            }
            if foreground(app)
                .is_some_and(|active| w.hwnd().is_ok_and(|hwnd| hwnd.0 as usize == active))
                && !w.is_minimized().unwrap_or(true)
            {
                w.minimize().map_err(|_| "minimize")?;
                schedule(app);
                return Ok(json!("minimized"));
            }
        }
        let action = crate::open(app, id)?;
        if action == "opened" {
            self.opened
                .lock()
                .unwrap()
                .insert(id.to_owned(), Instant::now());
        }
        schedule(app);
        Ok(json!(action))
    }
}

// WebView2에 포커스가 있으면 부모의 is_focused와 실제 활성 창이 다를 수 있다.
fn foreground(app: &AppHandle) -> Option<usize> {
    use ::windows::Win32::UI::{
        Input::KeyboardAndMouse::GetActiveWindow, WindowsAndMessaging::GetForegroundWindow,
    };
    let (tx, rx) = std::sync::mpsc::channel();
    app.run_on_main_thread(move || unsafe {
        let mut hwnd = GetForegroundWindow();
        if hwnd.is_invalid() {
            hwnd = GetActiveWindow();
        }
        let _ = tx.send(hwnd.0 as usize);
    })
    .ok()?;
    rx.recv_timeout(Duration::from_millis(300)).ok()
}

pub fn observe(w: &WebviewWindow) {
    let Some(id) = role(w).strip_prefix("app-") else {
        return;
    };
    let id = id.to_owned();
    let app = w.app_handle().clone();
    let label = w.label().to_owned();
    const CLOSE:&str="if(dispatchEvent(new Event('relay:preview-close',{cancelable:true})))dispatchEvent(new Event('relay:preview-closed'))";
    w.on_window_event(move |event| {
        let trial = app.state::<Trial>();
        if trial.switching() {
            if let WindowEvent::CloseRequested { api, .. } = event {
                api.prevent_close();
            }
            return;
        }
        match event {
            WindowEvent::CloseRequested { api, .. } => {
                if let Some(page) = app.get_webview_window(&label) {
                    api.prevent_close();
                    let _ = page.eval(CLOSE);
                }
            }
            WindowEvent::Destroyed => {
                app.state::<Windows>().opened.lock().unwrap().remove(&id);
                schedule(&app);
            }
            WindowEvent::Focused(_) | WindowEvent::Moved(_) | WindowEvent::Resized(_) => {
                schedule(&app)
            }
            _ => {}
        }
    });
    schedule(w.app_handle());
}

pub fn schedule(app: &AppHandle) {
    if app
        .state::<Windows>()
        .scheduled
        .swap(true, Ordering::AcqRel)
    {
        return;
    }
    let app = app.clone();
    thread::spawn(move || {
        thread::sleep(Duration::from_millis(50));
        let state = app.state::<Windows>();
        state.scheduled.store(false, Ordering::Release);
        let trial = app.state::<Trial>();
        if trial.switching() {
            return;
        }
        let mut open = vec![];
        let mut minimized = vec![];
        let mut focused = None;
        let active = foreground(&app);
        let mut changed = false;
        for w in app.webview_windows().values() {
            let Some(id) = role(w).strip_prefix("app-") else {
                continue;
            };
            changed |= state.remember(w, id);
            open.push(id.to_owned());
            if w.is_minimized().unwrap_or(false) {
                minimized.push(id.to_owned());
            } else if active.is_some() && w.hwnd().ok().map(|hwnd| hwnd.0 as usize) == active {
                focused = Some(id.to_owned());
            }
        }
        let prefs = state.preferences.lock().unwrap().clone();
        if changed {
            state.save_later(&app);
        }
        if let Some(dock) = trial.window(&app, "dock") {
            let detail = json!({"stack":crate::pins::stack::current(&app),"open":open,"minimized":minimized,"focused":focused,"look":prefs.dock,"autoHide":prefs.dock.get("autoHide")==Some(&Value::Bool(true))});
            let _ = dock.eval(format!(
                "dispatchEvent(new CustomEvent('relay:dock-windows',{{detail:{detail}}}))"
            ));
        }
    });
}
