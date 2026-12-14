use crate::{
    cli::{self, Build},
    digest::sha256,
    process::listener,
    runtime::{Failure, Runtime},
};
use serde::{Deserialize, Serialize};
use std::{
    fs::{self, File},
    io::{self, Write},
    os::windows::fs::{MetadataExt, OpenOptionsExt},
    path::Path,
};

type Result<T> = std::result::Result<T, Failure>;
const JOURNAL: &str = "relay-preview-cli.json";
const STAGE: &str = "relay-preview-stage.exe";
const PREVIOUS: &str = "relay-preview-previous.exe";

#[derive(Clone, Copy, Debug, Deserialize, Serialize, PartialEq)]
#[serde(rename_all = "kebab-case")]
enum Phase {
    Staging,
    Switching,
    Verifying,
    Registering,
    Rollback,
    RolledBack,
    Completed,
    Aborted,
}

#[derive(Serialize, Deserialize)]
#[serde(deny_unknown_fields)]
struct Journal {
    phase: Phase,
    previous: Option<String>,
    candidate: String,
    port: u16,
}

// 시험 설치에서 파일 이름은 고정한다. 저널이 지정한 경로를 열거나 실행하지 않는다.
fn regular(path: &Path) -> Result<bool> {
    match fs::symlink_metadata(path) {
        Err(e) if e.kind() == io::ErrorKind::NotFound => Ok(false),
        Ok(m) if m.is_file() && m.file_attributes() & 0x400 == 0 => Ok(true),
        _ => Err(Failure::Integrity),
    }
}
fn hash(path: &Path) -> Result<Option<String>> {
    if !regular(path)? {
        return Ok(None);
    }
    sha256(path).map(Some).map_err(|_| Failure::Integrity)
}

fn read<T: serde::de::DeserializeOwned>(path: &Path) -> Result<Option<T>> {
    if !regular(path)? {
        return Ok(None);
    }
    let bytes = fs::read(path).map_err(|_| Failure::Busy)?;
    serde_json::from_slice(&bytes)
        .map(Some)
        .map_err(|_| Failure::ManualRecovery)
}

pub fn guard(root: &Path, maintenance: bool) -> Result<Vec<File>> {
    let mut locks = Vec::new();
    for name in [
        "data/preview.lock",
        // Electron도 앱 시작부터 종료까지 같은 파일을 열어 둔다.
        "data/relay-desktop.lock",
        "relay-update.lock",
        "relay-desktop-update.lock",
        "relay-handoff.lock",
    ] {
        let path = root.join(name);
        regular(&path)?;
        locks.push(
            File::options()
                .read(true)
                .write(true)
                .create(true)
                .truncate(false)
                .share_mode(0)
                .open(path)
                .map_err(|_| Failure::Busy)?,
        );
    }
    for name in [
        "relay-update.json",
        "relay-desktop-update.json",
        "relay-handoff.json",
    ] {
        let Some(status) = read::<serde_json::Value>(&root.join(name))? else {
            continue;
        };
        match (name, status["phase"].as_str()) {
            (_, Some("completed"))
            | ("relay-update.json" | "relay-handoff.json", Some("rolled-back")) => {}
            ("relay-update.json", Some("switching" | "verifying" | "rollback" | "failed")) => {
                return Err(if regular(&root.join("relay.previous.exe"))? {
                    Failure::UpdatePending
                } else {
                    Failure::ManualRecovery
                });
            }
            (_, Some("failed") | None) => return Err(Failure::ManualRecovery),
            _ => return Err(Failure::UpdatePending),
        }
    }
    if !maintenance && pending(root)?.is_some() {
        return Err(Failure::UpdatePending);
    }
    Ok(locks)
}

