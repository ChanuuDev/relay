//! Windows가 아크릴을 받아들이고도 단색으로 칠하는지 검사한다.
//! 판정만 공유하고, 창 뒤의 합성은 Windows에 맡긴다.
use crate::{appearance, check_origin, role};
use std::{
    sync::{
        atomic::{AtomicBool, Ordering},
        Mutex,
    },
    thread,
    time::{Duration, Instant},
};
use tauri::WebviewWindow;
use windows::{
    core::w,
    Win32::{
        Foundation::{COLORREF, HWND, LPARAM, LRESULT, POINT, WPARAM},
        Graphics::Gdi::{
            GetDC, GetMonitorInfoW, GetPixel, GetStockObject, MonitorFromPoint, ReleaseDC,
            BLACK_BRUSH, CLR_INVALID, HBRUSH, MONITORINFO, MONITOR_DEFAULTTOPRIMARY,
        },
        System::LibraryLoader::GetModuleHandleW,
        UI::WindowsAndMessaging::*,
    },
};

static REFUSED: AtomicBool = AtomicBool::new(false);
static CHECKED: Mutex<Option<(Instant, bool)>> = Mutex::new(None);
/// 절전이 풀리거나 드라이버가 바뀌면 진짜 효과로 돌아간다.
const RECHECK: Duration = Duration::from_secs(600);

/// 확인용 물들임 색(R, G, B). 화면에 우연히 있을 법하지 않은 색이다.
const PROBE: [u8; 3] = [36, 92, 64];
const PROBE_SIZE: i32 = 4;

/// 읽은 색이 모두 물들임 색 그대로면 뒤가 섞이지 않은 것이다.
fn solid(samples: &[[u8; 3]]) -> bool {
    !samples.is_empty()
        && samples
            .iter()
            .all(|rgb| rgb.iter().zip(PROBE).all(|(a, b)| a.abs_diff(b) <= 4))
}

extern "system" fn probe_window(hwnd: HWND, msg: u32, wp: WPARAM, lp: LPARAM) -> LRESULT {
    match msg {
        WM_NCHITTEST => LRESULT(HTTRANSPARENT as _),
        WM_MOUSEACTIVATE => LRESULT(MA_NOACTIVATE as _),
        _ => unsafe { DefWindowProcW(hwnd, msg, wp, lp) },
    }
}

/// 화면 왼쪽 가장자리에 눈에 띄지 않는 작은 창을 잠깐 띄워 앱 창과 같은 효과를 걸고 실제로 그려진 색을 읽는다.
/// 읽지 못하면 None이고, 기본 방식을 그대로 둔다.
fn probe() -> Option<bool> {
    unsafe {
        let mut info = MONITORINFO {
            cbSize: std::mem::size_of::<MONITORINFO>() as _,
            ..Default::default()
        };
        let monitor = MonitorFromPoint(POINT::default(), MONITOR_DEFAULTTOPRIMARY);
        GetMonitorInfoW(monitor, &mut info).ok().ok()?;
        let (x, y) = (info.rcWork.left, (info.rcWork.top + info.rcWork.bottom) / 2);
        let module = GetModuleHandleW(None).ok()?;
        let class = w!("Relay.GlassProbe");
        // 이미 등록했으면 실패하지만 그 클래스를 그대로 쓴다.
        RegisterClassW(&WNDCLASSW {
            lpfnWndProc: Some(probe_window),
            hInstance: module.into(),
            hbrBackground: HBRUSH(GetStockObject(BLACK_BRUSH).0),
            lpszClassName: class,
            ..Default::default()
        });
        let hwnd = CreateWindowExW(
            WS_EX_TOOLWINDOW | WS_EX_NOACTIVATE | WS_EX_TOPMOST,
            class,
            w!(""),
            WS_POPUP,
            x,
            y,
            PROBE_SIZE,
            PROBE_SIZE,
            None,
            None,
            Some(module.into()),
            None,
        )
        .ok()?;
        let mut samples = Vec::new();
        if appearance::tint(hwnd, PROBE) {
            let _ = ShowWindow(hwnd, SW_SHOWNOACTIVATE);
            let started = Instant::now();
            // 효과가 자리 잡기 전의 프레임을 버리고, 이어지는 여러 프레임이 모두 단색인지 본다.
            while started.elapsed() < Duration::from_millis(520) {
                let mut msg = MSG::default();
                while PeekMessageW(&mut msg, Some(hwnd), 0, 0, PM_REMOVE).as_bool() {
                    DispatchMessageW(&msg);
                }
                thread::sleep(Duration::from_millis(40));
                if started.elapsed() < Duration::from_millis(280) {
                    continue;
                }
                let dc = GetDC(None);
                for at in [1, 2] {
                    let color = GetPixel(dc, x + at, y + at);
                    if color.0 != CLR_INVALID {
                        samples.push(rgb(color));
                    }
                }
                ReleaseDC(None, dc);
            }
        }
        let _ = DestroyWindow(hwnd);
        (!samples.is_empty()).then(|| solid(&samples))
    }
}

fn rgb(color: COLORREF) -> [u8; 3] {
    [color.0 as u8, (color.0 >> 8) as u8, (color.0 >> 16) as u8]
}

/// 창들이 함께 물어도 한 번만 확인하고 나머지는 그 결과를 기다린다.
fn refused() -> bool {
    #[cfg(debug_assertions)]
    if std::env::var_os("RELAY_TRIAL_NO_GLASS").is_some() {
        REFUSED.store(true, Ordering::Release);
        return true;
    }
    // 숨긴 데스크톱은 합성되지 않아 읽을 화면이 없다.
    if std::env::var_os("RELAY_HIDDEN_DESKTOP").is_some() {
        return false;
    }
    let mut checked = CHECKED.lock().unwrap();
    if let Some((_, value)) = checked.filter(|(at, _)| at.elapsed() < RECHECK) {
        return value;
    }
    // 읽지 못했으면(잠금 화면 등) 앞의 결과를 두고 다음에 다시 본다.
    let Some(value) = thread::spawn(probe).join().ok().flatten() else {
        return checked.is_some_and(|(_, value)| value);
    };
    *checked = Some((Instant::now(), value));
    REFUSED.store(value, Ordering::Release);
    value
}

/// UI 스레드는 검사 완료를 기다리지 않는다. 창 스타일이나 테마가 바뀔 때도 마지막 판정을 쓴다.
pub fn unavailable() -> bool {
    REFUSED.load(Ordering::Acquire)
}

#[tauri::command(async)]
pub fn backdrop(window: WebviewWindow) -> Result<bool, &'static str> {
    let panel = role(&window) == "panel";
    check_origin(&window, if panel { "panel" } else { "main" })?;
    if !appearance::eligible(role(&window)) {
        return Err("denied");
    }
    Ok(refused())
}

#[test]
fn solid_only_when_nothing_behind_is_mixed() {
    assert!(solid(&[[36, 92, 64], [35, 91, 65]]));
    assert!(!solid(&[[36, 92, 64], [90, 120, 110]]));
    assert!(!solid(&[]));
}
