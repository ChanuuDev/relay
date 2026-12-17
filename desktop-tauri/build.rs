#[path = "src/digest.rs"]
mod digest;

fn main() {
    let cli = std::path::Path::new("../dist/relay.exe");
    println!("cargo:rerun-if-changed=../dist/relay.exe");
    if cli.is_file() {
        println!(
            "cargo:rustc-env=PREVIEW_BUNDLE_HASH={}",
            digest::sha256(cli).unwrap()
        );
    }
    std::fs::create_dir_all("gen/wizard").unwrap();
    for (source, name) in [
        ("ui/index.html", "index.html"),
        ("ui/setup.js", "setup.js"),
        ("ui/port.html", "port.html"),
        ("ui/port.js", "port.js"),
        ("ui/blocked.html", "blocked.html"),
        ("ui/wizard.css", "wizard.css"),
        ("ui/icon.png", "icon.png"),
    ] {
        println!("cargo:rerun-if-changed={source}");
        std::fs::copy(source, format!("gen/wizard/{name}")).unwrap();
    }
    // 웹과 같은 PNG를 Windows 아이콘 컨테이너에 넣는다.
    let png = include_bytes!("../src/web/public/icons/app-192.png");
    let mut ico = vec![0, 0, 1, 0, 1, 0, 192, 192, 0, 0, 1, 0, 32, 0];
    ico.extend((png.len() as u32).to_le_bytes());
    ico.extend(22u32.to_le_bytes());
    ico.extend(png);
    std::fs::create_dir_all("icons").unwrap();
    std::fs::write("icons/icon.ico", ico).unwrap();
    // 이 폴더의 실행 파일은 개발 산출물이다(src/stage.rs). 설치하거나 시험 환경에 둘 때는 실행 파일만 옮기므로 이 표식이 따라가지 않는다.
    let out = std::path::PathBuf::from(std::env::var_os("OUT_DIR").unwrap());
    std::fs::write(
        out.ancestors().nth(3).unwrap().join("relay-environment.json"),
        "{\"schemaVersion\":1,\"environment\":\"build\"}\n",
    )
    .unwrap();
    println!("cargo:rerun-if-changed=../package.json");
    tauri_build::try_build(tauri_build::Attributes::new().app_manifest(
        tauri_build::AppManifest::new().commands(&[
            "open_app",
            "app_window",
            "appearance",
            "dock",
            "panel",
            "inbox",
            "notices",
            "stack",
            "receive_drop",
            "commit_drop",
            "start_local",
            "revise_remote",
            "verify_remote",
            "start_remote",
            "show_port",
            "change_port",
            "manage_server",
        ]),
    ))
    .unwrap();
}
