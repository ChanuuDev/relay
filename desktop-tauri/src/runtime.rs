mod storage;
use crate::process::{listener, Process, TrialChild};
use serde::Deserialize;
use std::{
    env, fs,
    path::{Path, PathBuf},
    sync::{Arc, RwLock},
    thread,
    time::{Duration, Instant},
};

#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub enum Failure {
    Foreign,
    Legacy,
    Mismatch,
    Config,
    Busy,
    ActiveWork,
    InstallRequired,
    Incompatible,
    UpdatePending,
    ManualRecovery,
    Integrity,
    Unavailable,
}

#[derive(Deserialize)]
#[serde(rename_all = "camelCase")]
struct Health {
    #[serde(skip)]
    idle: bool,
    // 봇이 돌고 있어도 다시 뜬 서버가 이어 읽을 수 있다. 끊기는 일이 있거나 알리지 않는 서버면 false다.
    #[serde(skip)]
    resumable: bool,
    schema_version: u32,
    status: String,
    app_version: String,
    build: String,
    data_directory: PathBuf,
    mode: Option<String>,
    remote: Option<serde_json::Value>,
    storage: Option<serde_json::Value>,
}

struct Server {
    pid: u32,
    process: Process,
    version: String,
    build: String,
    owned: Option<TrialChild>,
}

pub struct Runtime {
    pub dock_load: std::sync::Mutex<crate::dock::Load>,
    pub main_load: std::sync::Mutex<crate::origin::MainLoad>,
    // 자동 복구가 실패했을 때만 수동 재연결에 이전 서버의 기동 권한을 넘긴다.
    reconnect: std::sync::Mutex<Option<bool>>,
    cli: PathBuf,
    data: PathBuf,
    pub port: u16,
    pub live: bool,
    version: String,
    expected_build: String,
    server: RwLock<Option<Server>>,
}

fn same_path(a: &Path, b: &Path) -> bool {
    matches!((a.canonicalize(),b.canonicalize()),(Ok(x),Ok(y)) if x==y)
}

impl Runtime {
    pub fn trial_root(profile: &Path, port: u16) -> Result<&Path, Failure> {
        let root = profile.parent().ok_or(Failure::Config)?;
        let data = root.join("data");
        // 압축 배포판은 같은 시험 설치의 WebView2 저장소만 다시 연다.
        let reusable = env::var_os("RELAY_TRIAL_PORTABLE").as_deref()
            == Some(std::ffi::OsStr::new("1"))
            && profile == root.join("preview-webview")
            && fs::symlink_metadata(profile).is_ok_and(|meta| {
                use std::os::windows::fs::MetadataExt;
                meta.is_dir() && meta.file_attributes() & 0x400 == 0
            });
        if port < 1024
            || (fs::symlink_metadata(profile).is_ok() && !reusable)
            || !root.is_absolute()
            || !root
                .parent()
                .is_some_and(|p| same_path(p, &env::temp_dir()))
            || !root
                .file_name()
                .is_some_and(|s| s.to_string_lossy().starts_with("relay-trial-"))
            || [root, data.as_path()].iter().any(|path| {
                use std::os::windows::fs::MetadataExt;
                fs::symlink_metadata(path).map_or(true, |meta| meta.file_attributes() & 0x400 != 0)
            })
            || !data.is_dir()
            || !env::var_os("RELAY_DATA_DIR")
                .is_some_and(|path| same_path(&PathBuf::from(path), &data))
        {
            return Err(Failure::Config);
        }
        Ok(root)
    }

    pub fn read_live_port(data: &Path) -> u16 {
        fs::read(data.join("config.json"))
            .ok()
            .and_then(|bytes| serde_json::from_slice::<serde_json::Value>(&bytes).ok())
            .and_then(|value| value.get("webPort").and_then(|v| v.as_u64()))
            .filter(|&p| (1024..=65535).contains(&p))
            .map_or(7474, |p| p as u16)
    }

