#![cfg_attr(not(debug_assertions), windows_subsystem = "windows")]

mod appearance;
mod backdrop;
mod cli;
mod digest;
mod dock;
mod frame;
mod handoff;
mod install;
mod instance;
mod manage;
mod menu;
mod origin;
mod pins;
mod preferences;
mod process;
mod remote;
mod runtime;
mod setup;
mod shell;
mod stage;
mod switch;
mod tray;
mod update;
mod visibility;
mod windows;
use serde_json::{json, Value};
use std::{
    env,
    path::PathBuf,
    sync::{
        atomic::{AtomicBool, Ordering},
        Arc, Mutex, RwLock,
    },
};
use tauri::{
    webview::NewWindowResponse, AppHandle, Manager, Url, WebviewUrl, WebviewWindow,
    WebviewWindowBuilder,
};

struct Trial {
    current: RwLock<Arc<runtime::Runtime>>,
    switching: AtomicBool,
    hidden: AtomicBool,
    profile: PathBuf,
    data: PathBuf,
    logs: PathBuf,
    live: bool,
    opening: Mutex<()>,
    migration: Mutex<Option<(String, Value)>>,
}

impl Trial {
    fn runtime(&self) -> Arc<runtime::Runtime> {
        self.current.read().unwrap().clone()
    }
    fn switching(&self) -> bool {
        self.switching.load(Ordering::Acquire)
    }
    fn window(&self, app: &AppHandle, label: &str) -> Option<WebviewWindow> {
        app.get_webview_window(&format!("p{}-{label}", self.runtime().port))
    }
}

fn role(window: &WebviewWindow) -> &str {
    window.label().split_once('-').map_or("", |(_, role)| role)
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
        "stack" => Some("/dock-stack".into()),
        _ => label
            .strip_prefix("app-")
            .filter(|id| valid(id))
            .map(|id| format!("/?window={id}")),
    }
}

// 본 창과 앱 창의 화면은 고른 세션과 목록 조건을 주소에 남긴다(src/web/lib/store.ts의 navigate).
// 주소가 바뀌어도 같은 창이므로 서버가 앱 화면을 주는 두 경로(/, /sessions/<id>)는 window 값이 맞으면 허용한다.
fn allowed(origin: &str, label: &str, url: &Url) -> bool {
    let Some(path) = route(label) else {
        return false;
    };
    if url.as_str() == format!("{origin}{path}") {
        return true;
    }
    let app = label.strip_prefix("app-");
    if label != "main" && app.is_none() {
        return false;
    }
    let screen = url.path() == "/"
        || url
            .path()
            .strip_prefix("/sessions/")
            .is_some_and(|id| !id.is_empty() && !id.contains('/'));
    let mut named = url.query_pairs().filter(|(key, _)| key == "window");
    let same = named.next().map(|(_, id)| id).as_deref() == app && named.next().is_none();
    screen
        && same
        && url.origin().ascii_serialization() == origin
        && url.username().is_empty()
        && url.password().is_none()
}

fn authorize(window: &WebviewWindow, role: &str) -> Result<(), &'static str> {
    if window.state::<Trial>().switching() {
        return Err("switching");
    }
    check_origin(window, role)
}

fn check_origin(window: &WebviewWindow, expected: &str) -> Result<(), &'static str> {
    let label = role(window);
    let runtime = window.state::<Trial>().runtime();
    if runtime.active()
        && window.label() == format!("p{}-{label}", runtime.port)
        && (label == expected || (expected == "main" && label.starts_with("app-")))
        && allowed(
            &format!("http://127.0.0.1:{}", runtime.port),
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
    create_from(app, label, None)
}

