use super::Runtime;
use crate::{remote::Input, role, switch, Trial};
use serde_json::{json, Value};
use std::{
    fs,
    io::{Read, Write},
    os::windows::process::CommandExt,
    path::Path,
    process::{Command, Stdio},
    sync::atomic::Ordering,
    thread,
    time::Duration,
};
use tauri::{AppHandle, Manager};

type Result<T> = std::result::Result<T, &'static str>;
const INVALID: &str = "서버 설정이나 저장소가 변경됐습니다. 설정을 다시 확인하세요.";
const PROFILE: &str = "PostgreSQL 저장 위치는 자료 이관 절차로 변경하세요.";
const BUSY: &str = "저장이나 편집을 마친 뒤 다시 시도하세요.";
const FAILED: &str =
    "이관 결과를 확인하지 못했습니다. 원격 자료를 확인하기 전에는 다시 전송하지 마세요.";
const LOCKED: &str = "이전 이관 결과가 불확실합니다. 중복 전송을 막기 위해 실행을 차단했습니다.";

fn read_config(path: &Path) -> Result<Option<Vec<u8>>> {
    match fs::read(path) {
        Ok(bytes) => Ok(Some(bytes)),
        Err(e) if e.kind() == std::io::ErrorKind::NotFound => Ok(None),
        Err(_) => Err(INVALID),
    }
}

fn parse_config(bytes: Option<&[u8]>) -> Result<Value> {
    let Some(bytes) = bytes else {
        return Ok(json!({"schemaVersion":2,"mode":"local"}));
    };
    let config: Value = serde_json::from_slice(bytes).map_err(|_| INVALID)?;
    if !config.is_object() {
        return Err(INVALID);
    }
    Ok(config)
}

fn replace(path: &Path, expected: Option<&[u8]>, bytes: &[u8]) -> Result<()> {
    let tmp = path.with_extension("mode.tmp");
    let mut file = fs::File::create_new(&tmp).map_err(|_| INVALID)?;
    let saved = file.write_all(bytes).and_then(|_| file.sync_all());
    drop(file);
    let result = (|| {
        saved.map_err(|_| INVALID)?;
        if read_config(path)?.as_deref() != expected {
            return Err(INVALID);
        }
        if expected.is_none() {
            fs::hard_link(&tmp, path).map_err(|_| INVALID)
        } else {
            fs::rename(&tmp, path).map_err(|_| INVALID)
        }
    })();
    if result.is_err() || expected.is_none() {
        let _ = fs::remove_file(&tmp);
    }
    result
}

impl Runtime {
    // 로컬 시험 프로필은 storeId/epoch가 없는 SQLite만 허용한다.
    pub(crate) fn handoff_store(&self) -> Result<Value> {
        use std::os::windows::io::AsRawHandle;
        use windows::Win32::{
            Foundation::HANDLE,
            Storage::FileSystem::{GetFileInformationByHandle, BY_HANDLE_FILE_INFORMATION},
        };
        if self.validate_config().map_err(|_| INVALID)?.is_some() || self.attached_pid().is_none() {
            return Err(INVALID);
        }
        let path = self.data.join("relay.db");
        if !fs::symlink_metadata(&path).map_err(|_| INVALID)?.is_file() {
            return Err(INVALID);
        }
        let file = fs::File::open(path).map_err(|_| INVALID)?;
        let mut info = BY_HANDLE_FILE_INFORMATION::default();
        unsafe { GetFileInformationByHandle(HANDLE(file.as_raw_handle()), &mut info) }
            .map_err(|_| INVALID)?;
        if info.dwFileAttributes & 0x400 != 0
            || info.nNumberOfLinks != 1
            || (info.nFileIndexHigh == 0 && info.nFileIndexLow == 0)
        {
            return Err(INVALID);
        }
        let created = info.ftCreationTime;
        Ok(json!({
            "build": self.expected_build,
            "volume": info.dwVolumeSerialNumber,
            "file": [info.nFileIndexHigh, info.nFileIndexLow],
            "created": [created.dwHighDateTime, created.dwLowDateTime]
        }))
    }

    pub fn connection_settings(&self) -> Result<Value> {
        let bytes = read_config(&self.data.join("config.json"))?;
        let config = parse_config(bytes.as_deref())?;
        let remote = &config["remote"];
        Ok(json!({
            "profile":config.get("storage").is_some() || self.data.join("storage.json").try_exists().map_err(|_| INVALID)?,
            "url":remote["url"].as_str(),
            "deviceName":remote["deviceName"].as_str()
        }))
    }