    pub fn prepare_live(
        data: PathBuf,
        cli: PathBuf,
        port: u16,
        preview: String,
    ) -> Result<Self, Failure> {
        if port < 1024 || !data.is_dir() {
            return Err(Failure::Config);
        }
        if !cli.is_file() {
            return Err(Failure::InstallRequired);
        }
        let installed = crate::cli::inspect(&cli, true).ok_or(Failure::Incompatible)?;
        if !installed.compatible(&preview) {
            return Err(Failure::Incompatible);
        }
        Ok(Self {
            dock_load: Default::default(),
            main_load: Default::default(),
            reconnect: Default::default(),
            cli,
            data,
            port,
            live: true,
            version: installed.version,
            expected_build: installed.build,
            server: RwLock::new(None),
        })
    }

    pub fn prepare(profile: &Path, port: u16, preview: String) -> Result<Self, Failure> {
        let root = Self::trial_root(profile, port)?;
        let data = root.join("data");
        let cli = root.join("relay.exe");
        let installed = crate::install::installed(root, &preview)?;
        Ok(Self {
            dock_load: Default::default(),
            main_load: Default::default(),
            reconnect: Default::default(),
            cli,
            data,
            port,
            live: false,
            version: installed.version,
            expected_build: installed.build,
            server: RwLock::new(None),
        })
    }

    pub fn start(self) -> Result<Arc<Self>, Failure> {
        let runtime = Arc::new(self);
        let server = runtime.connect((&runtime.version, &runtime.expected_build), true)?;
        runtime.set(server);
        runtime.watch();
        Ok(runtime)
    }

    pub fn attach_trial(self) -> Result<Arc<Self>, Failure> {
        if self.validate_config()?.is_some() {
            return Err(Failure::Config);
        }
        let server = self.connect((&self.version, &self.expected_build), false)?;
        self.set(server);
        Ok(Arc::new(self))
    }

    pub fn attached_pid(&self) -> Option<u32> {
        self.server
            .read()
            .unwrap()
            .as_ref()
            .filter(|s| s.owned.is_none() && s.process.alive())
            .map(|s| s.pid)
    }

    pub fn check_install(self) -> Result<(), Failure> {
        if self.validate_config()?.is_some() {
            return Err(Failure::Config);
        }
        self.resume(&self.expected_build)?;
        self.suspend()?;
        Ok(())
    }

    pub fn watch(self: &Arc<Self>) {
        let weak = Arc::downgrade(self);
        thread::spawn(move || loop {
            thread::sleep(Duration::from_millis(250));
            let Some(runtime) = weak.upgrade() else { break };
            let (owned, build) = {
                let mut slot = runtime.server.write().unwrap();
                let Some(server) = slot.as_ref() else {
                    continue;
                };
                if server.process.alive() {
                    continue;
                }
                let server = slot.take().unwrap();
                (server.owned.is_some(), server.build)
            };
            // 단일 감시자만 재시도한다. 이 시점부터 검증이 끝날 때까지 모든 브리지 호출은 차단된다.
            drop(runtime);
            thread::sleep(Duration::from_secs(3));
            let Some(runtime) = weak.upgrade() else { break };
            match runtime.reconnect_server(&build, owned) {
                Ok(next) => runtime.set(next),
                Err(reason) => {
                    eprintln!("preview suspended: {reason:?}");
                    *runtime.reconnect.lock().unwrap() = Some(owned);
                }
            }
        });
    }

    pub fn reconnect_if_suspended(&self) -> Result<(), Failure> {
        let mut retry = self.reconnect.lock().unwrap();
        let Some(owned) = *retry else {
            return Err(Failure::Busy);
        };
        if self.server.read().unwrap().is_some() {
            return Err(Failure::Busy);
        }
        let server = self.reconnect_server(&self.expected_build, owned)?;
        self.set(server);
        *retry = None;
        Ok(())
    }