fn create_from(
    app: &AppHandle,
    label: &str,
    source: Option<&WebviewWindow>,
) -> Result<WebviewWindow, &'static str> {
    let trial = app.state::<Trial>();
    let port = trial.runtime().port;
    let target = format!("http://127.0.0.1:{port}{}", route(label).ok_or("invalid")?);
    let url = Url::parse(&target).map_err(|_| "invalid")?;
    let handle = app.clone();
    let role = format!("p{port}-{label}");
    let dock_runtime = (label == "dock").then(|| trial.runtime());
    if let Some(runtime) = &dock_runtime {
        *runtime.dock_load.lock().unwrap() = Default::default();
    }
    let script = include_str!("bridge.js").replace("__TARGET__", &json!(target).to_string());
    let (origin, screen) = (format!("http://127.0.0.1:{port}"), label.to_owned());
    let title = if trial.live {
        match label {
            "main" => stage::name(true).into(),
            "panel" => format!("{} · 독바 설정", stage::name(true)),
            _ => format!("{} · {label}", stage::name(true)),
        }
    } else {
        format!("Relay Preview · {label}")
    };
    let mut builder =
        WebviewWindowBuilder::new(app, role.clone(), WebviewUrl::External(url.clone()))
            .visible(
                !trial.switching()
                    && !label.starts_with("app-")
                    && !(label == "main" && trial.hidden.load(Ordering::Acquire)),
            )
            .disable_drag_drop_handler()
            .title(title)
            .data_directory(trial.profile.clone())
            .on_navigation(move |url| {
                if !allowed(&origin, &screen, url) {
                    return false;
                }
                if let Some(runtime) = &dock_runtime {
                    runtime.dock_load.lock().unwrap().navigating();
                }
                handle.state::<pins::Shelf>().reset_page(&role);
                true
            })
            .on_new_window(|_, _| NewWindowResponse::Deny)
            .inner_size(1000., 720.)
            .min_inner_size(420., 320.);
    if label == "main" {
        // 불투명한 본 창만 직접 합성한다. 분리 창은 Tao의 투명 배경 초기화에 비트맵이 필요하다.
        builder = builder.no_redirection_bitmap(true);
    }
    if appearance::eligible(label) || matches!(label, "dock" | "stack") {
        // WebView2 아래의 HWND도 WM_ERASEBKGND 때 투명 검정으로 지워야
        // 크기 변경과 독바 영역 확장 후 이전 프레임의 흰 배경이 남지 않는다.
        builder = builder
            .transparent(true)
            .background_color(tauri::window::Color(0, 0, 0, 0));
    }
    if let Some(icon) = label.strip_prefix("app-").and_then(windows::app_icon) {
        builder = builder.icon(icon).map_err(|_| "icon")?;
    } else if stage::staging().is_some() {
        let icon = tauri::include_image!("../src/web/public/icons/stage/app-192.png");
        builder = builder.icon(icon).map_err(|_| "icon")?;
    }
    if label == "dock" {
        let monitor = app.primary_monitor().ok().flatten().ok_or("monitor")?;
        let area = monitor.work_area();
        let scale = monitor.scale_factor();
        builder = builder
            .visible(false)
            // 클릭으로 창이 활성화될 때 WebView2 아래에 이전 GDI 제목 영역이 비치지 않게 한다.
            .no_redirection_bitmap(true)
            .decorations(false)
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
    } else if label == "stack" {
        builder = builder
            .visible(false)
            .no_redirection_bitmap(true)
            .decorations(false)
            .always_on_top(true)
            .skip_taskbar(true)
            .resizable(false)
            .shadow(false)
            .min_inner_size(1., 1.)
            .inner_size(420., 440.);
    } else if label == "panel" {
        builder = builder.inner_size(800., 650.);
    }
    #[cfg(debug_assertions)]
    if label == "dock" && !trial.live && env::var_os("RELAY_TRIAL_HOLD_DOCK").is_some() {
        builder = builder.initialization_script(
            "addEventListener('relay:dock-ready',function hold(e){
                e.stopImmediatePropagation();
                window.releaseDock = () => {
                    removeEventListener('relay:dock-ready',hold);
                    dispatchEvent(new CustomEvent('relay:dock-ready',{detail:e.detail}));
                };
            })",
        );
    }
    let window = builder
        .initialization_script(script)
        .build()
        .map_err(|_| "create")?;
    if matches!(label, "dock" | "stack") {
        frame::install(&window)?;
    }
    appearance::initialize(&window);
    #[cfg(debug_assertions)]
    if !trial.live && env::var_os("RELAY_TRIAL_ERASE").is_some() {
        appearance::probe_erase(&window);
    }
    origin::restrict(&window, url.clone()).map_err(|_| "origin")?;
    if let Some(id) = label.strip_prefix("app-") {
        windows::set_app_id(&window, id);
        app.state::<windows::Windows>()
            .layout(&window, id, false, source)?;
        if !trial.switching() {
            window.show().map_err(|_| "show")?;
        }
        windows::observe(&window);
    }
    if label == "main" || appearance::eligible(label) {
        // 잇지 못해도 창은 연다. 숨은 동안 덜 쉬는 것뿐이다.
        let _ = visibility::follow(&window);
    }
    if label == "main" {
        // 운영 창과 작업 표시줄에서 한 묶음으로 겹치지 않게 시험 앱의 본 창에도 이름표를 붙인다.
        if stage::staging().is_some() {
            windows::set_app_id(&window, label);
        }
        let handle = app.clone();
        let key = window.label().to_owned();
        window.on_window_event(move |event| {
            if let tauri::WindowEvent::CloseRequested { api, .. } = event {
                let trial = handle.state::<Trial>();
                if trial.switching() {
                    api.prevent_close();
                    return;
                }
                let tray = crate::tray::available(&handle);
                if tray && crate::tray::quit_on_close(&handle) {
                    api.prevent_close();
                    return;
                }
                if tray
                    || trial
                        .window(&handle, "dock")
                        .is_some_and(|w| w.is_visible().unwrap_or(false))
                {
                    if let Some(main) = handle.get_webview_window(&key) {
                        if main.hide().is_ok() {
                            trial.hidden.store(true, Ordering::Release);
                            api.prevent_close();
                        }
                    }
                }
            }
        });
    }
    if matches!(label, "dock" | "panel") {
        pins::attach(&window, url.to_string()).map_err(|_| "drop")?;
    }
    Ok(window)
}

