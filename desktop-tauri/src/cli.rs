use semver::Version;
use serde::Deserialize;
use std::{
    os::windows::process::CommandExt,
    path::Path,
    process::{Command, Stdio},
    thread,
    time::{Duration, Instant},
};
use time::{format_description::well_known::Rfc3339, OffsetDateTime};
use windows::Win32::System::Threading::CREATE_NO_WINDOW;

#[derive(Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct Build {
    schema_version: u32,
    pub version: String,
    pub build: String,
    built_at: Option<String>,
    capabilities: Option<Capabilities>,
}

#[derive(Deserialize)]
#[serde(rename_all = "camelCase")]
struct Capabilities {
    health: u32,
    preview_bridge: u32,
    remote_test_stdin: u32,
}

impl Build {
    fn time(&self) -> Option<OffsetDateTime> {
        OffsetDateTime::parse(self.built_at.as_deref()?, &Rfc3339).ok()
    }
    pub fn compatible(&self, preview: &str) -> bool {
        matches!((Version::parse(&self.version),Version::parse(preview)),(Ok(cli),Ok(app)) if cli.major==app.major)
            && self.capabilities.as_ref().is_some_and(|caps| {
                caps.health == 1 && caps.preview_bridge == 1 && caps.remote_test_stdin == 1
            })
    }
    pub fn newer_than(&self, other: &Self) -> bool {
        let (Ok(candidate), Ok(current)) = (
            Version::parse(&self.version),
            Version::parse(&other.version),
        ) else {
            return false;
        };
        // 빌드 시각만 늦은 구버전과 시각을 확인할 수 없는 파일은 자동 교체하지 않는다.
        !candidate.cmp_precedence(&current).is_lt()
            && matches!((self.time(),other.time()),(Some(a),Some(b)) if a>b)
    }
}

// version 명령만 실행한다. 출력 원문과 실행 경로는 진단에 포함하지 않는다.
pub fn inspect(path: &Path, capabilities: bool) -> Option<Build> {
    let mut cmd = Command::new(path);
    cmd.args(["version", "--json"]);
    if capabilities {
        cmd.arg("--capabilities");
    }
    let mut child = cmd
        .env("RELAY_SKIP_HOOK_INSTALL", "1")
        .creation_flags(CREATE_NO_WINDOW.0)
        .stdin(Stdio::null())
        .stderr(Stdio::null())
        .stdout(Stdio::piped())
        .spawn()
        .ok()?;
    let deadline = Instant::now() + Duration::from_secs(15);
    while child.try_wait().ok()?.is_none() {
        if Instant::now() >= deadline {
            let _ = child.kill();
            let _ = child.wait();
            return None;
        }
        thread::sleep(Duration::from_millis(30));
    }
    let result = child.wait_with_output().ok()?;
    if !result.status.success() {
        return None;
    }
    let build: Build = serde_json::from_slice(&result.stdout).ok()?;
    (build.schema_version == 1
        && !build.build.trim().is_empty()
        && Version::parse(&build.version).is_ok())
    .then_some(build)
}

#[test]
fn compare_version_time_and_capabilities() {
    let build = |version: &str, day| Build {
        schema_version: 1,
        version: version.into(),
        build: "fixture".into(),
        built_at: Some(format!("2026-12-0{day}T00:00:00Z")),
        capabilities: None,
    };
    let prior = build("1.2.0", 2);
    assert!(!build("1.1.0", 3).newer_than(&prior));
    assert!(!build("1.2.1", 1).newer_than(&prior));
    assert!(!build("1.2.0", 2).newer_than(&prior));
    assert!(build("1.2.0", 3).newer_than(&prior));
    let mut next = build("1.3.0", 3);
    assert!(next.newer_than(&prior));
    assert!(!next.compatible("1.3.0"));
    next.capabilities = Some(Capabilities {
        health: 1,
        preview_bridge: 1,
        remote_test_stdin: 1,
    });
    assert!(next.compatible("1.2.0"));
    assert!(!next.compatible("2.0.0"));
    next.built_at = None;
    assert!(!next.newer_than(&prior));
}