    pub fn candidate(&self, port: u16, build: &str) -> Result<Arc<Self>, Failure> {
        let next = Arc::new(Self {
            dock_load: Default::default(),
            main_load: Default::default(),
            reconnect: Default::default(),
            cli: self.cli.clone(),
            data: self.data.clone(),
            port,
            live: self.live,
            version: self.version.clone(),
            expected_build: self.expected_build.clone(),
            server: RwLock::new(None),
        });
        next.resume(build)?;
        Ok(next)
    }

    pub fn resume(&self, build: &str) -> Result<(), Failure> {
        if listener(self.port).map_err(|_| Failure::Busy)?.is_some() {
            return Err(Failure::Busy);
        }
        let server = self.reconnect_server(build, true)?;
        if server.owned.is_none() {
            return Err(Failure::Foreign);
        }
        self.set(server);
        Ok(())
    }

    // 연결이 검증된 격리 자식의 Job만 닫는다. PID로 별도 프로세스를 종료하지 않는다.
    pub fn suspend(&self) -> Result<String, Failure> {
        let mut slot = self.server.write().unwrap();
        let server = slot.as_ref().ok_or(Failure::Unavailable)?;
        if server.owned.is_none()
            || !server.process.alive()
            || listener(self.port).ok().flatten() != Some(server.pid)
        {
            return Err(Failure::Foreign);
        }
        self.check_idle(server)?;
        let mut server = slot.take().unwrap();
        drop(server.owned.take());
        for _ in 0..100 {
            if !server.process.alive() {
                break;
            }
            thread::sleep(Duration::from_millis(20));
        }
        Ok(server.build)
    }

    fn set(&self, server: Server) {
        let owner = if server.owned.is_some() {
            "owned"
        } else {
            "external"
        };
        *self.server.write().unwrap() = Some(server);
        eprintln!("preview ready: {owner}");
    }

    pub fn owned(&self) -> bool {
        self.server
            .read()
            .unwrap()
            .as_ref()
            .is_some_and(|server| server.owned.is_some() && server.process.alive())
    }

    pub fn active(&self) -> bool {
        self.server.read().unwrap().as_ref().is_some_and(|server| {
            server.process.alive() && listener(self.port).ok().flatten() == Some(server.pid)
        })
    }

    // 운영 중 교체된 CLI의 기능을 확인하고 새 버전과 빌드가 모두 일치해야 연결한다.
    fn reconnect_server(&self, previous: &str, may_start: bool) -> Result<Server, Failure> {
        if !self.live {
            return self.connect((&self.version, previous), may_start);
        }
        let cli = crate::cli::inspect(&self.cli, true).ok_or(Failure::Incompatible)?;
        if !cli.compatible(&self.version) {
            return Err(Failure::Incompatible);
        }
        self.connect((&cli.version, &cli.build), may_start)
    }

    fn connect(&self, expected: (&str, &str), may_start: bool) -> Result<Server, Failure> {
        // 시험 폴더에 운영용 원격 설정이나 이전 표식이 나타나면 새 서버를 띄우지 않는다.
        let remote = self.validate_config()?;
        if let Some(pid) = listener(self.port).map_err(|_| Failure::Foreign)? {
            return self.identify(pid, expected, remote.as_deref());
        }
        if !may_start {
            return Err(Failure::Unavailable);
        }
        let mut owned = TrialChild::launch(&self.cli, &self.data, self.port)
            .map_err(|_| Failure::Unavailable)?;
        let deadline = Instant::now() + Duration::from_secs(15);
        while Instant::now() < deadline {
            if owned
                .child
                .try_wait()
                .map_err(|_| Failure::Unavailable)?
                .is_some()
            {
                return Err(Failure::Unavailable);
            }
            if let Some(pid) = listener(self.port).map_err(|_| Failure::Foreign)? {
                if pid != owned.child.id() {
                    return Err(Failure::Mismatch);
                }
                let mut server = self.identify(pid, expected, remote.as_deref())?;
                server.owned = Some(owned);
                return Ok(server);
            }
            thread::sleep(Duration::from_millis(100));
        }
        Err(Failure::Unavailable)
    }

