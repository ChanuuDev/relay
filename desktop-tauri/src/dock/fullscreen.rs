use super::layout::Bounds;
use windows::Win32::{
    Foundation::RECT,
    UI::{
        Shell::{
            SHQueryUserNotificationState, QUNS_BUSY, QUNS_NOT_PRESENT, QUNS_PRESENTATION_MODE,
            QUNS_RUNNING_D3D_FULL_SCREEN,
        },
        WindowsAndMessaging::{
            GetClassNameW, GetDesktopWindow, GetForegroundWindow, GetShellWindow, GetWindowInfo,
            WINDOWINFO, WS_MAXIMIZE,
        },
    },
};

// 작업 영역만 채운 최대화 창과 테두리 없는 전체 화면 창을 구분한다.
fn covers(client: RECT, screen: Bounds) -> bool {
    client.left <= screen.x
        && client.top <= screen.y
        && client.right >= screen.x + screen.width as i32
        && client.bottom >= screen.y + screen.height as i32
}

// 서버가 업데이트 확인 등으로 늦어져도 독바의 앞뒤 순서는 Windows 상태로만 정한다.
pub fn detect(screen: Option<Bounds>) -> Option<bool> {
    // 숨김 데스크톱에는 실제 전경 창이 없어 시험 실행기가 판정값만 대신 제공한다.
    #[cfg(debug_assertions)]
    if let Some(path) = std::env::var_os("RELAY_TRIAL_FULLSCREEN") {
        if std::env::var_os("RELAY_HIDDEN_DESKTOP").is_some() {
            return serde_json::from_slice(&std::fs::read(path).ok()?).ok();
        }
    }
    unsafe {
        match SHQueryUserNotificationState().ok()? {
            QUNS_BUSY | QUNS_RUNNING_D3D_FULL_SCREEN | QUNS_PRESENTATION_MODE => return Some(true),
            QUNS_NOT_PRESENT => return None,
            _ => {}
        }
        let hwnd = GetForegroundWindow();
        if hwnd.is_invalid() {
            return None;
        }
        if hwnd == GetDesktopWindow() || hwnd == GetShellWindow() {
            return Some(false);
        }
        let mut info = WINDOWINFO {
            cbSize: std::mem::size_of::<WINDOWINFO>() as u32,
            ..Default::default()
        };
        GetWindowInfo(hwnd, &mut info).ok()?;
        if info.dwStyle.contains(WS_MAXIMIZE) || !covers(info.rcClient, screen?) {
            return Some(false);
        }
        // 바탕화면 아이콘을 담은 창도 모니터를 채운다.
        let mut class = [0; 32];
        let len = GetClassNameW(hwnd, &mut class);
        (len > 0).then(|| {
            !matches!(
                String::from_utf16_lossy(&class[..len as usize]).as_str(),
                "WorkerW" | "Progman"
            )
        })
    }
}

// 전체 화면 진입은 바로 반영한다. 창 전환 중 한 번 빗나가거나 판정에 실패하면
// 독바를 올리지 않고, 일반 화면이 두 번 연속 확인된 뒤에만 복구한다.
pub fn next(current: bool, sample: Option<bool>, exiting: &mut bool) -> bool {
    if current && sample == Some(false) && !*exiting {
        *exiting = true;
        return true;
    }
    *exiting = false;
    sample.unwrap_or(current)
}

#[test]
fn fullscreen_survives_missing_and_transient_samples() {
    let mut full = false;
    let mut exiting = false;
    let states = [
        Some(true),
        None,
        Some(true),
        Some(false),
        None,
        Some(false),
        Some(false),
    ]
    .map(|sample| {
        full = next(full, sample, &mut exiting);
        full
    });
    assert_eq!(states, [true, true, true, true, true, true, false]);
}

#[test]
fn fullscreen_covers_monitor_but_not_just_work_area() {
    let screen = Bounds {
        x: -1920,
        y: 0,
        width: 1920,
        height: 1080,
    };
    let client = RECT {
        left: -1920,
        top: 0,
        right: 0,
        bottom: 1080,
    };
    assert!(covers(client, screen));
    assert!(!covers(
        RECT {
            bottom: 1032,
            ..client
        },
        screen
    ));
    assert!(!covers(
        RECT {
            left: 0,
            right: 1920,
            ..client
        },
        screen
    ));
}
