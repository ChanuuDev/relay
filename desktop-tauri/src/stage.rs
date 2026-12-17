//! 실행 파일 옆의 환경 표식(relay-environment.json, src/environment.ts와 같은 형식)을 읽는다.
//! 시험 앱은 전용 실행기(relay stage open)가 준 자리만 쓰고, 하나라도 빠지거나 어긋나면 운영 자리로 돌아가지 않고 멈춘다.

use serde_json::{json, Value};
use std::{
    env, fs, io,
    os::windows::{fs::MetadataExt, process::CommandExt},
    path::{Path, PathBuf},
    process::{Command, Stdio},
    sync::OnceLock,
};

const MARK: &str = "relay-environment.json";
/// 전용 실행기가 읽는 시작 결과(src/stage/run.ts).
const REPORT: &str = "last-start.json";

#[derive(Debug, Clone, PartialEq)]
pub struct Stage {
    pub id: String,
    pub root: PathBuf,
    candidate: String,
}

#[derive(Debug, Clone, PartialEq)]
pub enum Kind {
    Production,
    /// 개발 산출물. 저장소를 분명히 주지 않으면 열지 않는다.
    Build,
    Staging(Stage),
    /// 표식이 있지만 읽을 수 없거나 모르는 값이다. 운영으로 여기지 않는다.
    Unknown,
}

pub struct Paths {
    pub data: PathBuf,
    pub profile: PathBuf,
    pub logs: PathBuf,
    pub cli: PathBuf,
}

fn read(file: &Path) -> io::Result<Option<Value>> {
    let bytes = match fs::read(file) {
        Ok(bytes) => bytes,
        Err(e) if e.kind() == io::ErrorKind::NotFound => return Ok(None),
        Err(e) => return Err(e),
    };
    serde_json::from_slice(bytes.strip_prefix(b"\xef\xbb\xbf").unwrap_or(&bytes))
        .map(Some)
        .map_err(Into::into)
}

fn parse(value: Option<Value>) -> Kind {
    let Some(value) = value else {
        return Kind::Production;
    };
    let text = |key: &str| value[key].as_str().filter(|s| !s.is_empty());
    if value["schemaVersion"] != 1 {
        return Kind::Unknown;
    }
    match (text("environment"), text("id"), text("root"), text("candidate")) {
        (Some("build"), ..) => Kind::Build,
        (Some("staging"), Some(id), Some(root), Some(candidate)) if Path::new(root).is_absolute() => {
            Kind::Staging(Stage {
                id: id.into(),
                root: root.into(),
                candidate: candidate.into(),
            })
        }
        _ => Kind::Unknown,
    }
}

pub fn kind() -> &'static Kind {
    static KIND: OnceLock<Kind> = OnceLock::new();
    KIND.get_or_init(|| {
        let Ok(exe) = env::current_exe() else {
            return Kind::Unknown;
        };
        read(&exe.with_file_name(MARK)).map_or(Kind::Unknown, parse)
    })
}

pub fn staging() -> Option<&'static Stage> {
    match kind() {
        Kind::Staging(stage) => Some(stage),
        _ => None,
    }
}

/// 창과 트레이에 적는 앱 이름. live가 아니면 자동 시험용 미리보기다.
pub fn name(live: bool) -> &'static str {
    match (live, staging()) {
        (false, _) => "Relay Preview",
        (true, None) => "Relay",
        (true, Some(_)) => "Relay 시험",
    }
}

/// 이 앱이 이어받아도 되는 서버의 환경 이름(응답 머리글 Relay-Environment).
pub fn label() -> String {
    match kind() {
        Kind::Staging(stage) => format!("staging:{}", stage.id),
        Kind::Build => "build".into(),
        _ => "production".into(),
    }
}

/// 있는 데까지만 실제 경로로 푼다.
fn real(path: &Path) -> PathBuf {
    path.canonicalize().unwrap_or_else(|_| match (path.parent(), path.file_name()) {
        (Some(parent), Some(name)) => real(parent).join(name),
        _ => path.to_owned(),
    })
}

/// path가 outer 안에 있고, 그 사이에 링크나 정션이 없는가.
fn inside(outer: &Path, path: &Path) -> bool {
    let (outer, target) = (real(outer), real(path));
    if target == outer || !target.starts_with(&outer) {
        return false;
    }
    let mut current = path;
    while real(current) != outer {
        if fs::symlink_metadata(current).is_ok_and(|meta| meta.file_attributes() & 0x400 != 0) {
            return false;
        }
        match current.parent() {
            Some(parent) => current = parent,
            None => return false,
        }
    }
    true
}

fn given(name: &str) -> Option<PathBuf> {
    env::var_os(name)
        .filter(|v| !v.is_empty())
        .map(PathBuf::from)
}