pub fn guard_live(data: &Path) -> Result<Vec<File>> {
    let mut locks = Vec::new();
    for name in ["relay-desktop.lock", "tauri.lock"] {
        let path = data.join(name);
        regular(&path)?;
        locks.push(
            File::options()
                .read(true)
                .write(true)
                .create(true)
                .truncate(false)
                .share_mode(0)
                .open(path)
                .map_err(|_| Failure::Busy)?,
        );
    }
    Ok(locks)
}

fn pending(root: &Path) -> Result<Option<Journal>> {
    Ok(read::<Journal>(&root.join(JOURNAL))?.filter(|j| {
        !matches!(
            j.phase,
            Phase::Completed | Phase::RolledBack | Phase::Aborted
        )
    }))
}

pub fn installed(root: &Path, preview: &str) -> Result<Build> {
    let target = root.join("relay.exe");
    if !regular(&target)? {
        return Err(Failure::InstallRequired);
    }
    if std::env::var_os("RELAY_TRIAL_PORTABLE").is_some() {
        let expected = option_env!("PREVIEW_BUNDLE_HASH").ok_or(Failure::InstallRequired)?;
        if hash(&target)?.as_deref() != Some(expected) {
            return Err(Failure::Integrity);
        }
    }
    let build = cli::inspect(&target, true).ok_or(Failure::Incompatible)?;
    if !build.compatible(preview) {
        return Err(Failure::Incompatible);
    }
    Ok(build)
}

fn remove_private(path: &Path) -> Result<()> {
    if regular(path)? {
        fs::remove_file(path).map_err(|_| Failure::Busy)?;
    }
    Ok(())
}

fn copy_checked(source: &Path, to: &Path, digest: &str) -> Result<()> {
    remove_private(to)?;
    let mut input = File::open(source).map_err(|_| Failure::Integrity)?;
    let mut output = File::create_new(to).map_err(|_| Failure::Busy)?;
    io::copy(&mut input, &mut output)
        .and_then(|_| output.sync_all())
        .map_err(|_| Failure::Integrity)?;
    drop(output);
    if hash(to)?.as_deref() != Some(digest) {
        return Err(Failure::Integrity);
    }
    Ok(())
}

impl Journal {
    fn save(&mut self, root: &Path, phase: Phase) -> Result<()> {
        self.phase = phase;
        let stage = root.join("relay-preview-cli.tmp");
        remove_private(&stage)?;
        let mut file = File::create_new(&stage).map_err(|_| Failure::Busy)?;
        file.write_all(&serde_json::to_vec(self).unwrap())
            .and_then(|_| file.sync_all())
            .map_err(|_| Failure::Integrity)?;
        drop(file);
        fs::rename(stage, root.join(JOURNAL)).map_err(|_| Failure::Busy)?;
        // 숨김 시험 실행기가 저널 기록 직후 실제 프로세스를 종료할 수 있도록 대기한다.
        #[cfg(debug_assertions)]
        if std::env::var("RELAY_TRIAL_CHECKPOINT").ok().as_deref()
            == serde_json::json!(phase).as_str()
        {
            eprintln!("preview checkpoint");
            std::thread::sleep(std::time::Duration::from_secs(20));
            std::process::exit(4);
        }
        Ok(())
    }