    fn storage_check(&self, remote: bool) -> Result<()> {
        if !self.owned()
            || self.validate_config().map_err(|_| INVALID)?.is_some() != remote
            || self.status().map_err(|_| INVALID)?["remote"] != remote
        {
            return Err(INVALID);
        }
        if self.live {
            let cli = crate::cli::inspect(&self.cli, true).ok_or(INVALID)?;
            if !self.matches_connected_cli(&cli) {
                return Err(INVALID);
            }
            self.require_idle()
                .map_err(|e| crate::manage::change_error(e, INVALID))?;
        } else if crate::install::installed(self.data.parent().ok_or(INVALID)?, &self.version)
            .map_err(|_| INVALID)?
            .build
            != self.expected_build
        {
            return Err(INVALID);
        }
        Ok(())
    }

    pub fn change_mode(&self, app: &AppHandle, input: Option<Input>) -> Result<()> {
        let trial = app.state::<Trial>();
        let to_remote = input.is_some();
        let was_remote = self.validate_config().map_err(|_| INVALID)?.is_some();
        if !to_remote && !was_remote || !self.live && to_remote == was_remote {
            return Err(INVALID);
        }
        self.storage_check(was_remote)?;
        let path = self.data.join("config.json");
        let original = read_config(&path)?;
        let mut config = parse_config(original.as_deref())?;
        let profile = config.get("storage").is_some();
        if profile && !(was_remote && to_remote)
            || !profile
                && self
                    .data
                    .join("storage.json")
                    .try_exists()
                    .map_err(|_| INVALID)?
        {
            return Err(PROFILE);
        }
        let mut renew = false;
        if let Some(mut input) = input {
            let id = if self.live {
                input.prepare()?;
                let existing = if was_remote && input.matches(&config["remote"]) {
                    config["remote"]["deviceId"].as_str()
                } else {
                    None
                };
                renew = existing.is_some();
                if profile && !renew {
                    return Err(PROFILE);
                }
                input.verify_live(&self.cli, existing)?
            } else {
                input.verify(self.data.parent().ok_or(INVALID)?)?.0
            };
            config["mode"] = json!("remote");
            let mut settings = input.settings(&id);
            for key in ["shareChat", "shareFiles"] {
                if let Some(value) = config["remote"].get(key) {
                    settings[key] = value.clone();
                }
            }
            config["remote"] = settings;
        } else {
            config["mode"] = json!("local");
            config.as_object_mut().ok_or(INVALID)?.remove("remote");
        }
        config["webPort"] = json!(self.port);
        let next = serde_json::to_vec_pretty(&config).map_err(|_| INVALID)?;
        let pages: Vec<_> = app
            .webview_windows()
            .into_values()
            .filter(|w| role(w) == "main" || role(w).starts_with("app-"))
            .collect();
        let mut frozen = Vec::new();
        trial.switching.store(true, Ordering::Release);
        let result = (|| {
            for page in &pages {
                let freeze = r#"(() => {
                    const root = document.documentElement;
                    if (root.inert || window.__previewSaving !== false ||
                        Object.keys(localStorage).some(key => key.includes("pending")) ||
                        !dispatchEvent(new Event('relay:preview-freeze', {cancelable: true}))) return false;
                    root.inert = true;
                    return true;
                })()"#;
                if switch::eval(page, freeze)? != true {
                    return Err(BUSY);
                }
                frozen.push(page);
            }
            thread::sleep(Duration::from_millis(500));
            for page in &pages {
                if switch::eval(
                    page,
                    "document.documentElement.inert && window.__previewSaving===false && !Object.keys(localStorage).some(key=>key.includes('pending'))",
                )? != true
                {
                    return Err(BUSY);
                }
            }
            self.storage_check(was_remote)?;
            if !profile
                && self
                    .data
                    .join("storage.json")
                    .try_exists()
                    .map_err(|_| INVALID)?
            {
                return Err(PROFILE);
            }
            if was_remote && !renew {
                let state = self.status().map_err(|_| INVALID)?;
                if state["pending"] != 0 || state["failed"] != 0 {
                    return Err("전송 대기 또는 실패한 항목을 먼저 확인하세요.");
                }
            }
            let build = self
                .suspend()
                .map_err(|e| crate::manage::change_error(e, INVALID))?;
            let restore = "이전 서버를 복구하지 못했습니다. 설정 파일과 포트를 확인하세요.";
            if replace(&path, original.as_deref(), &next).is_err() {
                self.resume(&build).map_err(|_| restore)?;
                return Err(INVALID);
            }
            if self.resume(&build).is_err() {
                if let Some(original) = &original {
                    replace(&path, Some(&next), original).map_err(|_| restore)?;
                } else if fs::read(&path).ok().as_ref() == Some(&next) {
                    fs::remove_file(&path).map_err(|_| restore)?;
                } else {
                    return Err(restore);
                }
                self.resume(&build).map_err(|_| restore)?;
                return Err("서버 시작에 실패해 이전 설정으로 복원했습니다.");
            }
            Ok(())
        })();
        trial.switching.store(false, Ordering::Release);
        for page in frozen {
            if result.is_err() || page.reload().is_err() {
                let _ = page.eval("document.documentElement.inert=false");
            }
        }
        crate::tray::wake(app);
        result
    }

    pub fn migrate(&self, trial: &Trial, dry: bool) -> Result<Value> {
        self.storage_check(true)?;
        let path = self.data.join("config.json");
        let hash = crate::digest::sha256(&path).map_err(|_| INVALID)?;
        let marker = self.data.join("migration.pending");
        let previous = trial.migration.lock().unwrap().take();
        if !dry && marker.try_exists().map_err(|_| INVALID)? {
            return Err(LOCKED);
        }
        if !dry && previous.as_ref().map(|p| &p.0) != Some(&hash) {
            return Err("현재 설정에서 이관 미리 보기를 먼저 실행하세요.");
        }
        let counts = self
            .import_counts(true)
            .map_err(|_| "로컬 자료를 읽지 못했습니다. 시험 데이터 폴더를 확인하세요.")?;
        if crate::digest::sha256(&path).map_err(|_| INVALID)? != hash {
            return Err(INVALID);
        }
        if dry {
            *trial.migration.lock().unwrap() = Some((hash, counts.clone()));
            return Ok(counts);
        }
        if previous.map(|p| p.1) != Some(counts) {
            return Err("자료 건수가 바뀌었습니다. 미리 보기를 다시 실행하세요.");
        }
        self.storage_check(true)?;
        // 실행 중 종료되거나 응답이 유실되면 새 프로세스에서도 자동 재시도를 금지한다.
        if crate::digest::sha256(&path).map_err(|_| INVALID)? != hash {
            return Err(INVALID);
        }
        fs::File::create_new(&marker)
            .map_err(|_| LOCKED)?
            .sync_all()
            .map_err(|_| LOCKED)?;
        let sent = self.import_counts(false)?;
        fs::remove_file(marker).map_err(|_| FAILED)?;
        Ok(sent)
    }

    fn import_counts(&self, dry: bool) -> Result<Value> {
        let mut cmd = Command::new(&self.cli);
        cmd.args(["migrate", "--to-remote", "--json", "--data-dir"])
            .arg(&self.data);
        if dry {
            cmd.arg("--dry-run");
        }
        let mut child = cmd
            .env("RELAY_DATA_DIR", &self.data)
            .env("RELAY_SKIP_HOOK_INSTALL", "1")
            .env("RELAY_ALLOW_HTTP", "1")
            .creation_flags(windows::Win32::System::Threading::CREATE_NO_WINDOW.0)
            .stdin(Stdio::null())
            .stderr(Stdio::null())
            .stdout(Stdio::piped())
            .spawn()
            .map_err(|_| FAILED)?;
        let output = child.stdout.take().ok_or(FAILED)?;
        let reader = thread::spawn(move || {
            serde_json::from_reader::<_, Value>(output.take(16 * 1024 * 1024))
        });
        Self::wait_for_maintenance(&mut child, 600).map_err(|_| FAILED)?;
        let report = reader.join().map_err(|_| FAILED)?.map_err(|_| FAILED)?;
        if report["dryRun"] != dry || report["schemaVersion"] != 1 {
            return Err(FAILED);
        }
        let mut counts = json!({});
        for key in ["sessions", "updates", "notes", "calculations", "images"] {
            counts[key] = json!(report["counts"][key].as_u64().ok_or(FAILED)?);
        }
        Ok(counts)
    }
}