impl Stage {
    fn check(
        &self,
        exe: &Path,
        get: impl Fn(&str) -> Option<PathBuf>,
    ) -> Result<Paths, &'static str> {
        const MISSING: &str = "시험 환경에 필요한 값이 빠져 있습니다. 시험 실행기(relay stage open)로 여세요.";
        const OUTSIDE: &str = "시험 환경의 자리 밖을 가리키는 값이 있어 열지 않았습니다.";
        let data = get("RELAY_DATA_DIR").ok_or(MISSING)?;
        let profile = get("RELAY_TAURI_PROFILE").ok_or(MISSING)?;
        let cli = get("RELAY_CLI_PATH").ok_or(MISSING)?;
        let home = get("RELAY_USER_HOME").ok_or(MISSING)?;
        get("RELAY_SKIP_HOOK_INSTALL").ok_or(MISSING)?;
        let release = self.root.join("releases").join(&self.candidate);
        if !inside(&self.root.join("data"), &data)
            || !inside(&self.root.join("webview"), &profile)
            || !inside(&release.join("cli"), &cli)
            || !inside(&self.root, &home)
            || !inside(&release.join("desktop"), exe)
        {
            return Err(OUTSIDE);
        }
        let generation = real(&data);
        let mark = read(&data.join(MARK)).ok().flatten().unwrap_or_default();
        if mark["environment"] != "staging"
            || mark["id"] != self.id.as_str()
            || mark["generation"].as_str() != generation.file_name().and_then(|s| s.to_str())
        {
            return Err("시험 자료의 표식이 이 시험 환경과 다릅니다. 자료를 열지 않았습니다.");
        }
        if !matches!(read(&cli.with_file_name(MARK)).map(parse), Ok(Kind::Staging(ref other)) if other == self)
        {
            return Err("시험 CLI의 표식이 이 앱과 다릅니다.");
        }
        Ok(Paths {
            logs: data.join("logs"),
            data,
            profile,
            cli,
        })
    }

    pub fn paths(&self) -> Result<Paths, &'static str> {
        let exe = env::current_exe().map_err(|_| "실행 파일의 위치를 확인하지 못했습니다.")?;
        self.check(&exe, given)
    }

    /// 탐색기나 바로가기로 바로 연 경우다. 값을 짐작하지 않고 옆에 둔 시험 CLI의 실행기에 맡긴다.
    pub fn hand_over(&self) -> Result<(), String> {
        let cli = self
            .root
            .join("releases")
            .join(&self.candidate)
            .join("cli/relay.exe");
        let run = Command::new(cli)
            .args(["stage", "open", "--json"])
            .env("RELAY_SKIP_HOOK_INSTALL", "1")
            .creation_flags(windows::Win32::System::Threading::CREATE_NO_WINDOW.0)
            .stdin(Stdio::null())
            .stdout(Stdio::null())
            .stderr(Stdio::piped())
            .output()
            .map_err(|_| "시험 실행기를 찾지 못했습니다. relay stage install로 다시 설치하세요.")?;
        if run.status.success() {
            return Ok(());
        }
        let error: Value = serde_json::from_slice(&run.stderr).unwrap_or_default();
        Err(error["error"]["message"]
            .as_str()
            .unwrap_or("시험 환경을 열지 못했습니다.")
            .to_owned())
    }

    pub fn blocked_profile(&self) -> PathBuf {
        self.root.join("webview").join("blocked")
    }

    pub fn report(&self, message: &str) {
        let _ = fs::write(
            self.root.join(REPORT),
            json!({"ok":false,"message":message}).to_string(),
        );
    }
}

/// 전용 실행기를 거쳐 왔는가. 한 번 맡긴 뒤에도 값이 빠져 있으면 다시 맡기지 않고 멈춘다.
pub fn launched() -> bool {
    env::var_os("RELAY_STAGE_LAUNCH").is_some()
}

/// 개발 산출물이 이 PC에 설치해 쓰는 운영 자료를 여는 일을 막는다.
pub fn build_allowed(home: &Path) -> bool {
    given("RELAY_DATA_DIR").is_some_and(|data| {
        let production = real(&home.join(".relay"));
        !real(&data).starts_with(&production)
    }) && given("RELAY_TAURI_PROFILE").is_some()
}