    fn rollback(&mut self, root: &Path) -> Result<&'static str> {
        self.save(root, Phase::Rollback)?;
        let target = root.join("relay.exe");
        let previous = root.join(PREVIOUS);
        let stage = root.join(STAGE);
        let expected = self.previous.as_deref().ok_or(Failure::ManualRecovery)?;
        if hash(&previous)?.as_deref() != Some(expected) {
            return Err(Failure::ManualRecovery);
        }
        let current = hash(&target)?;
        if current != self.previous {
            if current.is_some() && current.as_deref() != Some(self.candidate.as_str()) {
                return Err(Failure::ManualRecovery);
            }
            copy_checked(&previous, &stage, expected)?;
            fs::rename(&stage, &target).map_err(|_| Failure::Busy)?;
        }
        if hash(&target)? != self.previous || cli::inspect(&target, false).is_none() {
            return Err(Failure::Integrity);
        }
        remove_private(&stage)?;
        self.save(root, Phase::RolledBack)?;
        Ok("rolled-back")
    }

    fn verify(&mut self, root: &Path, profile: &Path, preview: &str) -> Result<&'static str> {
        if option_env!("PREVIEW_BUNDLE_HASH") != Some(self.candidate.as_str())
            || hash(&root.join("relay.exe"))?.as_deref() != Some(&self.candidate)
        {
            return Err(Failure::Integrity);
        }
        let runtime = Runtime::prepare(profile, self.port, preview.into())?;
        runtime.check_install()?;
        // 시험 셸은 OS에 등록하지 않는다. 기존 설치기의 registering과 독립적인 단계다.
        self.save(root, Phase::Registering)?;
        self.save(root, Phase::Completed)?;
        Ok("verified-isolated")
    }
}

// 명시적인 신규 설치 시험만 이 경로를 탄다. 일반 시작과 인계에서는 복구도 자동 실행하지 않는다.
pub fn maintain(root: &Path, profile: &Path, port: u16, preview: &str) -> Result<&'static str> {
    if !matches!(listener(port), Ok(None)) {
        return Err(Failure::Busy);
    }
    let target = root.join("relay.exe");
    let bundle = root.join("relay.bundle.exe");
    let stage = root.join(STAGE);
    // 선택한 포트 밖에서 실행 중이거나 다른 작업이 사용 중인 실행 파일도 교체하지 않는다.
    if regular(&target)? {
        File::options()
            .read(true)
            .write(true)
            .share_mode(0)
            .open(&target)
            .map_err(|_| Failure::Busy)?;
    }
    if let Some(mut prior) = pending(root)? {
        if prior.port != port {
            return Err(Failure::ManualRecovery);
        }
        return match prior.phase {
            Phase::Staging if hash(&target)? == prior.previous => {
                remove_private(&stage)?;
                prior.save(root, Phase::Aborted)?;
                Ok("staging-aborted")
            }
            Phase::Registering => prior.verify(root, profile, preview),
            Phase::Switching | Phase::Verifying | Phase::Rollback => prior.rollback(root),
            _ => Err(Failure::ManualRecovery),
        };
    }
    let expected = option_env!("PREVIEW_BUNDLE_HASH").ok_or(Failure::InstallRequired)?;
    if hash(&bundle)?.as_deref() != Some(expected) {
        return Err(Failure::Integrity);
    }
    let original = hash(&target)?;
    if original.as_deref() == Some(expected) {
        installed(root, preview)?;
        return Ok("same");
    }
    let candidate = cli::inspect(&bundle, true).ok_or(Failure::Incompatible)?;
    if candidate.version != preview || !candidate.compatible(preview) {
        return Err(Failure::Incompatible);
    }
    if original.is_some() {
        let current = cli::inspect(&target, false).ok_or(Failure::Incompatible)?;
        if !candidate.newer_than(&current) {
            return Ok("keep");
        }
    }
    let mut journal = Journal {
        phase: Phase::Staging,
        previous: original,
        candidate: expected.to_owned(),
        port,
    };
    journal.save(root, Phase::Staging)?;
    copy_checked(&bundle, &stage, expected)?;
    if let Some(before) = &journal.previous {
        copy_checked(&target, &root.join(PREVIOUS), before)?;
    }
    journal.save(root, Phase::Switching)?;
    if hash(&target)? != journal.previous || !matches!(listener(port), Ok(None)) {
        return Err(Failure::Busy);
    }
    fs::rename(&stage, &target).map_err(|_| Failure::Busy)?;
    journal.save(root, Phase::Verifying)?;
    match journal.verify(root, profile, preview) {
        Ok(outcome) => Ok(outcome),
        Err(_) if journal.previous.is_some() => journal.rollback(root),
        Err(error) => Err(error),
    }
}
