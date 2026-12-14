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
}

pub fn show(app: &AppHandle, profile: PathBuf, port: u16) -> tauri::Result<()> {
    app.add_capability(
        json!({"identifier":"local-setup","windows":["wizard"],"local":true,
        "permissions":["allow-start-local"]})
        .to_string(),
    )?;
    let directory = profile.with_extension("wizard");
    app.manage(Setup {
        profile,
        starting: Mutex::new(()),
    });
    WebviewWindowBuilder::new(app, "wizard", WebviewUrl::App("index.html".into()))
        .title("Relay Preview 설정")
        .data_directory(directory)
        .inner_size(680., 460.)
        .min_inner_size(400., 370.)
        .initialization_script(format!("window.initialPort={port}"))
        .on_navigation(|url| {
            url.origin().ascii_serialization() == "http://tauri.localhost"
                && matches!(url.path(), "/" | "/index.html")
        })
        .on_new_window(|_, _| NewWindowResponse::Deny)
        .build()?;
    Ok(())
}

#[tauri::command]
pub async fn start_local(window: WebviewWindow, port: u16) -> Result<(), &'static str> {
    let url = window.url().map_err(|_| "창이 닫혔습니다.")?;
    if window.label() != "wizard"
        || url.origin().ascii_serialization() != "http://tauri.localhost"
        || !matches!(url.path(), "/" | "/index.html")
    {
        return Err("설정 창에서만 실행할 수 있습니다.");
    }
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
    if !matches!(config.try_exists(), Ok(false)) {
        return Err("기존 설정이 있어 새 설정을 저장하지 않았습니다.");
    }
    let runtime = prepared
        .start()
        .map_err(|_| "시험 서버가 응답하지 않습니다. 포트를 확인하세요.")?;
    if !runtime.owned() {
        return Err("다른 서버가 먼저 시작되었습니다. 설정을 변경하지 않았습니다.");
    }
    // 설정이 생기면 원본을 덮지 않는다. 임시 파일과 같은 볼륨에서 완성된 내용만 공개한다.
    let staging = data.join("setup.tmp");
    let mut file = File::create_new(&staging).map_err(|_| "임시 설정 파일을 만들 수 없습니다.")?;
    let saved = (|| -> std::io::Result<()> {
        let settings = json!({"mode":"local","schemaVersion":2,"webPort":port,"retentionDays":30});
        file.write_all(settings.to_string().as_bytes())?;
        file.sync_all()?;
        drop(file);
        fs::hard_link(&staging, &config)
    })();
    let _ = fs::remove_file(staging);
    saved.map_err(|_| "설정을 저장하지 못했습니다. 기존 파일은 그대로 유지됩니다.")?;
    crate::open_shell(app, setup.profile.clone(), port, runtime)
        .map_err(|_| "화면을 열지 못했습니다. 시험 앱을 다시 시작하세요.")?;
    window.close().map_err(|_| "설정 창을 닫지 못했습니다.")
}
