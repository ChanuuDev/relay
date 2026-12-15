mod frame;
pub use frame::install as install_frame;
pub mod layout;
mod recovery;
pub use recovery::{ensure, tick, Load};
use serde::Deserialize;
use serde_json::Value;
use tauri::WebviewWindow;
use windows::Win32::Graphics::Gdi::{
    CombineRgn, CreateRectRgn, DeleteObject, SetWindowRgn, RGN_ERROR, RGN_OR,
};

#[derive(Deserialize)]
struct Rect {
    x: f64,
    y: f64,
    width: f64,
    height: f64,
}

fn scale(dpr: f64, os: f64) -> f64 {
    if (0.5..=3.).contains(&(dpr / os)) {
        dpr
    } else {
        os
    }
}

// desktop/src/main/dock-layout.ts의 dockShape와 같은 순서로 두 영역만 자른다.
fn physical(rects: &[Value], scale: f64, width: i32, height: i32) -> Vec<[i32; 4]> {
    rects
        .iter()
        .take(2)
        .filter_map(|item| {
            let r = serde_json::from_value::<Rect>(item.clone()).ok()?;
            let left = ((r.x * scale).floor() as i32).max(0);
            let top = ((r.y * scale).floor() as i32).max(0);
            let right = (((r.x + r.width) * scale).ceil() as i32).min(width);
            let bottom = (((r.y + r.height) * scale).ceil() as i32).min(height);
            (right > left && bottom > top).then_some([left, top, right, bottom])
        })
        .collect()
}

pub fn shape(window: &WebviewWindow, rects: &[Value], dpr: f64) -> Result<(), &'static str> {
    let size = window.inner_size().map_err(|_| "closed")?;
    let scale = scale(dpr, window.scale_factor().map_err(|_| "closed")?);
    let clipped = physical(rects, scale, size.width as i32, size.height as i32);
    if clipped.is_empty() {
        return Ok(());
    }
    let hwnd = window.hwnd().map_err(|_| "closed")?;
    // 성공하면 영역 소유권이 Windows로 넘어간다.
    unsafe {
        let region = CreateRectRgn(0, 0, 0, 0);
        if region.is_invalid() {
            return Err("region");
        }
        for [left, top, right, bottom] in clipped {
            let part = CreateRectRgn(left, top, right, bottom);
            let invalid = part.is_invalid();
            let failed =
                invalid || CombineRgn(Some(region), Some(region), Some(part), RGN_OR) == RGN_ERROR;
            if !invalid {
                let _ = DeleteObject(part.into());
            }
            if failed {
                let _ = DeleteObject(region.into());
                return Err("region");
            }
        }
        if SetWindowRgn(hwnd, Some(region), true) == 0 {
            let _ = DeleteObject(region.into());
            return Err("shape");
        }
    }
    Ok(())
}

#[test]
fn zoom_and_clipping() {
    use serde_json::json;
    assert_eq!(
        [0.49, 0.5, 3., 3.01].map(|z| scale(z, 1.)),
        [1., 0.5, 3., 1.]
    );
    assert_eq!(scale(1.875, 1.5), 1.875);
    let input = [
        json!({"x":-1.1,"y":2.3,"width":12,"height":5}),
        json!({"x":200,"y":0,"width":10,"height":5}),
        json!({"x":10,"y":0,"width":10,"height":5}),
    ];
    assert_eq!(physical(&input, 1.25, 100, 100), vec![[0, 2, 14, 10]]);
    assert!(physical(&[], 1., 100, 100).is_empty());
}
