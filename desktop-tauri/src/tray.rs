use crate::{role, shell, switch, windows::Windows, Trial};
use ::windows::{
    core::w,
    Win32::{
        Foundation::*,
        System::LibraryLoader::GetModuleHandleW,
        UI::{Shell::*, WindowsAndMessaging::*},
    },
};
use serde::Deserialize;
use serde_json::json;
use std::{
    collections::VecDeque,
    sync::{
        atomic::{AtomicUsize, Ordering},
        Mutex,
    },
    thread,
};
use tauri::{AppHandle, Manager, WebviewWindow};

#[derive(Deserialize)]
pub struct Notice {
    id: String,
    #[serde(default)]
    title: String,
    #[serde(default)]
    body: String,
    #[serde(default)]
    read: bool,
}

#[derive(Default)]
struct Inbox {
    seeded: bool,
    recent: VecDeque<String>,
    pending: VecDeque<Notice>,
    active: Option<String>,
}
impl Inbox {
    // 두 웹뷰의 첫 조회와 포트 변경 뒤 첫 조회도 같은 기록과 대조한다.
    fn observe(&mut self, items: Vec<Notice>) {
        for item in items {
            if item.read {
                self.pending.retain(|p| p.id != item.id);
            }
            if self.recent.contains(&item.id) {
                continue;
            }
            self.recent.push_back(item.id.clone());
            if self.recent.len() > 1024 {
                self.recent.pop_front();
            }
            if self.seeded && !item.read && self.pending.len() < 100 {
                self.pending.push_back(item);
            }
        }
        self.seeded = true;
    }
    // 작업 상태 알림은 저장소가 이 PC에 한 번만 내주므로 받은 것이 모두 새 알림이다. 첫 조회를 건너뛰는 수신함과 달리 바로 줄을 세운다.
    fn push(&mut self, items: Vec<Notice>) {
        for item in items {
            if self.recent.contains(&item.id) {
                continue;
            }
            self.recent.push_back(item.id.clone());
            if self.recent.len() > 1024 {
                self.recent.pop_front();
            }
            if self.pending.len() < 100 {
                self.pending.push_back(item);
            }
        }
    }
    fn next(&mut self) -> Option<Notice> {
        if self.active.is_some() {
            return None;
        }
        let item = self.pending.pop_front()?;
        self.active = Some(item.id.clone());
        Some(item)
    }
}

type MenuTask = Box<dyn FnOnce(HWND) + Send>;
#[derive(Default)]
struct Tray {
    menu: Mutex<Option<MenuTask>>,
    hwnd: AtomicUsize,
    inbox: Mutex<Inbox>,
}
const POPUP: u32 = WM_APP + 6;
pub fn popup(app: &AppHandle, task: MenuTask) -> Result<(), &'static str> {
    let state = app.state::<Tray>();
    let hwnd = state.hwnd.load(Ordering::Acquire);
    let mut slot = state.menu.lock().unwrap();
    if hwnd == 0 || slot.is_some() {
        return Err("busy");
    }
    *slot = Some(task);
    if unsafe { PostMessageW(Some(HWND(hwnd as _)), POPUP, WPARAM(0), LPARAM(0)) }.is_err() {
        *slot = None;
        return Err("menu");
    }
    Ok(())
}
const WAKE: u32 = WM_APP + 1;
const CLICK: u32 = WM_APP + 2;
const QUIT_REQUEST: u32 = WM_APP + 5;
const READD: u32 = WM_APP + 3;
const EVENT: u32 = WM_APP + 4;
const NIN_KEYSELECT: u32 = NIN_SELECT | NINF_KEY;

#[tauri::command]
pub async fn inbox(window: WebviewWindow, items: Vec<Notice>) -> Result<(), &'static str> {
    let label = role(&window);
    if !matches!(label, "main" | "dock") {
        return Err("denied");
    }
    crate::check_origin(&window, label)?;
    if !valid(&items) || items.iter().any(|n| n.id.starts_with(TASK)) {
        return Err("invalid");
    }
    window.state::<Tray>().inbox.lock().unwrap().observe(items);
    wake(window.app_handle());
    Ok(())
}

/// 작업 상태 알림의 ID 앞머리. 눌렀을 때 수신함이 아니라 그 작업의 채팅을 연다.
const TASK: &str = "task:";
fn valid(items: &[Notice]) -> bool {
    items.len() <= 100
        && items.iter().all(|n| {
            !n.id.is_empty()
                && n.id.len() <= 256
                && !n.id.chars().any(char::is_control)
                && n.title.len() <= 2048
                && n.body.len() <= 8192
        })
}

