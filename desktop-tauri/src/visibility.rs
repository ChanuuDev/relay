use std::cell::Cell;
use tauri::WebviewWindow;
use webview2_com::Microsoft::Web::WebView2::Win32::ICoreWebView2Controller;
use windows::Win32::{
    Foundation::{HWND, LPARAM, LRESULT, WPARAM},
    UI::{
        Shell::{DefSubclassProc, RemoveWindowSubclass, SetWindowSubclass},
        WindowsAndMessaging::*,
    },
};

// WebView2는 부모 창이 숨거나 최소화된 것을 스스로 알지 못한다. 그대로 두면 트레이에 있는
// 동안에도 화면을 초당 60번 그린다. 창의 표시 상태를 컨트롤러에 옮겨 그리기와 애니메이션만
// 멈춘다. 스크립트와 통신은 계속 돌고, 페이지는 visibilitychange로 같은 상태를 안다.
struct Page {
    view: ICoreWebView2Controller,
    drawn: Cell<Option<bool>>,
}

impl Page {
    fn draw(&self, on: bool) {
        if self.drawn.replace(Some(on)) != Some(on)
            && unsafe { self.view.SetIsVisible(on) }.is_err()
        {
            // 다음 창 메시지에서 다시 맞춘다.
            self.drawn.set(None);
        }
    }

    fn follow(&self, hwnd: HWND) {
        self.draw(unsafe { IsWindowVisible(hwnd).as_bool() && !IsIconic(hwnd).as_bool() });
    }
}

unsafe extern "system" fn watch(
    hwnd: HWND,
    message: u32,
    wp: WPARAM,
    lp: LPARAM,
    id: usize,
    data: usize,
) -> LRESULT {
    let page = data as *mut Page;
    match message {
        // 나타나기 직전에 먼저 켜서 빈 창이 스치지 않게 한다.
        WM_SHOWWINDOW if wp.0 != 0 && !IsIconic(hwnd).as_bool() => (*page).draw(true),
        // 숨김·최소화·복원은 모두 이 메시지로 끝나고, 이때 창의 상태는 이미 바뀌어 있다.
        WM_WINDOWPOSCHANGED => (*page).follow(hwnd),
        WM_NCDESTROY => {
            let _ = RemoveWindowSubclass(hwnd, Some(watch), id);
            drop(Box::from_raw(page));
        }
        _ => {}
    }
    DefSubclassProc(hwnd, message, wp, lp)
}

/// 창이 숨거나 최소화된 동안 그 창의 화면을 그리지 않는다.
/// 독바는 숨은 채로도 답과 작업의 알림을 맡으므로 잇지 않는다.
pub fn follow(window: &WebviewWindow) -> tauri::Result<()> {
    let hwnd = window.hwnd()?.0 as usize;
    window.with_webview(move |view| {
        let hwnd = HWND(hwnd as _);
        let page = Page {
            view: view.controller(),
            drawn: Cell::new(None),
        };
        page.follow(hwnd);
        let data = Box::into_raw(Box::new(page));
        unsafe {
            if !SetWindowSubclass(hwnd, Some(watch), 2, data as usize).as_bool() {
                // 뒤따르지 못하면 멈춘 채 남지 않게 늘 그리는 쪽으로 돌린다.
                Box::from_raw(data).draw(true);
            }
        }
    })
}
