pub(crate) mod wallpaper;
use crate::{authorize, create, grant, preferences::PortEdit, process::listener, role, Trial};
use serde_json::{json, Value};
use std::{
    net::TcpListener,
    sync::{atomic::Ordering, mpsc},
    thread,
    time::{Duration, Instant},
};
use tauri::{
    webview::NewWindowResponse, AppHandle, Manager, WebviewUrl, WebviewWindow, WebviewWindowBuilder,
};

type Result<T> = std::result::Result<T, &'static str>;
const WINDOW: &str = "창을 준비하지 못했습니다. 기존 포트를 유지합니다.";
const UNSAVED: &str = "편집 중인 내용, 미전송 자료 또는 별도 저장 자료가 있어 변경하지 않았습니다.";
const EXTERNAL: &str = "이 앱이 시작한 로컬 시험 서버에서만 포트를 바꿀 수 있습니다.";
const RESTORE: &str = "기존 서버를 복구하지 못했습니다. 포트와 설정 파일을 확인하세요.";
const BUSY: &str = "이미 변경 중입니다.";

#[tauri::command]
pub async fn show_port(window: WebviewWindow) -> Result<()> {
    open_port(&window)
}

pub fn open_port(window: &WebviewWindow) -> Result<()> {
    authorize(&window, "main")?;
    if !matches!(role(&window), "main" | "app-settings") {
        return Err(EXTERNAL);
    }
    let app = window.app_handle();
    settings(app)
}

pub fn settings(app: &AppHandle) -> Result<()> {
    if let Some(panel) = app.get_webview_window("port") {
        let _ = panel.unminimize();
        return panel.set_focus().map_err(|_| WINDOW);
    }
    let trial = app.state::<Trial>();
    let port = trial.runtime().port;
    WebviewWindowBuilder::new(app, "port", WebviewUrl::App("port.html".into()))
        .title(format!("{} · 서버 설정", crate::stage::name(trial.live)))
        .inner_size(610., 720.)
        .min_inner_size(400., 370.)
        .data_directory(trial.profile.clone())
        .initialization_script(format!(
            "window.initialPort={port};window.relayApp={}",
            serde_json::json!({"name":crate::stage::name(trial.live),"startup":match (trial.live, crate::stage::staging().is_some()) {
                (false, _) => "trial",
                (true, false) => "windows",
                (true, true) => "none",
            }})
        ))
        .on_navigation(|url| url.as_str() == "http://tauri.localhost/port.html")
        .on_new_window(|_, _| NewWindowResponse::Deny)
        .build()
        .map_err(|_| WINDOW)?;
    Ok(())
}

pub(crate) fn eval(window: &WebviewWindow, script: &str) -> Result<Value> {
    let (tx, rx) = mpsc::channel();
    window
        .eval_with_callback(script, move |raw| {
            let _ = tx.send(raw);
        })
        .map_err(|_| WINDOW)?;
    serde_json::from_str(
        &rx.recv_timeout(Duration::from_secs(3))
            .map_err(|_| WINDOW)?,
    )
    .map_err(|_| WINDOW)
}

pub(crate) fn ready(window: &WebviewWindow, script: &str) -> Result<()> {
    let deadline = Instant::now() + Duration::from_secs(8);
    while Instant::now() < deadline {
        match eval(window, script)? {
            Value::Bool(true) => return Ok(()),
            Value::String(s) if s == "blocked" => return Err(UNSAVED),
            _ => thread::sleep(Duration::from_millis(75)),
        }
    }
    Err(WINDOW)
}

pub(crate) fn snapshot(window: &WebviewWindow) -> Result<Value> {
    let value = eval(window, include_str!("switch/snapshot.js"))?;
    if !value.is_object() {
        return Err(UNSAVED);
    }
    Ok(value)
}

fn windows(app: &AppHandle, port: u16) -> Vec<WebviewWindow> {
    let prefix = format!("p{port}-");
    app.webview_windows()
        .into_iter()
        .filter_map(|(label, w)| label.starts_with(&prefix).then_some(w))
        .collect()
}

