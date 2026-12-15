use tauri::WebviewWindow;
use windows::Win32::{
    Foundation::{HWND, LPARAM, LRESULT, WPARAM},
    UI::{
        Shell::{DefSubclassProc, RemoveWindowSubclass, SetWindowSubclass},
        WindowsAndMessaging::*,
    },
};

// Tao는 decorations(false)인 최상위 창에도 WS_CAPTION을 남긴다.
// 아이콘 확대와 메뉴 표시로 창 영역이 넓어질 때 Windows가 제목을 다시 그리지 않게 한다.
fn popup(style: u32) -> u32 {
    (style & !WS_OVERLAPPEDWINDOW.0) | WS_POPUP.0
}

unsafe extern "system" fn frame(
    hwnd: HWND,
    message: u32,
    wp: WPARAM,
    lp: LPARAM,
    id: usize,
    _: usize,
) -> LRESULT {
    // 영역을 확장한 상태에서 활성화되면 DefWindowProc가 제목을 직접 그릴 수 있다.
    // 활성화 상태 변경은 Tao에 전달하고 비클라이언트 영역 그리기만 생략한다.
    if message == WM_NCACTIVATE {
        return DefSubclassProc(hwnd, message, wp, LPARAM(-1));
    }
    if message == WM_NCPAINT {
        return LRESULT(0);
    }
    if message == WM_STYLECHANGING && wp.0 as i32 == GWL_STYLE.0 {
        // 표시·숨김 등으로 Tao가 스타일을 다시 설정하더라도 독바에는 테두리가 없다.
        if let Some(change) = (lp.0 as *mut STYLESTRUCT).as_mut() {
            change.styleNew = popup(change.styleNew);
        }
    } else if message == WM_STYLECHANGED && wp.0 as i32 == GWL_STYLE.0 {
        #[cfg(debug_assertions)]
        if let Some(change) = (lp.0 as *const STYLESTRUCT).as_ref() {
            if change.styleNew & WS_CAPTION.0 != 0 {
                eprintln!("dock caption restored");
            }
        }
    } else if message == WM_NCDESTROY {
        let _ = RemoveWindowSubclass(hwnd, Some(frame), id);
    }
    DefSubclassProc(hwnd, message, wp, lp)
}

pub fn install(window: &WebviewWindow) -> Result<(), &'static str> {
    let dock = window.clone();
    window
        .run_on_main_thread(move || unsafe {
            let Ok(handle) = dock.hwnd() else { return };
            let hwnd = HWND(handle.0);
            let _ = SetWindowSubclass(hwnd, Some(frame), 1, 0);
            let style = GetWindowLongW(hwnd, GWL_STYLE) as u32;
            SetWindowLongW(hwnd, GWL_STYLE, popup(style) as i32);
            let _ = SetWindowPos(
                hwnd,
                None,
                0,
                0,
                0,
                0,
                SWP_NOMOVE | SWP_NOSIZE | SWP_NOACTIVATE | SWP_NOZORDER | SWP_FRAMECHANGED,
            );
        })
        .map_err(|_| "dock frame")
}