#[tauri::command]
async fn open_app(window: WebviewWindow, id: String) -> Result<&'static str, &'static str> {
    authorize(&window, "main")?;
    open_from(window.app_handle(), &id, Some(&window))
}

fn open(app: &AppHandle, id: &str) -> Result<&'static str, &'static str> {
    open_from(app, id, None)
}

fn open_from(
    app: &AppHandle,
    id: &str,
    source: Option<&WebviewWindow>,
) -> Result<&'static str, &'static str> {
    if !valid(id) || matches!(id, "command" | "youtube") {
        return Err("invalid");
    }
    let trial = app.state::<Trial>();
    let _guard = trial.opening.try_lock().map_err(|_| "busy")?;
    open_locked(app, id, source)
}

fn open_locked(
    app: &AppHandle,
    id: &str,
    source: Option<&WebviewWindow>,
) -> Result<&'static str, &'static str> {
    let trial = app.state::<Trial>();
    let label = format!("app-{id}");
    if let Some(existing) = trial.window(app, &label) {
        existing
            .unminimize()
            .and_then(|_| existing.show())
            .and_then(|_| existing.set_focus())
            .map_err(|_| "closed")?;
        Ok("focused")
    } else {
        create_from(app, &label, source)?;
        Ok("opened")
    }
}

