use crate::{shell, switch, windows::Windows, Trial};
use std::{
    sync::atomic::Ordering,
    thread,
    time::{Duration, Instant},
};
use tauri::{AppHandle, Manager, WebviewWindow};

const STARTUP: Duration = Duration::from_secs(30);
const OPEN: Duration = Duration::from_secs(10);

// 포트별 Runtime에 둔다. 교체 전 WebView의 지연된 이벤트가 새 독바를 바꾸면 안 된다.
pub struct Load {
    pub(super) zoom: f64,
    pub display: Option<super::layout::Bounds>,
    deadline: Instant,
    ready: bool,
    retry: Option<Instant>,
    crashes: Vec<Instant>,
}

impl Default for Load {
    fn default() -> Self {
        Self {
            zoom: 1.,
            display: None,
            deadline: Instant::now() + STARTUP,
            ready: false,
            retry: None,
            crashes: vec![],
        }
    }
}

impl Load {
    pub fn navigating(&mut self) {
        if self.ready {
            self.deadline = Instant::now() + OPEN;
        }
        self.ready = false;
        self.retry = None;
    }

    pub fn ready(&mut self) {
        self.ready = true;
        self.retry = None;
    }

    pub fn is_ready(&self) -> bool {
        self.ready
    }

    pub fn failed(&mut self, http_error: bool) {
        self.navigating();
        if http_error {
            self.deadline = Instant::now();
        } else {
            self.retry = Some(Instant::now() + Duration::from_secs(3));
        }
    }

    pub fn crashed(&mut self) {
        let now = Instant::now();
        self.crashes
            .retain(|at| now.duration_since(*at) < Duration::from_secs(60));
        self.crashes.push(now);
        self.navigating();
        if self.crashes.len() > 3 {
            self.deadline = now;
        } else {
            self.retry = Some(now + Duration::from_secs(1));
        }
    }
}

fn notice(main: &WebviewWindow, message: &str) {
    let _ = main.eval(format!(
        r#"(() => {{
            document.querySelector('[data-dock-notice]')?.remove();
            const el = document.createElement('div');
            el.className = 'copy-toast material-toast';
            el.dataset.dockNotice = '1';
            el.setAttribute('role', 'status');
            el.textContent = {};
            document.body.append(el);
            setTimeout(() => el.remove(), 6000);
        }})()"#,
        serde_json::json!(message)
    ));
}

// 모드 전환 잠금을 잡은 상태에서만 호출한다. 기존 화면과 저장값은 준비 확인 뒤에 바꾼다.
pub fn ensure(app: &AppHandle) -> Result<(), &'static str> {
    let deadline = Instant::now() + OPEN;
    let trial = app.state::<Trial>();
    let runtime = trial.runtime();
    let dock = trial.window(app, "dock").ok_or("dock")?;
    let ready = runtime.dock_load.lock().unwrap().is_ready();
    if ready && switch::eval(&dock, "document.documentElement.dataset.previewReady==='dock' && !!document.querySelector('nav.dock')")
        .is_ok_and(|v| v == true) {
        return Ok(());
    }
    {
        let mut load = runtime.dock_load.lock().unwrap();
        load.navigating();
        load.deadline = deadline;
    }
    if dock.reload().is_ok() {
        loop {
            {
                let load = runtime.dock_load.lock().unwrap();
                if Instant::now() >= deadline.min(load.deadline) {
                    break;
                }
                if load.ready {
                    return Ok(());
                }
            }
            thread::sleep(Duration::from_millis(75));
        }
    }
    if let Some(main) = trial.window(app, "main") {
        notice(
            &main,
            "독바를 띄우지 못했습니다. 서버 연결과 Relay 버전을 확인해 주세요.",
        );
    }
    Err("dock")
}

pub fn tick(app: &AppHandle, trial: &Trial) {
    let runtime = trial.runtime();
    {
        let load = runtime.dock_load.lock().unwrap();
        if load.ready
            || (load.deadline > Instant::now() && load.retry.is_none_or(|at| at > Instant::now()))
        {
            return;
        }
    }
    let Ok(_guard) = trial.opening.try_lock() else {
        return;
    };
    if trial.switching() || !std::sync::Arc::ptr_eq(&trial.runtime(), &runtime) {
        return;
    }
    let state = app.state::<Windows>();
    if state.preferences.lock().unwrap().desktop() {
        return;
    }
    let mut load = runtime.dock_load.lock().unwrap();
    if load.ready {
        return;
    }
    if Instant::now() < load.deadline {
        if !load.retry.is_some_and(|at| at <= Instant::now()) {
            return;
        }
        load.retry = None;
        drop(load);
        if let Some(dock) = trial.window(app, "dock") {
            let _ = dock.hide();
            if dock.reload().is_ok() {
                return;
            }
        }
    } else {
        drop(load);
    }
    state.preferences.lock().unwrap().dock_fallback = true;
    trial.hidden.store(false, Ordering::Release);
    let _ = shell::apply(app);
    if let Some(main) = trial.window(app, "main") {
        let _ = main.set_focus();
        notice(&main, "독바를 띄우지 못해 통합 화면으로 열었습니다.");
    }
}