/// 작업 상태 알림(예약 실행 시작, 맡긴 일의 결과)을 Windows 알림으로 띄운다. 화면이 저장소에서 받아 와 넘긴다.
#[tauri::command]
pub async fn notices(window: WebviewWindow, items: Vec<Notice>) -> Result<(), &'static str> {
    let label = role(&window);
    if !matches!(label, "main" | "dock") {
        return Err("denied");
    }
    crate::check_origin(&window, label)?;
    if !valid(&items) || items.iter().any(|n| !n.id.starts_with(TASK)) {
        return Err("invalid");
    }
    window.state::<Tray>().inbox.lock().unwrap().push(items);
    wake(window.app_handle());
    Ok(())
}

pub fn available(app: &AppHandle) -> bool {
    app.state::<Tray>().hwnd.load(Ordering::Acquire) != 0
}
pub fn quit_on_close(app: &AppHandle) -> bool {
    let state = app.state::<Windows>();
    let prefs = state.preferences.lock().unwrap();
    if !prefs.desktop() || !prefs.quit_on_close {
        return false;
    }
    drop(prefs);
    request_quit(app)
}

pub fn request_quit(app: &AppHandle) -> bool {
    let hwnd = app.state::<Tray>().hwnd.load(Ordering::Acquire);
    hwnd != 0
        && unsafe {
            PostMessageW(Some(HWND(hwnd as _)), QUIT_REQUEST, WPARAM(0), LPARAM(0)).is_ok()
        }
}

/// 다른 프로세스가 부탁한 종료(instance.rs). 트레이가 없으면 여기서 같은 확인을 거쳐 끝낸다.
pub fn quit(app: &AppHandle) {
    if !request_quit(app) && perform(app, 7, &[]) == Err("quit") {
        app.exit(0);
    }
}

pub fn wake(app: &AppHandle) {
    let hwnd = app.state::<Tray>().hwnd.load(Ordering::Acquire);
    if hwnd != 0 {
        unsafe {
            let _ = PostMessageW(Some(HWND(hwnd as _)), WAKE, WPARAM(0), LPARAM(0));
        }
    }
}

fn show_main(app: &AppHandle) -> Result<WebviewWindow, &'static str> {
    let trial = app.state::<Trial>();
    let page = trial.window(app, "main").ok_or("main")?;
    trial.hidden.store(false, Ordering::Release);
    page.show()
        .and_then(|_| page.unminimize())
        .and_then(|_| page.set_focus())
        .map_err(|_| "show")?;
    Ok(page)
}

fn open_inbox(app: &AppHandle, id: &str) -> Result<(), &'static str> {
    open_page(app, "blueprint", "inboxReady", "relay:open-inbox", id)
}
// 알림에는 뜻 없는 값만 있다. 화면이 그 값으로 저장소에 갈 곳을 다시 물어 채팅을 연다.
fn open_notice(app: &AppHandle, id: &str) -> Result<(), &'static str> {
    open_page(app, "chat", "notifyReady", "relay:open-notify", id)
}
fn open_page(
    app: &AppHandle,
    target: &str,
    flag: &str,
    event: &str,
    id: &str,
) -> Result<(), &'static str> {
    let trial = app.state::<Trial>();
    // 포트 교체가 끝날 때까지 클릭된 ID를 보관하고 새 창이 구독한 뒤 보낸다.
    let _guard = trial.opening.lock().unwrap();
    let integrated = app
        .state::<Windows>()
        .preferences
        .lock()
        .unwrap()
        .desktop();
    let page = if integrated {
        show_main(app)?
    } else {
        crate::open_locked(app, target, None)?;
        trial
            .window(app, &format!("app-{target}"))
            .ok_or("window")?
    };
    switch::ready(
        &page,
        &format!("document.documentElement.dataset.{flag}==='1'"),
    )?;
    crate::authorize(&page, "main")?;
    page.eval(format!(
        "dispatchEvent(new CustomEvent({},{{detail:{{id:{}}}}}))",
        json!(event),
        json!(id)
    ))
    .map_err(|_| "inbox")
}

