fn main() {
    std::fs::create_dir_all("gen/wizard").unwrap();
    for (source, name) in [
        ("ui/index.html", "index.html"),
        ("ui/setup.js", "setup.js"),
        ("ui/port.html", "port.html"),
        ("ui/port.js", "port.js"),
        ("../desktop/src/renderer/wizard.css", "wizard.css"),
        ("../desktop/resources/icon.png", "icon.png"),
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
    println!("cargo:rerun-if-changed=../package.json");
    tauri_build::try_build(tauri_build::Attributes::new().app_manifest(
        tauri_build::AppManifest::new().commands(&[
            "open_app",
            "dock",
            "panel",
            "receive_drop",
            "commit_drop",
            "start_local",
            "revise_remote",
            "verify_remote",
            "start_remote",
            "show_port",
            "change_port",
        ]),
    ))
    .unwrap();
}