/// 앱 아이콘의 오른쪽 아래에 주황 점을 찍어 작업 표시줄에서 운영 창과 가린다.
pub fn mark_icon(image: tauri::image::Image<'static>) -> tauri::image::Image<'static> {
    let (width, height) = (image.width(), image.height());
    let mut pixels = image.rgba().to_vec();
    let side = width.min(height) as f32;
    let (radius, ring) = (side * 0.21, side * 0.035);
    let (cx, cy) = (width as f32 - radius - ring, height as f32 - radius - ring);
    for y in 0..height {
        for x in 0..width {
            let distance = ((x as f32 + 0.5 - cx).powi(2) + (y as f32 + 0.5 - cy).powi(2)).sqrt();
            let color = if distance <= radius {
                [0xea, 0x58, 0x0c, 0xff]
            } else if distance <= radius + ring {
                [0xff, 0xff, 0xff, 0xff]
            } else {
                continue;
            };
            let at = ((y * width + x) * 4) as usize;
            pixels[at..at + 4].copy_from_slice(&color);
        }
    }
    tauri::image::Image::new_owned(pixels, width, height)
}

#[test]
fn marks_are_never_taken_for_production() {
    let stage = json!({"schemaVersion":1,"environment":"staging","id":"stage-1","root":"C:\\stage","candidate":"c-1"});
    assert!(matches!(parse(Some(stage.clone())), Kind::Staging(_)));
    assert_eq!(parse(None), Kind::Production);
    assert_eq!(
        parse(Some(json!({"schemaVersion":1,"environment":"build"}))),
        Kind::Build
    );
    for change in [
        json!({"schemaVersion":2}),
        json!({"environment":"stagin"}),
        json!({"id":""}),
        json!({"root":"stage"}),
        json!({"candidate":null}),
    ] {
        let mut broken = stage.clone();
        for (key, value) in change.as_object().unwrap() {
            broken[key] = value.clone();
        }
        assert_eq!(parse(Some(broken)), Kind::Unknown);
    }
}

#[test]
fn staging_opens_only_its_own_places() {
    let base = env::temp_dir().join(format!("relay-stage-rust-{}", std::process::id()));
    let root = base.join("stage");
    let stage = Stage {
        id: "stage-1".into(),
        root: root.clone(),
        candidate: "c-1".into(),
    };
    let release = root.join("releases/c-1");
    let data = root.join("data/gen-1");
    for dir in [
        release.join("cli"),
        release.join("desktop"),
        data.clone(),
        root.join("webview"),
        root.join("home"),
        base.join("everyday/.relay"),
    ] {
        fs::create_dir_all(dir).unwrap();
    }
    let exe = release.join("desktop/RelayStage.exe");
    fs::write(&exe, "").unwrap();
    fs::write(release.join("cli/relay.exe"), "").unwrap();
    let install = json!({"schemaVersion":1,"environment":"staging","id":"stage-1","root":root,"candidate":"c-1"});
    fs::write(release.join("cli").join(MARK), install.to_string()).unwrap();
    let mark = |id: &str| {
        let value = json!({"schemaVersion":1,"environment":"staging","id":id,"generation":"gen-1"});
        fs::write(data.join(MARK), value.to_string()).unwrap();
    };
    mark("stage-1");
    let values = |change: Option<(&'static str, Option<PathBuf>)>| {
        let mut all = std::collections::HashMap::from([
            ("RELAY_DATA_DIR", data.clone()),
            ("RELAY_TAURI_PROFILE", root.join("webview/gen-1")),
            ("RELAY_CLI_PATH", release.join("cli/relay.exe")),
            ("RELAY_USER_HOME", root.join("home")),
            ("RELAY_SKIP_HOOK_INSTALL", "1".into()),
        ]);
        match change {
            Some((key, Some(value))) => {
                all.insert(key, value);
            }
            Some((key, None)) => {
                all.remove(key);
            }
            None => {}
        }
        move |key: &str| all.get(key).cloned()
    };
    assert!(stage.check(&exe, values(None)).is_ok());
    for key in [
        "RELAY_DATA_DIR",
        "RELAY_TAURI_PROFILE",
        "RELAY_CLI_PATH",
        "RELAY_USER_HOME",
        "RELAY_SKIP_HOOK_INSTALL",
    ] {
        assert!(stage.check(&exe, values(Some((key, None)))).is_err(), "{key}");
    }
    for key in [
        "RELAY_DATA_DIR",
        "RELAY_TAURI_PROFILE",
        "RELAY_CLI_PATH",
        "RELAY_USER_HOME",
    ] {
        let outside = values(Some((key, Some(base.join("everyday/.relay")))));
        assert!(stage.check(&exe, outside).is_err(), "{key}");
        let climbing = values(Some((key, Some(root.join("data/../../everyday/.relay")))));
        assert!(stage.check(&exe, climbing).is_err(), "{key}");
    }
    mark("stage-2");
    assert!(stage.check(&exe, values(None)).is_err());
    fs::remove_file(data.join(MARK)).unwrap();
    assert!(stage.check(&exe, values(None)).is_err());
    let _ = fs::remove_dir_all(base);
}