#[tauri::command]
async fn app_window(
    window: WebviewWindow,
    action: String,
    data: Value,
) -> Result<(), &'static str> {
    let app = window.app_handle();
    let state = app.state::<windows::Windows>();
    if action == "caption-ready" {
        check_origin(&window, "main")?;
        window.set_decorations(false).map_err(|_| "caption")?;
        frame::install(&window)?;
        appearance::initialize(&window);
        return Ok(());
    }
    if action == "ready" {
        check_origin(&window, "main")?;
        state.learn(data)?;
        shell::sync(&window);
        if let Some(id) = role(&window).strip_prefix("app-") {
            state.title(&window, id);
        }
        return Ok(());
    }
    authorize(&window, "main")?;
    match action.as_str() {
        "update-cancel" => update::cancel(&window),
        "update" => {
            let manual = data["manual"] == true;
            let release = data
                .as_str()
                .or_else(|| data["release"].as_str())
                .ok_or("invalid")?
                .to_owned();
            tauri::async_runtime::spawn_blocking(move || update::install(window, release, manual))
                .await
                .map_err(|_| "update")?
        }
        "caption-close" => window.close().map_err(|_| "closed"),
        "minimize" => window.minimize().map_err(|_| "closed"),
        "drag" => window.start_dragging().map_err(|_| "drag"),
        "maximize" => {
            if window.is_maximized().map_err(|_| "closed")? {
                window.unmaximize()
            } else {
                window.maximize()
            }
            .map_err(|_| "closed")
        }
        "close" if role(&window).starts_with("app-") => state.close(&window),
        "reset" => {
            state.learn(data)?;
            state.reset(app)
        }
        "shell" => shell::change(app, &data, false),
        "startup" => shell::startup(app, data.as_bool().ok_or("invalid")?),
        _ => Err("denied"),
    }
}

#[tauri::command]
async fn dock(
    window: WebviewWindow,
    action: String,
    data: Value,
    scale: f64,
) -> Result<Value, &'static str> {
    if matches!(action.as_str(), "ready" | "shape") {
        check_origin(&window, "dock")?;
        dock::layout::zoom(&window, scale);
    } else {
        authorize(&window, "dock")?;
    }
    match action.as_str() {
        "ready" => {
            window.state::<windows::Windows>().learn(data)?;
            let runtime = window.state::<Trial>().runtime();
            runtime.dock_load.lock().unwrap().ready();
            if !window.state::<Trial>().switching() {
                shell::apply(window.app_handle())?;
            }
            Ok(json!({"pins":window.state::<pins::Shelf>().shown()}))
        }
        "shape" => {
            dock::shape(&window, data.as_array().ok_or("invalid")?, scale).map(|_| Value::Null)
        }
        "activate" => window
            .state::<windows::Windows>()
            .activate(window.app_handle(), data["app"].as_str().ok_or("invalid")?),
        "remove" if data["app"].is_string() => {
            let id = data["app"].as_str().ok_or("app")?;
            let state = window.state::<windows::Windows>();
            if !state.apps().iter().any(|(app, _)| app == id) {
                return Err("app");
            }
            let mut hidden = state
                .preferences
                .lock()
                .unwrap()
                .dock
                .get("hidden")
                .and_then(Value::as_array)
                .cloned()
                .unwrap_or_default();
            hidden.push(json!(id));
            shell::change(window.app_handle(), &json!({"hidden":hidden}), false)?;
            Ok(Value::Null)
        }
        "arrange" | "into" | "remove" => pins::update(&window, &action, &data),
        "open" => pins::stack::toggle(&window, &data, scale),
        "menu" => menu::show(&window, &data),
        _ => Err("denied"),
    }
}

#[tauri::command]
async fn panel(
    window: WebviewWindow,
    action: String,
    data: Option<Value>,
) -> Result<Value, &'static str> {
    if action == "ready" {
        check_origin(&window, "panel")?;
    } else {
        authorize(&window, "panel")?;
    }
    match action.as_str() {
        "ready" => Ok(shell::panel_state(window.app_handle())),
        "pick" => pins::pick(&window, &data.ok_or("invalid")?),
        "mode" | "reset" | "set" => {
            let data = data.ok_or("invalid")?;
            let change = if action == "set" {
                &data["change"]
            } else {
                &data
            };
            shell::change(window.app_handle(), change, action == "reset")?;
            Ok(shell::panel_state(window.app_handle()))
        }
        "group" | "remove" | "app" | "put" | "rename" | "ungroup" => {
            pins::update(&window, &action, &data.ok_or("invalid")?)
        }
        "close" => window.close().map(|_| Value::Null).map_err(|_| "closed"),
        _ => Err("denied"),
    }
}

