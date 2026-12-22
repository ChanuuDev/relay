use crate::{backdrop, check_origin, role};
use tauri::WebviewWindow;
use windows::Win32::{Foundation::HWND, Graphics::Dwm::*, UI::Controls::MARGINS};
use windows::{
    core::{s, w, BOOL},
    Win32::{
        Foundation::HANDLE,
        System::LibraryLoader::{GetModuleHandleW, GetProcAddress},
        UI::WindowsAndMessaging::{GetPropW, RemovePropW, SetPropW},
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
fn accent(hwnd: HWND, dark: Option<bool>) -> bool {
    let theme = match dark {
        Some(true) => 1usize,
        Some(false) => 2,
        None => 0,
    };
    if unsafe { GetPropW(hwnd, w!("Relay.PersistentGlass")).0 as usize } == theme {
        return true;
    }
    let tint = if theme == 1 { 0x701a1616 } else { 0x70ffffff };
    if !acrylic(hwnd, (theme != 0).then_some(tint)) {
        return false;
    }
    unsafe {
        if theme == 0 {
            RemovePropW(hwnd, w!("Relay.PersistentGlass")).is_ok()
        } else {
            SetPropW(hwnd, w!("Relay.PersistentGlass"), Some(HANDLE(theme as _))).is_ok()
        }
    }
}

/// 물들임 색(0xAABBGGRR)의 아크릴을 창에 걸거나, None이면 걷는다.
fn acrylic(hwnd: HWND, tint: Option<u32>) -> bool {
    #[repr(C)]
    struct Attribute {
        kind: u32,
        data: *mut u32,
        size: usize,
    }
    type Apply = unsafe extern "system" fn(HWND, *mut Attribute) -> BOOL;
    const WCA_ACCENT_POLICY: u32 = 19;
    const ACRYLIC_BLUR_BEHIND: u32 = 4;
    let mut policy = tint.map_or([0; 4], |tint| [ACRYLIC_BLUR_BEHIND, 0, tint, 0]);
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
    }
}

/// 앱 창과 같은 효과를 정한 색으로 건다. 이 PC가 뒤 배경을 실제로 그리는지 볼 때 쓴다(backdrop.rs).
pub fn tint(hwnd: HWND, [r, g, b]: [u8; 3]) -> bool {
    extend(hwnd);
    acrylic(hwnd, Some(u32::from_le_bytes([r, g, b, 0x70])))
}

/// 효과를 창 안쪽 전체로 넓힌다.
fn extend(hwnd: HWND) {
    let margins = MARGINS {
        cxLeftWidth: -1,
        cxRightWidth: -1,
        cyTopHeight: -1,
        cyBottomHeight: -1,
    };
    let _ = unsafe { DwmExtendFrameIntoClientArea(hwnd, &margins) };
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
    // 웹 제목 표시줄로 전환하면서 창 스타일이 바뀌면, 이전에 적용한 테마가
    // 같더라도 새 프레임에 효과를 다시 설정한다.
    let system = !persistent(hwnd) && glass(hwnd);
    let dark = get(hwnd, DWMWA_USE_IMMERSIVE_DARK_MODE).map_or(true, |v| v != 0);
    // 프레임을 바꿀 때 단색 아크릴이 남지 않도록 속성을 지우기 전에 효과도 걷는다.
    accent(hwnd, None);
    set(hwnd, DWMWA_SYSTEMBACKDROP_TYPE, DWMSBT_NONE.0 as u32);
    extend(hwnd);
    switch_glass(hwnd, dark, system);
}

// 기존 효과가 성공을 반환해도 실제 화면은 단색일 수 있다. 호환 모드는
// 두 효과를 겹치지 않고 Windows가 직접 그리는 배경으로 전환한다.
fn switch_glass(hwnd: HWND, dark: bool, system: bool) {
    let transient = DWMSBT_TRANSIENTWINDOW.0 as u32;
    let current = get(hwnd, DWMWA_SYSTEMBACKDROP_TYPE);
    // Tauri가 이미 투명하게 만든 창이다. 단색을 그리는 두 배경을 모두 끄면
    // Windows가 WebView의 반투명 영역을 바로 뒤에 있는 창과 합성한다.
    if backdrop::unavailable() {
        accent(hwnd, None);
        if current == Some(transient) {
            set(hwnd, DWMWA_SYSTEMBACKDROP_TYPE, DWMSBT_NONE.0 as u32);
        }
        return;
    }
    if system && current.is_some() {
        if !persistent(hwnd) && current == Some(transient) {
            return;
        }
        if accent(hwnd, None)
            && set(hwnd, DWMWA_SYSTEMBACKDROP_TYPE, transient)
            && get(hwnd, DWMWA_SYSTEMBACKDROP_TYPE) == Some(transient)
        {
            return;
        }
    }
    if current == Some(transient) {
        set(hwnd, DWMWA_SYSTEMBACKDROP_TYPE, DWMSBT_NONE.0 as u32);
    }
    if !accent(hwnd, Some(dark)) && current.is_some() {
        set(hwnd, DWMWA_SYSTEMBACKDROP_TYPE, transient);
    }
}

#[tauri::command]
pub fn appearance(
    window: WebviewWindow,
    color: Option<String>,
    dark: Option<bool>,
    system: Option<bool>,
) -> Result<serde_json::Value, &'static str> {
    let panel = role(&window) == "panel";
    check_origin(&window, if panel { "panel" } else { "main" })?;
    let hwnd = HWND(window.hwnd().map_err(|_| "closed")?.0);
    let eligible = eligible(role(&window));
    match (color, dark) {
        (Some(color), Some(dark)) => {
            let hex = color
                .strip_prefix('#')
                .filter(|v| v.len() == 6 && v.bytes().all(|b| b.is_ascii_hexdigit()))
                .ok_or("color")?;
            let rgb = u32::from_str_radix(hex, 16).map_err(|_| "color")?;
            set(hwnd, DWMWA_USE_IMMERSIVE_DARK_MODE, u32::from(dark));
            if eligible {
                switch_glass(hwnd, dark, system.unwrap_or(false));
            }
            // COLORREF는 0x00BBGGRR 순서다. 아크릴 창은 제목 표시줄까지 배경을 이어 쓴다.
            if !eligible || !glass(hwnd) {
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
    let blurred = eligible && glass(hwnd);
    Ok(
        serde_json::json!({"glass":blurred,"clear":eligible && !blurred,"persistent":persistent(hwnd),"maximized":window.is_maximized().unwrap_or(false),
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
