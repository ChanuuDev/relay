use crate::remote::{Input, Registration};
use crate::{process::listener, runtime::Runtime};
use serde_json::json;
use std::{
    fs::{self, File},
    io::Write,
    path::PathBuf,
    sync::Mutex,
};
use tauri::{
    webview::NewWindowResponse, AppHandle, Manager, WebviewUrl, WebviewWindow, WebviewWindowBuilder,
};

pub struct Setup {
    profile: PathBuf,
    starting: Mutex<()>,
    registration: Mutex<Registration>,
    saved: Mutex<Option<serde_json::Value>>,
}

// 호환 확인이 실패하면 서버와 관리 명령을 등록하지 않고 안내만 표시한다.
pub fn blocked(
    context: tauri::Context<tauri::Wry>,
    profile: PathBuf,
    reason: crate::runtime::Failure,
    live: bool,
) {
    use crate::runtime::Failure;
    let message = match reason {
        Failure::InstallRequired => "Relay CLI를 찾지 못했습니다. Relay를 다시 설치한 뒤 열어 주세요.",
        Failure::Incompatible => "설치된 CLI에서 서버 상태 확인, 창 연결, 원격 인증 기능을 모두 확인하지 못했습니다. 기존 앱을 사용하고 호환되는 CLI를 준비해 주세요.",
        Failure::UpdatePending => "업데이트 또는 앱 전환이 끝나지 않았습니다. 해당 작업을 완료하거나 복구한 뒤 다시 열어 주세요.",
        _ => "설치 파일이나 복구 기록을 확인할 수 없습니다. 기존 파일을 보존하고 백업과 설치 상태를 확인해 주세요.",
    };
    if let Some(stage) = crate::stage::staging().filter(|_| live) {
        stage.report(&format!("{message} ({reason:?})"));
    }
    notice(context, profile, message, live)
}

/// 열지 않은 까닭만 보이는 창. 서버와 관리 명령은 등록하지 않는다.
pub fn notice(context: tauri::Context<tauri::Wry>, profile: PathBuf, message: &str, live: bool) {
    let script = format!(
        "addEventListener('DOMContentLoaded',()=>document.getElementById('reason').textContent={})",
        json!(message)
    );
    tauri::Builder::default()
        .setup(move |app| {
            WebviewWindowBuilder::new(app, "blocked", WebviewUrl::App("blocked.html".into()))
                .title(format!("{} · 시작 확인", crate::stage::name(live)))
                .data_directory(profile)
                .inner_size(510., 350.)
                .min_inner_size(380., 300.)
                .on_navigation(|url| url.as_str() == "http://tauri.localhost/blocked.html")
                .on_new_window(|_, _| NewWindowResponse::Deny)
                .initialization_script(script)
                .build()?;
            Ok(())
        })
        .run(context)
        .expect("preview status");
}

pub fn show(app: &AppHandle, profile: PathBuf, port: u16) -> tauri::Result<()> {
    app.add_capability(
        json!({"identifier":"local-setup","windows":["wizard"],"local":true,
        "permissions":["allow-start-local","allow-revise-remote","allow-verify-remote","allow-start-remote"]})
        .to_string(),
    )?;
    let directory = profile.with_extension("wizard");
    app.manage(Setup {
        profile,
        starting: Mutex::new(()),
        registration: Mutex::default(),
        saved: Mutex::default(),
    });
    let remote = crate::remote::endpoint().is_some();
    let device = remote.then(|| {
        std::env::var("COMPUTERNAME")
            .ok()
            .filter(|name| !name.trim().is_empty() && name.encode_utf16().count() <= 100)
            .unwrap_or_else(|| "내 PC".into())
    });
    WebviewWindowBuilder::new(app, "wizard", WebviewUrl::App("index.html".into()))
        .title("Relay Preview 설정")
        .data_directory(directory)
        .inner_size(680., if remote { 720. } else { 460. })
        .min_inner_size(400., 370.)
        .initialization_script(format!(
            "window.initialPort={port};window.remoteTrial={remote};window.defaultDeviceName={}",
            serde_json::json!(device)
        ))
        .on_navigation(|url| {
            url.origin().ascii_serialization() == "http://tauri.localhost"
                && matches!(url.path(), "/" | "/index.html")
        })
        .on_new_window(|_, _| NewWindowResponse::Deny)
        .build()?;
    Ok(())
}

fn authorize(window: &WebviewWindow) -> Result<(), &'static str> {
    let url = window.url().map_err(|_| "창이 닫혔습니다.")?;
    if window.label() != "wizard"
        || url.origin().ascii_serialization() != "http://tauri.localhost"
        || !matches!(url.path(), "/" | "/index.html")
    {
        return Err("설정 창에서만 실행할 수 있습니다.");
    }
    Ok(())
}

#[tauri::command]
pub fn revise_remote(window: WebviewWindow, revision: u32) -> Result<(), &'static str> {
    authorize(&window)?;
    let setup = window.state::<Setup>();
    let mut state = setup.registration.lock().unwrap();
    if revision > state.revision {
        state.revision = revision;
        state.confirmed = None;
    }
    Ok(())
}