fn perform(app: &AppHandle, action: usize, apps: &[(String, String)]) -> Result<(), &'static str> {
    let trial = app.state::<Trial>();
    if trial.switching() {
        return Err("busy");
    }
    match action {
        1 => {
            shell::show_current(app)?;
        }
        2 => {
            let integrated = app
                .state::<Windows>()
                .preferences
                .lock()
                .unwrap()
                .desktop();
            shell::change(
                app,
                &json!({"mode":if integrated{"dock"}else{"desktop"}}),
                false,
            )?;
        }
        3 => shell::change(app, &json!({"settings":true}), false)?,
        4 => switch::settings(app)?,
        5 => app.state::<Windows>().reset(app)?,
        6 => crate::manage::maintenance(app, "restart")?,
        9 => {
            crate::manage::maintenance(app, "flush")?;
            switch::settings(app)?;
        }
        10 => crate::manage::folder(app, "logs")?,
        8 => {
            let state = app.state::<Windows>();
            let mut prefs = state.preferences.lock().unwrap();
            let mut next = prefs.clone();
            next.quit_on_close = !prefs.quit_on_close;
            state.store(&next)?;
            *prefs = next;
        }
        7 => {
            let _guard = trial.opening.try_lock().map_err(|_| "busy")?;
            for page in app
                .webview_windows()
                .values()
                .filter(|p| role(p) == "main" || role(p).starts_with("app-"))
            {
                let safe=switch::eval(page,"window.__previewSaving===false && dispatchEvent(new Event('relay:preview-freeze',{cancelable:true}))")?;
                if safe != true {
                    let _ = page.show();
                    let _ = page.unminimize();
                    let _ = page.set_focus();
                    return Err("unsaved");
                }
            }
            app.state::<Windows>().save_open(app);
            let keep = app
                .state::<Windows>()
                .preferences
                .lock()
                .unwrap()
                .keep_server_running;
            trial
                .runtime()
                .on_quit(keep)
                .map_err(|e| crate::manage::change_error(e, "server"))?;
            return Err("quit");
        }
        n if n >= 100 => {
            crate::open(app, &apps.get(n - 100).ok_or("app")?.0)?;
        }
        _ => {}
    }
    Ok(())
}

fn select(app: &AppHandle, hwnd: HWND) -> Result<(), &'static str> {
    let state = app.state::<Windows>();
    let live = app.state::<Trial>().live;
    let integrated = state.preferences.lock().unwrap().desktop();
    let apps = state.apps();
    let sep = (0, "", true, false);
    let mut items = vec![
        (
            1,
            match (live, crate::stage::staging().is_some()) {
                (false, _) => "Relay Preview 열기",
                (true, false) => "Relay 열기",
                (true, true) => "Relay 시험 열기",
            },
            true,
            false,
        ),
        sep,
    ];
    if !integrated && !apps.is_empty() {
        items.push((crate::menu::APPS, "앱 열기", true, false));
        items.push(sep);
    }
    let mode = match app.state::<Trial>().runtime().validate_config() {
        Ok(Some(_)) => "저장 모드 · 원격",
        Ok(None) => "저장 모드 · 이 PC",
        Err(_) => "저장 모드 확인 필요",
    };
    items.extend([
        (
            2,
            if integrated {
                "독바 분리 모드로 바꾸기"
            } else {
                "통합 화면으로 바꾸기"
            },
            true,
            false,
        ),
        (3, "독바 설정…", true, false),
        (5, "창 자리 되돌리기", true, false),
        (
            8,
            "통합 화면을 닫으면 트레이로 보내기",
            true,
            !state.preferences.lock().unwrap().quit_on_close,
        ),
        sep,
        (0x7fff, mode, false, false),
        (
            4,
            if live {
                "서버 설정…"
            } else {
                "시험 서버 설정…"
            },
            true,
            false,
        ),
        (
            6,
            if app.state::<Trial>().runtime().owned() {
                if live {
                    "서버 다시 시작"
                } else {
                    "시험 서버 다시 시작"
                }
            } else {
                "외부 서버 다시 연결"
            },
            true,
            false,
        ),
        (
            9,
            "대기 중인 항목 전송",
            app.state::<Trial>()
                .runtime()
                .validate_config()
                .is_ok_and(|r| r.is_some()),
            false,
        ),
        (10, "로그 폴더 열기", true, false),
        sep,
        (7, "종료", true, false),
    ]);
    unsafe {
        let _ = SetForegroundWindow(hwnd);
    }
    let action = crate::menu::popup(hwnd, &items, &apps)?;
    unsafe {
        let _ = PostMessageW(Some(hwnd), WM_NULL, WPARAM(0), LPARAM(0));
    }
    perform(app, action as usize, &apps)
}

fn copy(text: &str, buf: &mut [u16]) {
    let mut at = 0;
    for ch in text.chars().filter(|c| *c != '\0') {
        if at + ch.len_utf16() >= buf.len() {
            break;
        }
        at += ch.encode_utf16(&mut buf[at..]).len();
    }
    buf[at] = 0;
}

