use crate::{check_origin, role};
use tauri::WebviewWindow;
use windows::Win32::{Foundation::HWND, Graphics::Dwm::*, UI::Controls::MARGINS};
use windows::{
    core::{s, w, BOOL},
    Win32::{
        Foundation::HANDLE,
        System::LibraryLoader::{GetModuleHandleW, GetProcAddress},
        UI::WindowsAndMessaging::{GetPropW, SetPropW},
    },
};

pub fn eligible(label: &str) -> bool {
    label.starts_with("app-") || label == "panel"
}

// 이 모듈에서 사용하는 속성은 모두 32비트 BOOL, COLORREF 또는 열거형이다.
fn set(hwnd: HWND, key: DWMWINDOWATTRIBUTE, value: u32) -> bool {
    unsafe { DwmSetWindowAttribute(hwnd, key, (&value as *const u32).cast(), 4).is_ok() }
}

fn get(hwnd: HWND, key: DWMWINDOWATTRIBUTE) -> Option<u32> {
    let mut value = 0u32;
    unsafe {
        DwmGetWindowAttribute(hwnd, key, (&mut value as *mut u32).cast(), 4).ok()?;
    }
    Some(value)
}

// 시스템의 transient 배경은 창이 비활성화되면 단색이 된다. 창 자체에 아크릴을
// 설정하면 포커스를 조작하지 않고도 뒤쪽 창의 흐림을 유지할 수 있다.
fn accent(hwnd: HWND, dark: bool) -> bool {
    let theme = if dark { 1usize } else { 2usize };
    if unsafe { GetPropW(hwnd, w!("Relay.PersistentGlass")).0 as usize } == theme {
        return true;
    }
    #[repr(C)]
    struct Attribute {
        kind: u32,
        data: *mut u32,
        size: usize,
    }
    type Apply = unsafe extern "system" fn(HWND, *mut Attribute) -> BOOL;
    const WCA_ACCENT_POLICY: u32 = 19;
    const ACRYLIC_BLUR_BEHIND: u32 = 4;
    let tint = if dark { 0x701a1616 } else { 0x70ffffff };
    let mut policy = [ACRYLIC_BLUR_BEHIND, 0, tint, 0];
    let mut attr = Attribute {
        kind: WCA_ACCENT_POLICY,
        data: policy.as_mut_ptr(),
        size: std::mem::size_of_val(&policy),
    };
    unsafe {
        let Ok(module) = GetModuleHandleW(w!("user32.dll")) else {
            return false;
        };
        let Some(proc) = GetProcAddress(module, s!("SetWindowCompositionAttribute")) else {
            return false;
        };
        let apply: Apply = std::mem::transmute(proc);
        apply(hwnd, &mut attr).as_bool()
            && SetPropW(hwnd, w!("Relay.PersistentGlass"), Some(HANDLE(theme as _))).is_ok()
    }
}

fn persistent(hwnd: HWND) -> bool {
    unsafe { !GetPropW(hwnd, w!("Relay.PersistentGlass")).is_invalid() }
}

fn glass(hwnd: HWND) -> bool {
    persistent(hwnd)
        || get(hwnd, DWMWA_SYSTEMBACKDROP_TYPE) == Some(DWMSBT_TRANSIENTWINDOW.0 as u32)
}

pub fn initialize(window: &WebviewWindow) {
    if !eligible(role(window)) {
        return;
    }
    let Ok(handle) = window.hwnd() else { return };
    let hwnd = HWND(handle.0);
    // Windows 11 22H2 이전에는 이 속성을 지원하지 않는다. 실패 시 웹 배경을 유지한다.
    if !set(hwnd, DWMWA_SYSTEMBACKDROP_TYPE, DWMSBT_NONE.0 as u32) {
        return;
    }
    let margins = MARGINS {
        cxLeftWidth: -1,
        cxRightWidth: -1,
        cyTopHeight: -1,
        cyBottomHeight: -1,
    };
    if unsafe { DwmExtendFrameIntoClientArea(hwnd, &margins) }.is_err() {
        return;
    }
    if accent(hwnd, true) {
        return;
    }
    set(
        hwnd,
        DWMWA_SYSTEMBACKDROP_TYPE,
        DWMSBT_TRANSIENTWINDOW.0 as u32,
    );
}