    pub fn validate_config(&self) -> Result<Option<String>, Failure> {
        if self.live {
            let file = self.data.join("config.json");
            let bytes = match fs::read(file) {
                Ok(bytes) => bytes,
                Err(e) if e.kind() == std::io::ErrorKind::NotFound => return Ok(None),
                Err(_) => return Err(Failure::Config),
            };
            let raw: serde_json::Map<String, serde_json::Value> =
                serde_json::from_slice(&bytes).map_err(|_| Failure::Config)?;
            if raw.get("mode").is_some_and(|m| m == "remote") {
                let url = raw
                    .get("remote")
                    .and_then(|r| r.get("url"))
                    .and_then(|u| u.as_str())
                    .map(str::trim)
                    .filter(|u| u.starts_with("http://") || u.starts_with("https://"))
                    .ok_or(Failure::Config)?;
                return Ok(Some(url.trim_end_matches('/').to_owned()));
            }
            return Ok(None);
        }
        if self
            .data
            .join("storage.json")
            .try_exists()
            .map_err(|_| Failure::Config)?
        {
            return Err(Failure::Config);
        }
        let file = self.data.join("config.json");
        let bytes = match fs::read(file) {
            Ok(bytes) => bytes,
            Err(e) if e.kind() == std::io::ErrorKind::NotFound => return Ok(None),
            Err(_) => return Err(Failure::Config),
        };
        let raw: serde_json::Map<String, serde_json::Value> =
            serde_json::from_slice(&bytes).map_err(|_| Failure::Config)?;
        let remote = raw.get("mode").is_some_and(|m| m == "remote");
        if remote
            && (!raw.get("remote").is_some_and(crate::remote::valid_saved)
                || raw.get("webPort").and_then(|v| v.as_u64()) != Some(self.port as u64))
        {
            return Err(Failure::Config);
        }
        for (key, value) in raw {
            let accepted = match key.as_str() {
                "schemaVersion" => matches!(value.as_u64(), Some(1 | 2)),
                "mode" => value == "local" || remote,
                "remote" => remote,
                "webHost" => value == "127.0.0.1",
                "webPort" => matches!(value.as_u64(), Some(1..=65535)),
                "retentionDays" => matches!(value.as_u64(), Some(0..=3650)),
                _ => false,
            };
            if !accepted {
                return Err(Failure::Config);
            }
        }
        Ok(if remote {
            crate::remote::endpoint()
        } else {
            None
        })
    }

    fn identify(
        &self,
        pid: u32,
        expected: (&str, &str),
        remote: Option<&str>,
    ) -> Result<Server, Failure> {
        self.probe(pid, expected, remote).map(|(server, _)| server)
    }