fn prepare_windows(
    app: &AppHandle,
    next: u16,
    previous: &[WebviewWindow],
    saved: &Value,
    source: &WebviewWindow,
    images: &[Value],
    staged: &mut Option<WebviewWindow>,
) -> Result<Vec<WebviewWindow>> {
    grant(app, next).map_err(|_| WINDOW)?;
    // 새 주소의 앱 스크립트보다 먼저 상태를 복원한다. 기존 자료가 있는 주소는 덮지 않는다.
    let url =
        tauri::Url::parse(&format!("http://127.0.0.1:{next}/api/v1/health")).map_err(|_| WINDOW)?;
    let target = url.clone();
    let seed = WebviewWindowBuilder::new(
        app,
        format!("p{next}-seed"),
        WebviewUrl::External(url.clone()),
    )
    .visible(false)
    .data_directory(app.state::<Trial>().profile.clone())
    .on_navigation(move |address| address == &target)
    .on_new_window(|_, _| NewWindowResponse::Deny)
    .build()
    .map_err(|_| WINDOW)?;
    crate::origin::restrict(&seed, url.clone()).map_err(|_| WINDOW)?;
    ready(
        &seed,
        &format!(
            "location.href==={} && document.readyState==='complete'",
            json!(url.as_str())
        ),
    )?;
    if eval(&seed, "localStorage.length===0")? != true || !wallpaper::inspect(&seed)?.is_empty() {
        return Err("대상 포트에 이전 웹 자료가 남아 있습니다. 다른 포트를 선택하세요.");
    }
    *staged = Some(seed.clone());
    wallpaper::copy(source, &seed, images)?;
    let restore = format!(
        r#"(() => {{
            if (localStorage.length) return false;
            const saved = JSON.parse({});
            const written = new Map();
            window.__rollbackSettings = () => {{
                for (const [key, value] of written) {{
                    if (localStorage.getItem(key) === value) localStorage.removeItem(key);
                }}
                localStorage.removeItem("relay-dock-look");
                return true;
            }};
            const keys = Object.keys(saved).filter(key => key !== "relay-wallpaper");
            if (saved["relay-wallpaper"] !== undefined) keys.push("relay-wallpaper");
            for (const key of keys) {{
                if (localStorage.getItem(key) !== null) return false;
                localStorage.setItem(key, saved[key]);
                written.set(key, saved[key]);
            }}
            return true;
        }})()"#,
        json!(saved.to_string())
    );
    if eval(&seed, &restore)? != true || snapshot(&seed)? != *saved {
        return Err(UNSAVED);
    }
    let mut opened = Vec::new();
    for old in previous {
        let name = role(old);
        let new = create(app, name).map_err(|_| WINDOW)?;
        if name != "dock" {
            new.set_size(old.inner_size().map_err(|_| WINDOW)?)
                .map_err(|_| WINDOW)?;
            new.set_position(old.outer_position().map_err(|_| WINDOW)?)
                .map_err(|_| WINDOW)?;
        }
        opened.push(new);
    }
    for window in &opened {
        let check = match role(window) {
            "dock" => "document.documentElement.dataset.previewReady==='dock'",
            "stack" => "document.documentElement.dataset.previewReady==='stack'",
            "panel" => "document.documentElement.dataset.previewReady==='panel'",
            "main" => "window.relayPreview?.version===1 && !!document.querySelector('[data-shell=desktop]')",
            _ => "window.relayPreview?.version===1 && !!document.querySelector('[data-shell=popout]')",
        };
        ready(window, check)?;
        if eval(window, "document.documentElement.inert=true")? != true {
            return Err(WINDOW);
        }
    }
    Ok(opened)
}

fn discard_windows(app: &AppHandle, next: u16, staged: Option<WebviewWindow>) {
    for page in windows(app, next) {
        if role(&page) != "seed" || staged.is_none() {
            let _ = page.destroy();
        }
    }
    // 새 창에서 따로 수정된 내용은 보존하고 이번 인계로 쓴 값만 되돌린다.
    let Some(seed) = staged else { return };
    let deadline = Instant::now() + Duration::from_secs(3);
    while windows(app, next).len() > 1 && Instant::now() < deadline {
        thread::sleep(Duration::from_millis(50));
    }
    if windows(app, next).len() == 1 {
        let _ = eval(&seed, "window.__rollbackSettings?.()");
        wallpaper::rollback(&seed);
    }
    let _ = seed.destroy();
}

