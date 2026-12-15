use serde_json::{json, Value};
use std::{
    fs::{self, File},
    io::{self, Write},
    path::Path,
    thread,
    time::Duration,
};

const CONFLICT: &str = "다른 작업에서 포트 설정을 바꿨습니다. 설정을 다시 확인하세요.";
const INVALID: &str = "기존 설정을 읽지 못했습니다. 원본을 확인하세요.";
const BUSY: &str = "설정 파일을 저장하지 못했습니다. 파일을 사용하는 작업을 확인하세요.";

fn read(path: &Path) -> io::Result<Option<Vec<u8>>> {
    match fs::read(path) {
        Ok(bytes) => Ok(Some(bytes)),
        Err(e) if e.kind() == io::ErrorKind::NotFound => Ok(None),
        Err(e) => Err(e),
    }
}

pub struct PortEdit {
    original: Option<Value>,
    existed: bool,
}

impl PortEdit {
    pub fn begin(data: &Path, before: u16) -> Result<Self, &'static str> {
        let bytes = read(&data.join("config.json")).map_err(|_| INVALID)?;
        let raw = parse(&bytes)?;
        let original = raw.get("webPort").cloned();
        if original.as_ref().is_some_and(|value| value != before) {
            return Err(CONFLICT);
        }
        Ok(Self {
            original,
            existed: bytes.is_some(),
        })
    }

    pub fn commit(&self, data: &Path, next: u16) -> Result<(), &'static str> {
        let config = data.join("config.json");
        let stage = data.join("port.tmp");
        for attempt in 0..=20 {
            if attempt > 0 {
                thread::sleep(Duration::from_millis(15));
            }
            let bytes = match read(&config) {
                Ok(bytes) => bytes,
                Err(e) if locked(&e) => continue,
                Err(_) => return Err(INVALID),
            };
            let mut latest = parse(&bytes)?;
            if bytes.is_some() != self.existed || latest.get("webPort") != self.original.as_ref() {
                return Err(CONFLICT);
            }
            latest["webPort"] = json!(next);
            let mut file = File::create_new(&stage).map_err(|_| BUSY)?;
            let result = (|| -> io::Result<bool> {
                file.write_all(latest.to_string().as_bytes())?;
                file.sync_all()?;
                drop(file);
                if read(&config)? != bytes {
                    return Ok(false);
                }
                if self.existed {
                    fs::rename(&stage, &config)?;
                } else {
                    fs::hard_link(&stage, &config)?;
                }
                Ok(true)
            })();
            if !self.existed || !matches!(result, Ok(true)) {
                let _ = fs::remove_file(&stage);
            }
            match result {
                Ok(true) => return Ok(()),
                Ok(false) => continue,
                Err(e) if locked(&e) => continue,
                Err(_) => return Err(BUSY),
            }
        }
        Err(BUSY)
    }
}

fn locked(error: &io::Error) -> bool {
    matches!(error.raw_os_error(), Some(5 | 32 | 33))
}

fn parse(bytes: &Option<Vec<u8>>) -> Result<Value, &'static str> {
    let Some(bytes) = bytes else {
        return Ok(json!({"schemaVersion":2,"mode":"local"}));
    };
    let value: Value = serde_json::from_slice(bytes).map_err(|_| INVALID)?;
    if !value.is_object()
        || value.get("mode").is_some_and(|v| v != "local")
        || value.get("remote").is_some()
        || value.get("storage").is_some()
        || value
            .get("retentionDays")
            .is_some_and(|v| !matches!(v.as_u64(), Some(0..=3650)))
    {
        return Err(INVALID);
    }
    Ok(value)
}

#[test]
fn preserve_parallel_changes() {
    use std::os::windows::fs::OpenOptionsExt;
    let dir = std::env::temp_dir().join(format!("relay-port-test-{}", std::process::id()));
    fs::create_dir(&dir).unwrap();
    let config = dir.join("config.json");
    let write = |port, days| {
        fs::write(
            &config,
            json!({"webPort":port,"retentionDays":days}).to_string(),
        )
        .unwrap()
    };
    write(4000, 30);
    let edit = PortEdit::begin(&dir, 4000).unwrap();
    write(4000, 0);
    edit.commit(&dir, 4001).unwrap();
    assert_eq!(
        parse(&read(&config).unwrap()).unwrap(),
        json!({"webPort":4001,"retentionDays":0})
    );
    assert_eq!(edit.commit(&dir, 4002), Err(CONFLICT));
    let edit = PortEdit::begin(&dir, 4001).unwrap();
    let lock = File::options()
        .read(true)
        .share_mode(1)
        .open(&config)
        .unwrap();
    assert_eq!(edit.commit(&dir, 4002), Err(BUSY));
    drop(lock);
    assert_eq!(parse(&read(&config).unwrap()).unwrap()["webPort"], 4001);
    fs::remove_file(config).unwrap();
    fs::remove_dir(dir).unwrap();
}

#[test]
fn preserve_profile_on_port_change() {
    let dir = std::env::temp_dir().join(format!("relay-profile-test-{}", std::process::id()));
    fs::create_dir(&dir).unwrap();
    let config = dir.join("config.json");
    let mut profile = json!({
        "schemaVersion": 2, "webPort": 7600, "mode": "local",
        "holidayApiKey": "fixture",
        "bots": {"native": {"maxRuns": 3}, "orca": {"enabled": false}}
    });
    fs::write(&config, profile.to_string()).unwrap();
    PortEdit::begin(&dir, 7600)
        .unwrap()
        .commit(&dir, 7601)
        .unwrap();
    profile["webPort"] = json!(7601);
    assert_eq!(parse(&read(&config).unwrap()).unwrap(), profile);
    profile["storage"] = json!({"profileVersion": 1, "general": "central-postgres"});
    profile["remote"] = json!({"shareFiles": false});
    profile["mode"] = json!("remote");
    let bytes = profile.to_string();
    fs::write(&config, &bytes).unwrap();
    assert!(matches!(PortEdit::begin(&dir, 7601), Err(INVALID)));
    assert_eq!(fs::read_to_string(&config).unwrap(), bytes);
    fs::remove_file(config).unwrap();
    fs::remove_dir(dir).unwrap();
}