#[tauri::command]
pub async fn verify_remote(
    window: WebviewWindow,
    input: Input,
    revision: u32,
) -> Result<bool, &'static str> {
    authorize(&window)?;
    let setup = window.state::<Setup>();
    let _guard = setup
        .starting
        .try_lock()
        .map_err(|_| "다른 작업이 진행 중입니다.")?;
    const CHANGED: &str = "입력이 바뀌었습니다. 다시 확인하세요.";
    {
        let mut state = setup.registration.lock().unwrap();
        if revision != state.revision {
            return Err(CHANGED);
        }
        state.confirmed = None;
    }
    let root = setup.profile.parent().unwrap();
    if !matches!(root.join("data/config.json").try_exists(), Ok(false))
        || !matches!(root.join("data/storage.json").try_exists(), Ok(false))
    {
        return Err("기존 설정이나 저장소가 있어 기기를 등록하지 않았습니다.");
    }
    let (id, created) = input.verify(root)?;
    let mut state = setup.registration.lock().unwrap();
    if revision != state.revision {
        return Err(CHANGED);
    }
    state.confirmed = Some((input, id));
    Ok(created)
}

#[tauri::command]
pub async fn start_local(window: WebviewWindow, port: u16) -> Result<(), &'static str> {
    start(window, port, None)
}

#[tauri::command]
pub async fn start_remote(
    window: WebviewWindow,
    port: u16,
    input: Input,
    revision: u32,
) -> Result<(), &'static str> {
    start(window, port, Some((input, revision)))
}

fn start(
    window: WebviewWindow,
    port: u16,
    remote: Option<(Input, u32)>,
) -> Result<(), &'static str> {
    authorize(&window)?;
    let app = window.app_handle();
    let setup = app.state::<Setup>();
    let _guard = setup
        .starting
        .try_lock()
        .map_err(|_| "이미 서버를 시작하고 있습니다.")?;
    if app.try_state::<crate::Trial>().is_some() {
        return Err("이미 서버가 실행 중입니다.");
    }
    if port < 1024 {
        return Err("1024 이상의 포트를 입력하세요.");
    }
    if !matches!(listener(port), Ok(None)) {
        return Err("이미 사용 중인 포트입니다. 다른 포트를 입력하세요.");
    }
    let prepared = Runtime::prepare(&setup.profile, port, app.package_info().version.to_string())
        .map_err(|_| "시험 환경을 확인할 수 없습니다.")?;
    let data = setup.profile.parent().unwrap().join("data");
    let config = data.join("config.json");
    let mut settings = json!({"mode":"local","schemaVersion":2,"webPort":port,"retentionDays":30});
    if let Some((input, revision)) = remote {
        let state = setup.registration.lock().unwrap();
        let (_, id) = state
            .confirmed
            .as_ref()
            .filter(|(prior, _)| prior == &input && revision == state.revision)
            .ok_or("현재 입력으로 기기 등록을 확인하세요.")?;
        settings["mode"] = json!("remote");
        settings["remote"] = input.settings(id);
    }
    let mut saved = setup.saved.lock().unwrap();
    if !matches!(config.try_exists(), Ok(false)) {
        // 이 창에서 저장한 값이 그대로인 경우 서버 기동만 재시도한다.
        if saved.as_ref() != Some(&settings)
            || fs::read(&config).ok().as_deref() != Some(settings.to_string().as_bytes())
        {
            return Err("기존 설정이 있어 새 설정을 저장하지 않았습니다.");
        }
    } else {
        prepared
            .validate_config()
            .map_err(|_| "저장소 설정을 확인하세요.")?;
        save(&data, &settings)?;
        *saved = Some(settings);
    }
    let runtime = prepared
        .start()
        .map_err(|_| "설정은 저장됐지만 서버를 열지 못했습니다. 같은 설정으로 다시 시도하세요.")?;
    if !runtime.owned() {
        return Err("설정 저장 후 다른 서버가 먼저 시작되었습니다.");
    }
    let root = setup.profile.parent().unwrap().to_path_buf();
    crate::open_shell(
        app,
        setup.profile.clone(),
        root.join("data"),
        root.join("logs"),
        false,
        port,
        runtime,
    )
    .map_err(|_| "화면을 열지 못했습니다. 시험 앱을 다시 시작하세요.")?;
    window.close().map_err(|_| "설정 창을 닫지 못했습니다.")
}

fn save(data: &std::path::Path, settings: &serde_json::Value) -> Result<(), &'static str> {
    let config = data.join("config.json");
    // 설정이 생기면 원본을 덮지 않는다. 임시 파일과 같은 볼륨에서 완성된 내용만 공개한다.
    let staging = data.join("setup.tmp");
    let mut file = File::create_new(&staging).map_err(|_| "임시 설정 파일을 만들 수 없습니다.")?;
    let saved = (|| -> std::io::Result<()> {
        file.write_all(settings.to_string().as_bytes())?;
        file.sync_all()?;
        drop(file);
        fs::hard_link(&staging, &config)
    })();
    let _ = fs::remove_file(staging);
    saved.map_err(|_| "설정을 저장하지 못했습니다. 기존 파일은 그대로 유지됩니다.")
}