fn main() {
    if env::args_os()
        .nth(1)
        .is_some_and(|arg| arg == "--preview-icons")
    {
        return pins::icons::serve();
    }
    let context = tauri::generate_context!();
    let version = context.package_info().version.to_string();
    if env::var_os("RELAY_TRIAL_PORT").is_none() && env::var_os("RELAY_TRIAL_PROFILE").is_none() {
        return run_live(context, version);
    }
    let port: u16 = env::var("RELAY_TRIAL_PORT")
        .expect("use trial launcher")
        .parse()
        .unwrap();
    let profile = PathBuf::from(env::var_os("RELAY_TRIAL_PROFILE").expect("use trial launcher"));
    let root = runtime::Runtime::trial_root(&profile, port).unwrap_or_else(reject);
    // 병행 시험에서는 Windows 로그인 등록을 건드리지 않고 실행기가 로그인을 재현한다.
    if env::args_os().any(|a| a == "--trial-login") {
        let prefs = windows::Windows::load(root.join("data/preview-windows.json"));
        if !prefs.preferences.lock().unwrap().auto_launch {
            return;
        }
    }
    let maintenance = env::args_os()
        .nth(1)
        .is_some_and(|arg| arg == "--trial-install");
    let resume = env::args_os().nth(1).is_some_and(|a| a == "--trial-resume");
    let returning = env::args_os()
        .nth(1)
        .is_some_and(|a| a == "--trial-return" || a == "--trial-reenter");
    let transfer = returning
        || resume
        || env::args_os()
            .nth(1)
            .is_some_and(|a| a == "--trial-handoff");
    let interactive = !maintenance && !transfer && profile == root.join("preview-webview");
    let hidden = env::args_os().any(|a| a == "--hidden" || a == "--trial-login");
    let locks = match install::guard(root, maintenance) {
        Ok(locks) => locks,
        Err(runtime::Failure::Busy) if interactive && instance::notify(root, hidden) => return,
        Err(reason @ (runtime::Failure::UpdatePending | runtime::Failure::ManualRecovery))
            if !maintenance && !transfer =>
        {
            return setup::blocked(context, profile, reason, false);
        }
        Err(reason) => reject(reason),
    };
    // 잠금을 잡은 뒤 확인해야 인계 기록을 쓰는 도중 일반 실행이 끼어들지 않는다.
    let pending = root
        .join("preview-transfer.bin")
        .try_exists()
        .unwrap_or_else(|_| reject(runtime::Failure::ManualRecovery));
    if pending != resume
        || (!returning && root.join("preview-return.bin").try_exists().unwrap_or(true))
    {
        reject::<()>(runtime::Failure::ManualRecovery);
    }
    if maintenance {
        let decision = install::maintain(root, &profile, port, &version).unwrap_or_else(reject);
        eprintln!("preview maintenance: {decision}");
        return;
    }
    let activation = interactive.then(|| instance::listen(root).unwrap_or_else(reject));
    let prepared = match runtime::Runtime::prepare(&profile, port, version) {
        Ok(prepared) => prepared,
        Err(reason) if transfer => reject(reason),
        Err(reason) => {
            drop(locks);
            return setup::blocked(context, profile, reason, false);
        }
    };
    let setup = env::var_os("RELAY_TRIAL_SETUP").is_some();
    let server = if transfer {
        if profile != root.join("preview-webview") || setup {
            reject::<()>(runtime::Failure::Config)
        }
        Some(prepared.attach_trial().unwrap_or_else(reject))
    } else if setup {
        None
    } else {
        Some(prepared.start().unwrap_or_else(reject))
    };
    tauri::Builder::default()
        .invoke_system(include_str!("transport.js"))
        .manage(locks)
        .manage(pins::Shelf::load(root.join("data")).unwrap_or_else(reject))
        .manage(pins::stack::Stack::default())
        .invoke_handler(tauri::generate_handler![
            open_app,
            app_window,
            appearance::appearance,
            backdrop::backdrop,
            dock,
            panel,
            tray::inbox,
            tray::notices,
            pins::stack::stack,
            pins::receive_drop,
            pins::commit_drop,
            setup::start_local,
            setup::revise_remote,
            setup::verify_remote,
            setup::start_remote,
            switch::show_port,
            manage::manage_server,
            switch::change_port
        ])
        .setup(move |app| {
            if let Some(runtime) = server {
                if transfer {
                    handoff::open(app.handle(), profile, runtime, returning)?;
                } else {
                    let root = profile.parent().unwrap().to_path_buf();
                    open_shell(
                        app.handle(),
                        profile,
                        root.join("data"),
                        root.join("logs"),
                        false,
                        port,
                        runtime,
                    )?;
                }
            } else {
                setup::show(app.handle(), profile, port)?;
            }
            if let Some(event) = activation {
                instance::serve(app.handle().clone(), event);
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

/// 이 실행 파일이 열 자리. 열면 안 되는 경우에는 안내 창에 적을 글을 돌려준다.
fn places() -> Result<stage::Paths, (PathBuf, String)> {
    let aside = || env::temp_dir().join("relay-blocked");
    match stage::kind() {
        stage::Kind::Staging(mine) => mine.paths().map_err(|message| {
            mine.report(message);
            (mine.blocked_profile(), message.to_owned())
        }),
        stage::Kind::Unknown => Err((
            aside(),
            "이 실행 파일이 어느 환경의 것인지 확인할 수 없어 자료를 열지 않았습니다.".into(),
        )),
        stage::Kind::Build
            if !env::var_os("USERPROFILE")
                .is_some_and(|home| stage::build_allowed(&PathBuf::from(home))) =>
        {
            Err((
                aside(),
                "개발 중인 빌드입니다. 설치해 쓰는 Relay의 자료는 열지 않습니다. relay stage install로 시험 환경에 두고 여세요.".into(),
            ))
        }
        _ => {
            let (data, profile, logs, cli) = live_paths().unwrap_or_else(reject);
            Ok(stage::Paths {
                data,
                profile,
                logs,
                cli,
            })
        }
    }
}

fn live_paths() -> Result<(PathBuf, PathBuf, PathBuf, PathBuf), runtime::Failure> {
    use std::fs;
    let home = env::var_os("USERPROFILE")
        .map(PathBuf::from)
        .ok_or(runtime::Failure::Config)?;
    let data = env::var_os("RELAY_DATA_DIR")
        .filter(|v| !v.is_empty())
        .map(PathBuf::from)
        .unwrap_or_else(|| home.join(".relay"));
    fs::create_dir_all(&data).map_err(|_| runtime::Failure::Config)?;
    let profile = env::var_os("RELAY_TAURI_PROFILE")
        .filter(|v| !v.is_empty())
        .map(PathBuf::from)
        .unwrap_or_else(|| {
            env::var_os("LOCALAPPDATA")
                .map(PathBuf::from)
                .unwrap_or_else(|| home.join("AppData/Local"))
                .join("RelayTauri/webview")
        });
    fs::create_dir_all(&profile).map_err(|_| runtime::Failure::Config)?;
    let logs = data.join("logs");
    let cli = env::var_os("RELAY_CLI_PATH")
        .filter(|v| !v.is_empty())
        .map(PathBuf::from)
        .unwrap_or_else(|| {
            let local_bin = home.join(".local/bin/relay.exe");
            if local_bin.is_file() {
                local_bin
            } else {
                env::current_exe()
                    .ok()
                    .and_then(|p| p.parent().map(|d| d.join("relay.exe")))
                    .unwrap_or(local_bin)
            }
        });
    Ok((data, profile, logs, cli))
}

fn run_live(context: tauri::Context<tauri::Wry>, version: String) {
    // --quit은 떠 있는 앱에 종료를 부탁하고 끝난다. 업데이트와 시험 실행기가 쓴다.
    let quit = env::args_os().any(|a| a == "--quit");
    if let Some(mine) = stage::staging().filter(|_| !quit && !stage::launched()) {
        return match mine.hand_over() {
            Ok(()) => {}
            Err(message) => setup::notice(context, mine.blocked_profile(), &message, true),
        };
    }
    let stage::Paths {
        data,
        profile,
        logs,
        cli,
    } = match places() {
        Ok(paths) => paths,
        Err(_) if quit => return,
        Err((profile, message)) => return setup::notice(context, profile, &message, true),
    };
    let hidden = env::args_os().any(|a| a == "--hidden");
    let locks = match install::guard_live(&data) {
        Ok(_) if quit => return,
        Ok(locks) => locks,
        Err(runtime::Failure::Busy) if quit => {
            instance::ask_quit(&data);
            return;
        }
        Err(runtime::Failure::Busy) if instance::notify(&data, hidden) => return,
        Err(reason) => {
            eprintln!("live guard blocked: {reason:?}");
            return setup::blocked(context, profile, reason, true);
        }
    };
    let activation = instance::listen(&data).unwrap_or_else(reject);
    let port = runtime::Runtime::read_live_port(&data);
    let prepared = match runtime::Runtime::prepare_live(data.clone(), cli, port, version) {
        Ok(prepared) => prepared,
        Err(reason) => {
            eprintln!("live prepare blocked: {reason:?}");
            drop(locks);
            return setup::blocked(context, profile, reason, true);
        }
    };
    let server = match prepared.start() {
        Ok(server) => server,
        Err(reason) => {
            eprintln!("live start blocked: {reason:?}");
            drop(locks);
            return setup::blocked(context, profile, reason, true);
        }
    };
    let shelf = pins::Shelf::load(data.clone()).unwrap_or_else(reject);
    tauri::Builder::default()
        .invoke_system(include_str!("transport.js"))
        .manage(locks)
        .manage(shelf)
        .manage(pins::stack::Stack::default())
        .invoke_handler(tauri::generate_handler![
            open_app,
            app_window,
            appearance::appearance,
            backdrop::backdrop,
            dock,
            panel,
            tray::inbox,
            tray::notices,
            pins::stack::stack,
            pins::receive_drop,
            pins::commit_drop,
            setup::start_local,
            setup::revise_remote,
            setup::verify_remote,
            setup::start_remote,
            switch::show_port,
            manage::manage_server,
            switch::change_port
        ])
        .setup(move |app| {
            open_shell(app.handle(), profile, data, logs, true, port, server)?;
            instance::serve(app.handle().clone(), activation);
            Ok(())
        })
        .run(context)
        .expect("relay");
}

fn open_shell(
    app: &AppHandle,
    profile: PathBuf,
    data: PathBuf,
    logs: PathBuf,
    live: bool,
    port: u16,
    runtime: std::sync::Arc<runtime::Runtime>,
) -> Result<(), Box<dyn std::error::Error>> {
    let win_state = if live {
        windows::Windows::load_live(data.join("tauri-windows.json"))
    } else {
        windows::Windows::load(data.join("preview-windows.json"))
    };
    let dock_mode = !win_state.preferences.lock().unwrap().integrated;
    app.manage(win_state);
    app.manage(Trial {
        current: RwLock::new(runtime),
        switching: AtomicBool::new(false),
        hidden: AtomicBool::new(false),
        profile,
        data,
        logs,
        live,
        opening: Mutex::new(()),
        migration: Mutex::default(),
    });
    app.add_capability(
        json!({"identifier":"port-local","windows":["port"],"local":true,
        "permissions":["allow-change-port","allow-manage-server"]})
        .to_string(),
    )?;
    dock::layout::migrate_index(app);
    grant(app, port)?;
    pins::icons::start(app);
    let hidden = env::args_os().any(|a| a == "--hidden" || a == "--trial-login");
    let restore = env::args_os().find_map(|arg| {
        arg.to_str()?
            .strip_prefix("--restore-apps=")
            .map(str::to_owned)
    });
    let ready = tray::start(app);
    let background = hidden
        && ready
            .recv_timeout(std::time::Duration::from_secs(2))
            .unwrap_or(false);
    app.state::<Trial>().hidden.store(
        background || (dock_mode && restore.is_none()),
        Ordering::Release,
    );
    let labels: &[&str] = if hidden || env::var_os("RELAY_TRIAL_FIVE_WINDOWS").is_none() {
        &["main", "dock"]
    } else {
        &["main", "app-notes", "app-chat", "dock", "panel"]
    };
    for label in labels {
        create(app, label).map_err(std::io::Error::other)?;
    }
    if let Some(apps) = restore {
        for id in apps.split(',').filter(|id| valid(id)).take(32) {
            let _ = open(app, id);
        }
    }
    shell::watch_edge(app);
    Ok(())
}

fn grant(app: &AppHandle, port: u16) -> tauri::Result<()> {
    let origin = format!("http://127.0.0.1:{port}");
    for (id, windows, permission) in [
        ("apps", vec!["main", "app-*"], "allow-open-app"),
        ("notifications", vec!["main", "dock"], "allow-inbox"),
        ("dock", vec!["dock"], "allow-dock"),
        ("panel", vec!["panel"], "allow-panel"),
        ("stack", vec!["stack"], "allow-stack"),
    ] {
        let mut permissions = vec![permission];
        if id == "notifications" {
            permissions.push("allow-notices");
        }
        if id == "apps" {
            permissions.push("allow-show-port");
            permissions.push("allow-app-window");
        }
        if matches!(id, "dock" | "panel") {
            permissions.extend(["allow-receive-drop", "allow-commit-drop"]);
        }
        if matches!(id, "apps" | "panel") {
            permissions.extend(["allow-appearance", "allow-backdrop"]);
        }
        let windows: Vec<_> = windows
            .into_iter()
            .map(|role| format!("p{port}-{role}"))
            .collect();
        app.add_capability(
            json!({"identifier":format!("{id}-{port}"),"windows":windows,"local":false,
                    "remote":{"urls":[format!("{origin}/*")]},"permissions":permissions})
            .to_string(),
        )?;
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
    // 세션을 고르거나 목록을 거른 뒤의 주소도 같은 창이다.
    assert!(check("http://127.0.0.1:55001/?q=a&window=new-1"));
    assert!(check("http://127.0.0.1:55001/sessions/ses_1?back=%2F&window=new-1"));
    assert!(!check("http://127.0.0.1:55001/sessions/ses_1?back=%2F"));
    assert!(!check("http://127.0.0.1:55001/sessions/ses_1?window=other"));
    assert!(!check("http://127.0.0.1:55001/sessions/?window=new-1"));
    assert!(!check("http://127.0.0.1:55001/sessions/a/b?window=new-1"));
    assert!(!check("http://127.0.0.1:55001/api/v1/notes?window=new-1"));
    assert!(!check("http://127.0.0.1:55002/sessions/ses_1?window=new-1"));
    assert!(!check("http://localhost:55001/sessions/ses_1?window=new-1"));
    assert!(!check("http://a@127.0.0.1:55001/sessions/ses_1?window=new-1"));
    let screen = |label: &str, path: &str| {
        allowed(base, label, &Url::parse(&format!("{base}{path}")).unwrap())
    };
    assert!(screen("main", "/") && screen("main", "/sessions/ses_1?back=%2F"));
    assert!(!screen("main", "/?window=new-1") && !screen("main", "/dock"));
    assert!(screen("dock", "/dock") && !screen("dock", "/") && !screen("dock", "/dock?a=1"));
    assert!(!screen("panel", "/sessions/ses_1") && !screen("other", "/"));
    assert!(!valid("Notes") && !valid("../x") && !valid(&"x".repeat(33)));
}