    fn probe(
        &self,
        pid: u32,
        expected: (&str, &str),
        remote: Option<&str>,
    ) -> Result<(Server, Health), Failure> {
        let agent: ureq::Agent = ureq::Agent::config_builder()
            .proxy(None)
            .max_redirects(0)
            .timeout_global(Some(Duration::from_secs(2)))
            .build()
            .into();
        let mut response = agent
            .get(format!("http://127.0.0.1:{}/api/v1/health", self.port))
            .call()
            .map_err(|_| Failure::Foreign)?;
        if response.status() != 200 {
            return Err(Failure::Foreign);
        }
        let header = response
            .headers()
            .get("Relay-Pid")
            .and_then(|h| h.to_str().ok())
            .and_then(|s| s.parse::<u32>().ok());
        // 환경을 알리지 않는 서버는 이 값을 모르던 운영 서버다. 시험 앱은 자기 시험 서버에만, 다른 앱은 시험 서버에 붙지 않는다.
        let environment = response
            .headers()
            .get("Relay-Environment")
            .and_then(|h| h.to_str().ok())
            .unwrap_or("production")
            .to_owned();
        let idle = response
            .headers()
            .get("Relay-Activity")
            .is_some_and(|v| v == "idle");
        let resumable = response
            .headers()
            .get("Relay-Restart")
            .is_some_and(|v| v == "safe");
        let bytes = response
            .body_mut()
            .with_config()
            .limit(65536)
            .read_to_vec()
            .map_err(|_| Failure::Foreign)?;
        let mut health: Health = serde_json::from_slice(&bytes).map_err(|_| Failure::Foreign)?;
        health.idle = idle;
        health.resumable = resumable;
        if health.schema_version != 1 || health.status != "ok" {
            return Err(Failure::Foreign);
        }
        if header.is_none() {
            return Err(Failure::Legacy);
        }
        let remote_matches = if self.live {
            let reported = health
                .remote
                .as_ref()
                .and_then(|r| r["url"].as_str())
                .map(|u| u.trim_end_matches('/'));
            remote.is_none() || reported == remote
        } else {
            health.mode.as_deref().unwrap_or("local")
                == if remote.is_some() { "remote" } else { "local" }
                && health.remote.as_ref().and_then(|r| r["url"].as_str()) == remote
        };
        let mixed = (environment.starts_with("staging") || crate::stage::staging().is_some())
            && environment != crate::stage::label();
        if header != Some(pid)
            || mixed
            || !remote_matches
            || pid == 0
            || health.app_version != expected.0
            || health.build.trim().is_empty()
            || health.build != expected.1
            || !same_path(&health.data_directory, &self.data)
            || listener(self.port).ok().flatten() != Some(pid)
        {
            return Err(Failure::Mismatch);
        }
        let process = Process::verify(pid, &self.cli).ok_or(Failure::Mismatch)?;
        Ok((
            Server {
                pid,
                process,
                version: health.app_version.clone(),
                build: health.build.clone(),
                owned: None,
            },
            health,
        ))
    }

    fn check_idle(&self, server: &Server) -> Result<(), Failure> {
        let remote = self.validate_config()?;
        let (_, health) = self.probe(
            server.pid,
            (&server.version, &server.build),
            remote.as_deref(),
        )?;
        if !health.idle {
            return Err(Failure::ActiveWork);
        }
        Ok(())
    }

    pub fn require_idle(&self) -> Result<(), Failure> {
        let slot = self.server.read().unwrap();
        self.check_idle(slot.as_ref().ok_or(Failure::Unavailable)?)
    }

    pub fn status(&self) -> Result<serde_json::Value, Failure> {
        let remote = self.validate_config()?;
        let slot = self.server.read().unwrap();
        let current = slot.as_ref().ok_or(Failure::Unavailable)?;
        if !current.process.alive() {
            return Err(Failure::Unavailable);
        }
        let (_, health) = self.probe(
            current.pid,
            (&current.version, &current.build),
            remote.as_deref(),
        )?;
        let details = health.remote.unwrap_or_default();
        Ok(serde_json::json!({
            "port":self.port,"version":current.version,"owned":current.owned.is_some(),"idle":health.idle,"resumable":health.resumable,
            "remote":remote.is_some(),"reachable":details["reachable"].as_bool(),
            "chatStorage":health.storage.as_ref().and_then(|s| s["chat"].as_str()),
            "pending":details["outbox"]["pending"].as_u64(),"failed":details["outbox"]["failed"].as_u64()
        }))
    }

    pub fn on_quit(&self, keep: bool) -> Result<(), Failure> {
        use std::{
            os::windows::process::CommandExt,
            process::{Command, Stdio},
        };
        let slot = self.server.read().unwrap();
        let Some(server) = slot.as_ref() else {
            return Ok(());
        };
        let Some(child) = &server.owned else {
            return Ok(());
        };
        if !server.process.alive() {
            return Ok(());
        }
        if keep {
            return child.keep_alive().map_err(|_| Failure::Unavailable);
        }
        self.check_idle(server)?;
        // CLI가 교체됐거나 응답하지 않으면 기존 Job 정리만 수행한다.
        let cli_matches = if self.live {
            crate::cli::inspect(&self.cli, true).is_some_and(|cli| cli.build == server.build)
        } else {
            self.data.parent().is_some_and(|root| {
                crate::install::installed(root, &self.version)
                    .is_ok_and(|cli| cli.build == server.build)
            })
        };
        if listener(self.port).ok().flatten() == Some(server.pid) && cli_matches {
            if let Ok(mut command) = Command::new(&self.cli)
                .args([
                    "web",
                    "--close",
                    "--port",
                    &self.port.to_string(),
                    "--data-dir",
                ])
                .arg(&self.data)
                .env("RELAY_CLOSE_EXPECTED_PID", server.pid.to_string())
                .env("RELAY_SKIP_HOOK_INSTALL", "1")
                .env("RELAY_DATA_DIR", &self.data)
                .creation_flags(windows::Win32::System::Threading::CREATE_NO_WINDOW.0)
                .stdin(Stdio::null())
                .stdout(Stdio::null())
                .stderr(Stdio::null())
                .spawn()
            {
                if Self::wait_for_maintenance(&mut command, 6).is_err() && server.process.alive() {
                    self.check_idle(server)?;
                }
            }
        }
        Ok(())
    }

