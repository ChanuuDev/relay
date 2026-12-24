use tauri::WebviewWindow;
use windows::Win32::{
    Foundation::{HWND, LPARAM, LRESULT, WPARAM},
    Graphics::Gdi::{ExcludeClipRect, GetWindowDC, PatBlt, ReleaseDC, BLACKNESS, RGN_ERROR},
    UI::{
        Shell::{DefSubclassProc, RemoveWindowSubclass, SetWindowSubclass},
        WindowsAndMessaging::*,
    },
};

// 웹 제목 표시줄로 전환할 때 투명 창의 비트맵에 남은 기본 테두리만 지운다.
// rcWindow와 rcClient는 화면 좌표이고 창 DC의 원점은 rcWindow의 왼쪽 위다.
unsafe fn clear_border(hwnd: HWND) {
    let mut info = WINDOWINFO {
        cbSize: std::mem::size_of::<WINDOWINFO>() as u32,
        ..Default::default()
    };
    if GetWindowInfo(hwnd, &mut info).is_err() {
        return;
    }
    let dc = GetWindowDC(Some(hwnd));
    if dc.is_invalid() {
        return;
    }
    let (w, c) = (info.rcWindow, info.rcClient);
    let clip = ExcludeClipRect(
        dc,
        c.left - w.left,
        c.top - w.top,
        c.right - w.left,
        c.bottom - w.top,
    );
    if clip != RGN_ERROR {
        let _ = PatBlt(dc, 0, 0, w.right - w.left, w.bottom - w.top, BLACKNESS);
    }
    ReleaseDC(Some(hwnd), dc);
}

// Tao는 decorations(false)인 최상위 창에도 WS_CAPTION을 남긴다.
// 독바와 스택만 팝업으로 만들고 웹 제목 표시줄을 쓰는 창은 크기 조절과 시스템 메뉴를 유지한다.
fn without_caption(style: u32, popup: bool) -> u32 {
    if popup {
        (style & !WS_OVERLAPPEDWINDOW.0) | WS_POPUP.0
    } else {
        style & !WS_CAPTION.0
    }
}

unsafe extern "system" fn frame(
    hwnd: HWND,
    message: u32,
    wp: WPARAM,
    lp: LPARAM,
    id: usize,
    data: usize,
) -> LRESULT {
    let popup = data != 0;
    // WS_CAPTION을 제거해도 DefWindowProc가 포커스 전환 때 제목과 테두리를 덧그린다.
    // 활성화 변경은 Tao에 전달하되 Windows의 비클라이언트 영역 그리기는 생략한다.
    if message == WM_NCACTIVATE {
        return DefSubclassProc(hwnd, message, wp, LPARAM(-1));
    }
    if message == WM_NCPAINT {
        return LRESULT(0);
    }
    if message == WM_STYLECHANGING && wp.0 as i32 == GWL_STYLE.0 {
        // 최대화·복원 등으로 Tao가 스타일을 다시 설정해도 기본 창 버튼이 되살아나지 않게 한다.
        if let Some(change) = (lp.0 as *mut STYLESTRUCT).as_mut() {
            change.styleNew = without_caption(change.styleNew, popup);
        }
    } else if message == WM_STYLECHANGED && wp.0 as i32 == GWL_STYLE.0 {
        #[cfg(debug_assertions)]
        if let Some(change) = (lp.0 as *const STYLESTRUCT).as_ref() {
            if popup && change.styleNew & WS_CAPTION.0 != 0 {
                eprintln!("dock caption restored");
            }
        }
    } else if message == WM_NCDESTROY {
        let _ = RemoveWindowSubclass(hwnd, Some(frame), id);
    }
    DefSubclassProc(hwnd, message, wp, lp)
}

pub fn install(window: &WebviewWindow) -> Result<(), &'static str> {
    let popup = matches!(crate::role(window), "dock" | "stack");
    let target = window.clone();
    window
        .run_on_main_thread(move || unsafe {
            let Ok(handle) = target.hwnd() else { return };
            let hwnd = HWND(handle.0);
            let _ = SetWindowSubclass(hwnd, Some(frame), 1, usize::from(popup));
            let style = GetWindowLongW(hwnd, GWL_STYLE) as u32;
            SetWindowLongW(hwnd, GWL_STYLE, without_caption(style, popup) as i32);
            let _ = SetWindowPos(
                hwnd,
                None,
                0,
                0,
                0,
                0,
                SWP_NOMOVE | SWP_NOSIZE | SWP_NOACTIVATE | SWP_NOZORDER | SWP_FRAMECHANGED,
            );
            if crate::role(&target).starts_with("app-") {
                clear_border(hwnd);
            }
        })
        .map_err(|_| "window frame")
}