// 창 프로시저에서는 웹뷰를 호출하지 않고 전용 메시지 루프에 전달한다.
static RESTART: std::sync::atomic::AtomicU32 = std::sync::atomic::AtomicU32::new(0);
unsafe extern "system" fn proc(hwnd: HWND, msg: u32, wp: WPARAM, lp: LPARAM) -> LRESULT {
    if matches!(msg, WM_DISPLAYCHANGE | WM_SETTINGCHANGE)
        || (msg == WM_POWERBROADCAST
            && matches!(wp.0 as u32, PBT_APMRESUMEAUTOMATIC | PBT_APMRESUMESUSPEND))
    {
        crate::dock::layout::request();
    }
    if msg == EVENT || (msg != 0 && msg == RESTART.load(Ordering::Relaxed)) {
        let _ = PostMessageW(Some(hwnd), if msg == EVENT { CLICK } else { READD }, wp, lp);
        return LRESULT(0);
    }
    DefWindowProcW(hwnd, msg, wp, lp)
}

pub fn start(app: &AppHandle) -> std::sync::mpsc::Receiver<bool> {
    app.manage(Tray::default());
    let (tx, rx) = std::sync::mpsc::channel();
    let hidden = std::env::var_os("RELAY_HIDDEN_DESKTOP").is_some();
    if hidden && !(cfg!(debug_assertions) && std::env::var_os("RELAY_TRIAL_BALLOON").is_some()) {
        return rx;
    }
    let app = app.clone();
    thread::spawn(move || unsafe {
        if run(&app, hidden, tx).is_err() {
            eprintln!("preview tray unavailable");
            app.state::<Tray>().hwnd.store(0, Ordering::Release);
            let _ = show_main(&app);
        }
    });
    rx
}