    pub fn restart(&self) -> Result<(), Failure> {
        self.validate_config()?;
        if self.server.read().unwrap().is_none() {
            return self.reconnect_if_suspended();
        }
        if self.owned() {
            let build = self.suspend()?;
            return self.resume(&build);
        }
        // 외부 서버는 기존 프로세스를 내리지 않고 경로·포트·빌드를 다시 확인한다.
        let mut slot = self.server.write().unwrap();
        if slot.as_ref().is_some_and(|s| s.owned.is_some()) {
            return Err(Failure::Busy);
        }
        *slot = Some(self.reconnect_server(&self.expected_build, false)?);
        Ok(())
    }

    fn matches_connected_cli(&self, cli: &crate::cli::Build) -> bool {
        self.server.read().unwrap().as_ref().is_some_and(|server| {
            server.process.alive() && server.version == cli.version && server.build == cli.build
        })
    }

    pub fn install_integration(&self, hooks: bool) -> Result<serde_json::Value, Failure> {
        use std::{
            io::Read,
            os::windows::{fs::MetadataExt, process::CommandExt},
            process::{Command, Stdio},
        };
        // 시험 홈 아래의 기존 사본은 보존하되 연결 지점을 따라 실제 홈에 쓰지 않는다.
        fn check_tree(path: &Path, depth: u8) -> std::io::Result<()> {
            let meta = fs::symlink_metadata(path)?;
            if depth == 0 || meta.file_attributes() & 0x400 != 0 {
                return Err(std::io::ErrorKind::InvalidData.into());
            }
            if meta.is_dir() {
                for entry in fs::read_dir(path)? {
                    check_tree(&entry?.path(), depth - 1)?;
                }
            }
            Ok(())
        }
        let mut command = Command::new(&self.cli);
        if self.live {
            if crate::cli::inspect(&self.cli, true)
                .map_or(true, |b| !self.matches_connected_cli(&b))
            {
                return Err(Failure::Mismatch);
            }
            if hooks {
                command.arg("install-hooks");
                if let Some(dir) = self.cli.parent() {
                    command.arg("--bin-dir").arg(dir);
                }
            } else {
                command.arg("install-skills");
            }
        } else {
            let root = self.data.parent().ok_or(Failure::Config)?;
            if crate::install::installed(root, &self.version)?.build != self.expected_build {
                return Err(Failure::Mismatch);
            }
            let home = root.join("integrations");
            if !home.try_exists().map_err(|_| Failure::Config)? {
                fs::create_dir(&home).map_err(|_| Failure::Config)?;
            }
            check_tree(&home, 12).map_err(|_| Failure::Config)?;
            if hooks {
                for item in fs::read_dir(root).map_err(|_| Failure::Config)? {
                    let item = item.map_err(|_| Failure::Config)?;
                    if item
                        .file_name()
                        .to_string_lossy()
                        .to_ascii_lowercase()
                        .starts_with("relay-hook-")
                    {
                        check_tree(&item.path(), 1).map_err(|_| Failure::Config)?;
                    }
                }
                command.arg("install-hooks").arg("--bin-dir").arg(root);
            } else {
                command.arg("install-skills");
            }
            command
                .current_dir(&home)
                .env("RELAY_USER_HOME", &home)
                .env("CODEX_HOME", home.join(".codex"))
                .env("GROK_HOME", home.join(".grok"));
        }
        let mut child = command
            .arg("--json")
            .env("RELAY_DATA_DIR", &self.data)
            .env("RELAY_SKIP_HOOK_INSTALL", "1")
            .creation_flags(windows::Win32::System::Threading::CREATE_NO_WINDOW.0)
            .stdin(Stdio::null())
            .stderr(Stdio::null())
            .stdout(Stdio::piped())
            .spawn()
            .map_err(|_| Failure::Unavailable)?;
        let output = child.stdout.take().ok_or(Failure::Unavailable)?;
        let reader = thread::spawn(move || {
            serde_json::from_reader::<_, serde_json::Value>(output.take(1024 * 1024))
        });
        Self::wait_for_maintenance(&mut child, 30)?;
        let report = reader
            .join()
            .map_err(|_| Failure::Unavailable)?
            .map_err(|_| Failure::Unavailable)?;
        let keys: &[&str] = if hooks {
            &["hosts", "instructions", "wrappers", "skills"]
        } else {
            &["targets"]
        };
        let mut changed = 0;
        let mut unchanged = 0;
        let mut conflicts = Vec::new();
        for key in keys {
            for entry in report[*key].as_array().ok_or(Failure::Unavailable)? {
                match entry["status"].as_str() {
                    Some("added" | "updated") => changed += 1,
                    Some("unchanged") => unchanged += 1,
                    Some("skipped") => {
                        let host = entry["host"].as_str().unwrap_or("Relay");
                        let target = entry["skill"].as_str().unwrap_or("훅");
                        conflicts.push(format!("{host} {target}"));
                    }
                    _ => return Err(Failure::Unavailable),
                }
            }
        }
        Ok(
            serde_json::json!({"changed":changed,"unchanged":unchanged,"skipped":conflicts.len(),"conflicts":conflicts}),
        )
    }