#[tauri::command]
pub fn appearance(
    window: WebviewWindow,
    color: Option<String>,
    dark: Option<bool>,
) -> Result<serde_json::Value, &'static str> {
    let panel = role(&window) == "panel";
    check_origin(&window, if panel { "panel" } else { "main" })?;
    let hwnd = HWND(window.hwnd().map_err(|_| "closed")?.0);
    let acrylic = eligible(role(&window)) && glass(hwnd);
    match (color, dark) {
        (Some(color), Some(dark)) => {
            let hex = color
                .strip_prefix('#')
                .filter(|v| v.len() == 6 && v.bytes().all(|b| b.is_ascii_hexdigit()))
                .ok_or("color")?;
            let rgb = u32::from_str_radix(hex, 16).map_err(|_| "color")?;
            if acrylic && persistent(hwnd) {
                accent(hwnd, dark);
            }
            set(hwnd, DWMWA_USE_IMMERSIVE_DARK_MODE, u32::from(dark));
            // COLORREF는 0x00BBGGRR 순서다. 아크릴 창은 제목 표시줄까지 배경을 이어 쓴다.
            if !acrylic {
                set(hwnd, DWMWA_CAPTION_COLOR, rgb.swap_bytes() >> 8);
            }
            set(
                hwnd,
                DWMWA_TEXT_COLOR,
                if dark { 0xf7f5f5 } else { 0x1f1d1d },
            );
        }
        (None, None) => {}
        _ => return Err("appearance"),
    }
    Ok(
        serde_json::json!({"glass":acrylic,"persistent":persistent(hwnd),"maximized":window.is_maximized().unwrap_or(false),
        "shown":window.is_visible().unwrap_or(true) && !window.is_minimized().unwrap_or(false),
        "dark":get(hwnd,DWMWA_USE_IMMERSIVE_DARK_MODE).map(|v|v!=0),
        "caption":get(hwnd,DWMWA_CAPTION_COLOR),"text":get(hwnd,DWMWA_TEXT_COLOR)}),
    )
}

// 숨김 데스크톱에서도 실제 창의 배경 지우기 경로를 검사한다.
// 메모리 DC의 1×1 비트맵만 사용하므로 화면이나 사용자 창을 읽지 않는다.
#[cfg(debug_assertions)]
pub fn probe_erase(window: &WebviewWindow) {
    use windows::Win32::{
        Foundation::{COLORREF, WPARAM},
        Graphics::Gdi::{
            CreateBitmap, CreateCompatibleDC, DeleteDC, DeleteObject, GetPixel, SelectObject,
            SetPixel,
        },
        UI::WindowsAndMessaging::{SendMessageW, WM_ERASEBKGND},
    };
    let Ok(hwnd) = window.hwnd() else { return };
    unsafe {
        let dc = CreateCompatibleDC(None);
        if dc.is_invalid() {
            return;
        }
        let bitmap = CreateBitmap(1, 1, 1, 32, None);
        let old = SelectObject(dc, bitmap.into());
        let white = COLORREF(0xffffff);
        let seeded = SetPixel(dc, 0, 0, white) == white;
        let erased = SendMessageW(
            HWND(hwnd.0),
            WM_ERASEBKGND,
            Some(WPARAM(dc.0 as usize)),
            None,
        );
        let black = GetPixel(dc, 0, 0) == COLORREF(0);
        SelectObject(dc, old);
        let _ = DeleteObject(bitmap.into());
        let _ = DeleteDC(dc);
        if seeded && erased.0 != 0 && black {
            eprintln!("background cleared: {}", role(window));
        }
    }
}