unsafe fn run(
    app: &AppHandle,
    simulate: bool,
    ready: std::sync::mpsc::Sender<bool>,
) -> ::windows::core::Result<()> {
    let instance = HINSTANCE(GetModuleHandleW(None)?.0);
    let name = w!("RelayPreviewTray");
    let class = WNDCLASSW {
        hInstance: instance,
        lpszClassName: name,
        lpfnWndProc: Some(proc),
        ..Default::default()
    };
    if RegisterClassW(&class) == 0 {
        return Err(::windows::core::Error::from_thread());
    }
    RESTART.store(
        RegisterWindowMessageW(w!("TaskbarCreated")),
        Ordering::Relaxed,
    );
    let hwnd = CreateWindowExW(
        Default::default(),
        name,
        name,
        WS_POPUP,
        0,
        0,
        0,
        0,
        None,
        None,
        Some(instance),
        None,
    )?;
    let image: &[u8] = if crate::stage::staging().is_some() {
        include_bytes!("../../src/web/public/icons/stage/app-192.png")
    } else {
        include_bytes!("../../src/web/public/icons/mobile/app-192.png")
    };
    let icon = CreateIconFromResourceEx(
        image,
        true,
        0x30000,
        32,
        32,
        LR_DEFAULTCOLOR,
    )?;
    let mut data = NOTIFYICONDATAW {
        cbSize: std::mem::size_of::<NOTIFYICONDATAW>() as u32,
        hWnd: hwnd,
        uID: 1,
        hIcon: icon,
        uCallbackMessage: EVENT,
        ..Default::default()
    };
    let title = crate::stage::name(app.state::<Trial>().live);
    copy(title, &mut data.szTip);
    let title = ::windows::core::HSTRING::from(title);
    let state = app.state::<Tray>();
    let mut msg = MSG::default();
    let mut quit = false;
    PostMessageW(Some(hwnd), READD, WPARAM(0), LPARAM(0))?;
    while GetMessageW(&mut msg, None, 0, 0).0 > 0 {
        if msg.hwnd != hwnd {
            let _ = DispatchMessageW(&msg);
            continue;
        }
        match msg.message {
            POPUP => {
                let task = state.menu.lock().unwrap().take();
                if let Some(task) = task {
                    let _ = SetForegroundWindow(hwnd);
                    task(hwnd);
                    let _ = PostMessageW(Some(hwnd), WM_NULL, WPARAM(0), LPARAM(0));
                }
            }
            QUIT_REQUEST => match perform(app, 7, &[]) {
                Err("quit") => {
                    quit = true;
                    break;
                }
                Err("unsaved") => {
                    let _ = MessageBoxW(
                        Some(hwnd),
                        w!("편집 중인 내용을 저장하거나 닫은 뒤 다시 종료하세요."),
                        &title,
                        MB_OK,
                    );
                }
                Err(crate::manage::WORKING) => {
                    let _ = MessageBoxW(
                        Some(hwnd),
                        w!("봇 작업이 끝난 뒤 다시 종료하세요."),
                        &title,
                        MB_OK,
                    );
                }
                Err("server") => {
                    let _ = MessageBoxW(
                        Some(hwnd),
                        w!("서버 상태를 확인할 수 없어 종료를 취소했습니다."),
                        &title,
                        MB_OK,
                    );
                }
                _ => {}
            },
            READD => {
                data.uFlags = NIF_MESSAGE | NIF_ICON | NIF_TIP;
                if simulate || Shell_NotifyIconW(NIM_ADD, &data).as_bool() {
                    state.hwnd.store(hwnd.0 as usize, Ordering::Release);
                    let _ = ready.send(true);
                    state.inbox.lock().unwrap().active.take();
                    wake(app);
                } else {
                    state.hwnd.store(0, Ordering::Release);
                    let _ = ready.send(false);
                    let _ = show_main(app);
                }
            }
            WM_TIMER if msg.wParam.0 == 1 => {
                let _ = KillTimer(Some(hwnd), 1);
                state.inbox.lock().unwrap().active.take();
                wake(app);
            }
            WAKE => {
                if app.state::<Trial>().switching() {
                    continue;
                }
                let mut inbox = state.inbox.lock().unwrap();
                while let Some(item) = inbox.next() {
                    data.uFlags = NIF_INFO;
                    data.dwInfoFlags = NIIF_INFO | NIIF_RESPECT_QUIET_TIME;
                    copy(&item.title, &mut data.szInfoTitle);
                    copy(&item.body, &mut data.szInfo);
                    if simulate {
                        PostMessageW(
                            Some(hwnd),
                            EVENT,
                            WPARAM(1),
                            LPARAM(NIN_BALLOONUSERCLICK as isize),
                        )?;
                        break;
                    }
                    if Shell_NotifyIconW(NIM_MODIFY, &data).as_bool() {
                        SetTimer(Some(hwnd), 1, 90000, None);
                        break;
                    }
                    inbox.active = None;
                }
            }
            CLICK => {
                match msg.lParam.0 as u32 {
                    WM_LBUTTONDBLCLK | NIN_SELECT | NIN_KEYSELECT => {
                        let _ = shell::show_current(app);
                    }
                    WM_RBUTTONUP | WM_CONTEXTMENU => {
                        match select(app, hwnd) {
                            Err(crate::manage::WORKING) => {
                                let _ = MessageBoxW(
                                    Some(hwnd),
                                    w!("봇 작업이 끝난 뒤 다시 시도하세요."),
                                    &title,
                                    MB_OK,
                                );
                            }
                            Err("quit") => {
                                quit = true;
                                break;
                            }
                            Err("dock") => {
                                if app.state::<Trial>().hidden.load(Ordering::Acquire) {
                                    let _ = MessageBoxW(
                                        Some(hwnd),
                                        w!("독바를 띄우지 못했습니다. 서버 연결과 Relay 버전을 확인해 주세요."),
                                        &title,
                                        MB_OK,
                                    );
                                }
                            }
                            Err("unsaved") => {
                                let _ = MessageBoxW(
                                    Some(hwnd),
                                    w!("편집 중인 내용을 저장하거나 닫은 뒤 다시 종료하세요."),
                                    &title,
                                    MB_OK,
                                );
                            }
                            Err(_) => {
                                let _=MessageBoxW(Some(hwnd),w!("요청을 처리하지 못했습니다. 서버와 창 상태를 확인하세요."),&title,MB_OK);
                            }
                            _ => {}
                        }
                    }
                    NIN_BALLOONUSERCLICK | NIN_BALLOONHIDE | NIN_BALLOONTIMEOUT => {
                        let _ = KillTimer(Some(hwnd), 1);
                        let id = state.inbox.lock().unwrap().active.take();
                        if let Some(id) = id.filter(|_| msg.lParam.0 as u32 == NIN_BALLOONUSERCLICK)
                        {
                            let _ = match id.strip_prefix(TASK) {
                                Some(notice) => open_notice(app, notice),
                                None => open_inbox(app, &id),
                            };
                        }
                        wake(app);
                    }
                    _ => {}
                }
            }
            _ => {
                let _ = DispatchMessageW(&msg);
            }
        }
    }
    state.hwnd.store(0, Ordering::Release);
    if !simulate {
        let _ = Shell_NotifyIconW(NIM_DELETE, &data);
    }
    let _ = DestroyIcon(icon);
    let _ = DestroyWindow(hwnd);
    if quit {
        app.exit(0);
    }
    Ok(())
}