    pub fn flush(&self) -> Result<(), Failure> {
        use std::{
            os::windows::process::CommandExt,
            process::{Command, Stdio},
        };
        let remote = self.validate_config()?;
        if remote.is_none() || !self.active() {
            return Err(Failure::Config);
        }
        let build = if self.live {
            crate::cli::inspect(&self.cli, true).ok_or(Failure::Incompatible)?
        } else {
            crate::install::installed(self.data.parent().ok_or(Failure::Config)?, &self.version)?
        };
        if !self.matches_connected_cli(&build) {
            return Err(Failure::Mismatch);
        }
        let mut command = Command::new(&self.cli);
        command
            .args(["outbox", "flush", "--json", "--data-dir"])
            .arg(&self.data)
            .env("RELAY_DATA_DIR", &self.data)
            .env("RELAY_SKIP_HOOK_INSTALL", "1")
            .creation_flags(windows::Win32::System::Threading::CREATE_NO_WINDOW.0)
            .stdin(Stdio::null())
            .stdout(Stdio::null())
            .stderr(Stdio::null());
        if !self.live || remote.as_deref().is_some_and(|u| u.starts_with("http://")) {
            command.env("RELAY_ALLOW_HTTP", "1");
        }
        let mut child = command.spawn().map_err(|_| Failure::Unavailable)?;
        Self::wait_for_maintenance(&mut child, 30)
    }

    fn wait_for_maintenance(child: &mut std::process::Child, seconds: u64) -> Result<(), Failure> {
        let deadline = Instant::now() + Duration::from_secs(seconds);
        loop {
            if let Ok(Some(status)) = child.try_wait() {
                return if status.success() {
                    Ok(())
                } else {
                    Err(Failure::Unavailable)
                };
            }
            if Instant::now() >= deadline {
                let _ = child.kill();
                let _ = child.wait();
                return Err(Failure::Unavailable);
            }
            thread::sleep(Duration::from_millis(80));
        }
    }
}