#[tauri::command]
pub async fn change_port(window: WebviewWindow, before: u16, next: u16) -> Result<()> {
    if window.label() != "port"
        || window.url().map_err(|_| WINDOW)?.as_str() != "http://tauri.localhost/port.html"
    {
        return Err(EXTERNAL);
    }
    let app = window.app_handle();
    let trial = window.state::<Trial>();
    let _guard = trial.opening.try_lock().map_err(|_| BUSY)?;
    let old = trial.runtime();
    if old.port != before
        || !old.owned()
        || !old.active()
        || old.validate_config().map_err(|_| EXTERNAL)?.is_some()
    {
        return Err(EXTERNAL);
    }
    if next < 1024 || before == next {
        return Err("1024 이상의 다른 포트를 입력하세요.");
    }
    if !matches!(listener(next), Ok(None)) || TcpListener::bind(("127.0.0.1", next)).is_err() {
        return Err("이미 사용 중이거나 예약된 포트입니다.");
    }
    let data = trial.data.clone();
    let edit = PortEdit::begin(&data, before)?;
    crate::pins::stack::fold(app);
    let previous = windows(app, before);
    let main = previous.iter().find(|w| role(w) == "main").ok_or(WINDOW)?;
    let mut frozen = Vec::new();
    trial.switching.store(true, Ordering::Release);
    let result = (|| {
        for page in &previous {
            if eval(page, include_str!("freeze.js"))? != true {
                return Err(UNSAVED);
            }
            frozen.push(page);
        }
        for page in &previous {
            ready(page,"document.documentElement.dataset.transfer==='ready' ? true : document.documentElement.dataset.transfer")?;
        }
        // 채팅 초안은 마지막 입력 후 400ms에 저장된다. 입력을 막은 뒤 한 번 더 확인한다.
        thread::sleep(Duration::from_millis(500));
        for page in &previous {
            if eval(
                page,
                "document.documentElement.inert && window.__previewSaving === false",
            )? != true
            {
                return Err(UNSAVED);
            }
        }
        let saved = snapshot(main)?;
        let images = wallpaper::inspect(main)?;
        if let Some(raw) = saved["relay-wallpaper"].as_str() {
            let selected: Value = serde_json::from_str(raw).map_err(|_| UNSAVED)?;
            let id = selected["id"]
                .as_str()
                .filter(|s| !s.is_empty())
                .unwrap_or("custom");
            if selected["kind"] == "custom" && !images.iter().any(|item| item["id"] == id) {
                return Err(UNSAVED);
            }
        }
        let build = old
            .suspend()
            .map_err(|e| crate::manage::change_error(e, EXTERNAL))?;
        let mut staged = None;
        let candidate = (|| {
            let new = old
                .candidate(next, &build)
                .map_err(|_| "새 서버를 시작하지 못했습니다.")?;
            *trial.current.write().unwrap() = new.clone();
            let opened = prepare_windows(app, next, &previous, &saved, main, &images, &mut staged)?;
            if !new.active()
                || snapshot(main)? != saved
                || windows(app, next).len() != opened.len() + 1
                || windows(app, before).len() != previous.len()
            {
                return Err(WINDOW);
            }
            for page in &opened {
                if !crate::allowed(
                    &format!("http://127.0.0.1:{next}"),
                    role(page),
                    &page.url().map_err(|_| WINDOW)?,
                ) {
                    return Err(WINDOW);
                }
                if previous
                    .iter()
                    .find(|old| role(old) == role(page))
                    .is_none_or(|old| old.is_visible().unwrap_or(true))
                {
                    page.show().map_err(|_| WINDOW)?;
                }
            }
            new.validate_config()
                .map_err(|_| "설정 파일을 확인하세요.")?;
            let restored = snapshot(staged.as_ref().ok_or(WINDOW)?)?;
            if saved.get("relay-chat-drafts-v1") != restored.get("relay-chat-drafts-v1") {
                return Err(UNSAVED);
            }
            wallpaper::verify(main)?;
            wallpaper::verify(staged.as_ref().ok_or(WINDOW)?)?;
            edit.commit(&data, next)?;
            for page in opened {
                let _ = page.eval("document.documentElement.inert=false");
            }
            if let Some(seed) = staged.take() {
                let _ = seed.destroy();
            }
            new.watch();
            Ok(())
        })();
        if let Err(error) = candidate {
            let current = trial.runtime();
            if current.port == next {
                discard_windows(app, next, staged.take());
                if current.owned() {
                    let _ = current.suspend();
                }
                *trial.current.write().unwrap() = old.clone();
            }
            old.resume(&build).map_err(|_| RESTORE)?;
            return Err(error);
        }
        for page in &previous {
            let _ = page.destroy();
        }
        Ok(())
    })();
    trial.switching.store(false, Ordering::Release);
    crate::tray::wake(app);
    if result.is_ok() {
        let _ = crate::shell::apply(app);
    }
    if result.is_err() {
        for page in frozen {
            let _ = page.eval("document.documentElement.inert=false;delete document.documentElement.dataset.transfer;delete window.__relayWallpapers");
        }
    }
    result
}
