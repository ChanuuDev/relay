use serde::{Deserialize, Serialize};
use serde_json::{json, Value};
use std::{
    env,
    io::Write,
    os::windows::process::CommandExt,
    path::Path,
    process::{Command, Stdio},
};
use windows::Win32::System::Threading::CREATE_NO_WINDOW;

#[derive(Deserialize, Serialize, PartialEq, Clone)]
#[serde(rename_all = "camelCase", deny_unknown_fields)]
pub struct Input {
    #[serde(default = "trial_url")]
    url: String,
    token: String,
    device_name: String,
}

fn trial_url() -> String {
    endpoint().unwrap_or_default()
}

#[derive(Default)]
pub struct Registration {
    pub revision: u32,
    pub confirmed: Option<(Input, String)>,
}

// 격리 실행기가 지정한 루프백 서버 한 곳만 허용한다. 운영 서버에는 등록하지 않는다.
pub fn endpoint() -> Option<String> {
    let port: u16 = env::var("RELAY_TRIAL_REMOTE_PORT").ok()?.parse().ok()?;
    (port >= 1024).then(|| format!("http://127.0.0.1:{port}"))
}

impl Input {
    fn valid(&self) -> bool {
        !self.token.trim().is_empty()
            && self.token.len() <= 4096
            && !self.token.contains(['\r', '\n'])
            && !self.device_name.trim().is_empty()
            && self.device_name.encode_utf16().count() <= 100
    }

    pub fn settings(&self, id: &str) -> Value {
        json!({"url": self.url, "token":self.token.trim(), "deviceId":id,"deviceName": self.device_name.trim()})
    }

    pub fn verify(&self, root: &Path) -> Result<(String, bool), &'static str> {
        if endpoint().as_ref() != Some(&self.url) || !self.valid() {
            return Err("시험 서버 주소와 토큰, 기기 이름을 확인하세요.");
        }
        self.check(&root.join("relay.exe"), true, None)
    }

    pub fn prepare(&mut self) -> Result<(), &'static str> {
        if !self.valid() {
            return Err("API 토큰과 기기 이름을 확인하세요.");
        }
        let raw = self.url.trim();
        let address = if raw.contains("://") {
            raw.to_string()
        } else {
            format!("https://{raw}")
        };
        let error = "로그인 정보나 쿼리가 없는 HTTPS 서버 주소를 입력하세요.";
        let url = url::Url::parse(&address).map_err(|_| error)?;
        if url.scheme() != "https"
            || !url.username().is_empty()
            || url.password().is_some()
            || url.query().is_some()
            || url.fragment().is_some()
        {
            return Err(error);
        }
        self.url = url.as_str().trim_end_matches('/').to_owned();
        Ok(())
    }

    pub fn matches(&self, saved: &Value) -> bool {
        saved["url"].as_str().map(|s| s.trim_end_matches('/')) == Some(self.url.as_str())
            && saved["deviceName"] == self.device_name.trim()
    }

    pub fn verify_live(&self, cli: &Path, existing: Option<&str>) -> Result<String, &'static str> {
        self.check(cli, false, existing).map(|(id, _)| id)
    }

    fn check(
        &self,
        cli: &Path,
        trial: bool,
        existing: Option<&str>,
    ) -> Result<(String, bool), &'static str> {
        // 토큰은 명령줄이나 설정 파일에 쓰지 않고 연결 검사 전용 파이프로만 보낸다.
        let failure = "연결 검사를 실행하지 못했습니다.";
        let mut cmd = Command::new(cli);
        if trial {
            cmd.env("RELAY_ALLOW_HTTP", "1");
        } else {
            cmd.env_remove("RELAY_ALLOW_HTTP");
        }
        let mut child = cmd
            .args(["remote", "test", "--stdin"])
            .env("RELAY_SKIP_HOOK_INSTALL", "1")
            .creation_flags(CREATE_NO_WINDOW.0)
            .stdin(Stdio::piped())
            .stdout(Stdio::piped())
            .stderr(Stdio::null())
            .spawn()
            .map_err(|_| failure)?;
        let mut request = json!(self);
        if let Some(id) = existing {
            request["existingDeviceId"] = json!(id);
        }
        let sent = child
            .stdin
            .take()
            .unwrap()
            .write_all(request.to_string().as_bytes());
        let output = child.wait_with_output().map_err(|_| failure)?;
        sent.map_err(|_| failure)?;
        let result: Value = serde_json::from_slice(&output.stdout).map_err(|_| failure)?;
        if !output.status.success() || result["ok"] != true || result["url"] != self.url {
            let failed = result["steps"]
                .as_array()
                .and_then(|steps| steps.iter().find(|step| step["state"] == "fail"));
            return Err(match failed.and_then(|step| step["id"].as_str()) {
                Some("auth") => "인증에 실패했습니다. API 토큰을 확인하세요.",
                Some("identity") => "이 환경에 맞는 Relay 서버인지 확인하세요.",
                Some("device") if existing.is_some() => {
                    "기존 기기를 확인할 수 없습니다. 같은 계정의 토큰을 사용하세요."
                }
                Some("device") => "등록 결과를 확인하지 못했습니다. 같은 이름으로 다시 확인하세요.",
                _ => "서버에 연결할 수 없습니다. 주소와 네트워크를 확인하세요.",
            });
        }
        let device = &result["device"];
        let id = device["id"]
            .as_str()
            .filter(|v| !v.trim().is_empty())
            .ok_or(failure)?;
        if device["name"] != self.device_name.trim() || existing.is_some_and(|saved| saved != id) {
            return Err(failure);
        }
        Ok((id.to_owned(), device["created"].as_bool().ok_or(failure)?))
    }
}

pub fn valid_saved(value: &Value) -> bool {
    let Some(id) = value["deviceId"]
        .as_str()
        .filter(|id| !id.trim().is_empty())
    else {
        return false;
    };
    let Ok(input) = serde_json::from_value::<Input>(
        json!({"url":value["url"],"token":value["token"],"deviceName":value["deviceName"]}),
    ) else {
        return false;
    };
    endpoint().as_ref() == Some(&input.url) && input.valid() && &input.settings(id) == value
}
