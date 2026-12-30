use crate::{pins::Shelf, windows::Windows, Trial};
use serde_json::{Map, Value};
use sha2::{Digest, Sha256};
use std::sync::atomic::{AtomicBool, Ordering};
use tauri::{AppHandle, Manager, PhysicalPosition, PhysicalSize, WebviewWindow};
use windows::{
    core::HSTRING,
    Win32::Graphics::Gdi::{EnumDisplayDevicesW, DISPLAY_DEVICEW},
};

// 창 프로시저와 핀 변경 경로에서는 표시 영역 갱신만 예약한다.
static PENDING: AtomicBool = AtomicBool::new(false);
pub fn request() {
    PENDING.store(true, Ordering::Release);
}
pub fn pending() -> bool {
    PENDING.swap(false, Ordering::AcqRel)
}

pub fn migrate_index(app: &AppHandle) {
    let state = app.state::<Windows>();
    let id = state
        .preferences
        .lock()
        .unwrap()
        .dock
        .get("displayId")
        .and_then(Value::as_u64);
    let Some(index) = id.filter(|id| *id < 64) else {
        return;
    };
    let list = displays(app);
    if let Some(m) = list.get(index as usize) {
        let mut prefs = state.preferences.lock().unwrap();
        if prefs.dock.get("displayId").and_then(Value::as_u64) == Some(index) {
            prefs.dock.insert("displayId".into(), Value::from(m.id));
            let _ = state.store(&prefs);
        }
    }
}

#[derive(Clone, Copy, Debug, PartialEq)]
pub struct Bounds {
    pub x: i32,
    pub y: i32,
    pub width: u32,
    pub height: u32,
}

pub struct Display {
    pub id: u64,
    pub name: String,
    pub primary: bool,
    pub screen: Bounds,
    work: Bounds,
    scale: f64,
}

// 순서에 의존하던 0~63과 구분하고 JS에서 정밀도를 잃지 않도록 49비트만 쓴다.
fn display_id(name: &str) -> u64 {
    const EDD_GET_DEVICE_INTERFACE_NAME: u32 = 1;
    let mut device = DISPLAY_DEVICEW {
        cb: std::mem::size_of::<DISPLAY_DEVICEW>() as u32,
        ..Default::default()
    };
    let found = unsafe {
        EnumDisplayDevicesW(
            &HSTRING::from(name),
            0,
            &mut device,
            EDD_GET_DEVICE_INTERFACE_NAME,
        )
    }
    .as_bool();
    let key = if found && device.DeviceID[0] != 0 {
        String::from_utf16_lossy(
            device
                .DeviceID
                .split(|c| *c == 0)
                .next()
                .unwrap_or_default(),
        )
    } else {
        name.to_owned()
    };
    let hash = Sha256::digest(key.as_bytes());
    hash[..6].iter().fold(1u64, |n, b| (n << 8) | u64::from(*b))
}

pub fn displays(app: &AppHandle) -> Vec<Display> {
    let primary = app.primary_monitor().ok().flatten();
    let mut list = Vec::new();
    for (index, m) in app
        .available_monitors()
        .unwrap_or_default()
        .into_iter()
        .enumerate()
    {
        let work = m.work_area();
        let name = m
            .name()
            .cloned()
            .unwrap_or_else(|| format!("모니터 {}", index + 1));
        list.push(Display {
            id: display_id(&name),
            name,
            primary: primary
                .as_ref()
                .is_some_and(|p| p.position() == m.position()),
            screen: Bounds {
                x: m.position().x,
                y: m.position().y,
                width: m.size().width,
                height: m.size().height,
            },
            work: Bounds {
                x: work.position.x,
                y: work.position.y,
                width: work.size.width,
                height: work.size.height,
            },
            scale: m.scale_factor(),
        });
    }
    #[cfg(debug_assertions)]
    if std::env::var_os("RELAY_TRIAL_DISPLAYS").is_some()
        && !app.state::<Trial>().live
        && std::fs::read(app.state::<Trial>().data.join("test-display")).is_ok_and(|s| s == b"on")
    {
        let work = Bounds {
            x: 100,
            y: 50,
            width: 900,
            height: 500,
        };
        list.push(Display {
            id: 77,
            name: "Test".into(),
            primary: false,
            screen: work,
            work,
            scale: 1.,
        });
    }
    list
}

pub fn selected(list: &[Display], dock: &Map<String, Value>) -> Option<u64> {
    let id = dock.get("displayId")?.as_u64()?;
    if id < 64 {
        list.get(id as usize).map(|item| item.id)
    } else {
        Some(id)
    }
}

// 논리 크기를 구한 후 물리 좌표로 한 번만 변환한다.
fn bounds(area: Bounds, count: f64, scale: f64, dock: &Map<String, Value>) -> Bounds {
    let num = |key: &str, default: f64| dock.get(key).and_then(Value::as_f64).unwrap_or(default);
    let side = dock.get("side").and_then(Value::as_str).unwrap_or("bottom");
    let vertical = matches!(side, "left" | "right");
    let size = num("size", 48.).clamp(32., 64.);
    let icon = (size * num("magnify", 167.).clamp(100., 200.) / 100.).round();
    let pitch = size + 12.;
    let long = pitch * (count + 1.) + 100. + ((icon - size) * 150. / pitch).round();
    let thick =
        num("gap", 12.).clamp(0., 32.) + 7. + icon + if vertical { 190. } else { 34. } + 15.;
    let (w, h) = if vertical {
        (thick, long)
    } else {
        (long, thick)
    };
    let width = area.width.min((w * scale).round() as u32);
    let height = area.height.min((h * scale).round() as u32);
    let along = |room: u32| match dock.get("align").and_then(Value::as_str) {
        Some("start") => 0,
        Some("end") => room,
        _ => room.div_ceil(2),
    };
    let dx = area.width - width;
    let dy = area.height - height;
    Bounds {
        x: area.x
            + match side {
                "left" => 0,
                "right" => dx,
                _ => along(dx),
            } as i32,
        y: area.y
            + match side {
                "top" => 0,
                "bottom" => dy,
                _ => along(dy),
            } as i32,
        width,
        height,
    }
}

pub fn zoom(w: &WebviewWindow, dpr: f64) {
    let os = w.scale_factor().unwrap_or(1.);
    let zoom = super::scale(dpr, os) / os;
    let runtime = w.state::<Trial>().runtime();
    let mut load = runtime.dock_load.lock().unwrap();
    if (load.zoom - zoom).abs() > 0.001 {
        load.zoom = zoom;
        request();
    }
}

pub fn place(w: &WebviewWindow, dock: &Map<String, Value>) -> Result<(), &'static str> {
    let app = w.app_handle();
    let list = displays(app);
    let id = selected(&list, dock);
    let target = list
        .iter()
        .find(|m| Some(m.id) == id)
        .or_else(|| list.iter().find(|m| m.primary))
        .or_else(|| list.first())
        .ok_or("monitor")?;
    let apps = app.state::<Windows>().apps();
    let hidden = dock
        .get("hidden")
        .and_then(Value::as_array)
        .map(Vec::as_slice)
        .unwrap_or_default();
    let count = app.state::<Shelf>().dock_count(&apps, hidden);
    let runtime = app.state::<Trial>().runtime();
    let zoom = runtime.dock_load.lock().unwrap().zoom;
    let b = bounds(target.work, count, target.scale * zoom, dock);
    let pos = PhysicalPosition::new(b.x, b.y);
    let size = PhysicalSize::new(b.width, b.height);
    for _ in 0..2 {
        if w.outer_position().ok() == Some(pos) && w.outer_size().ok() == Some(size) {
            break;
        }
        w.set_position(pos).map_err(|_| "position")?;
        w.set_size(size).map_err(|_| "size")?;
    }
    runtime.dock_load.lock().unwrap().display = Some(target.screen);
    let top = dock.get("alwaysOnTop") != Some(&Value::Bool(false));
    let away = &app.state::<Windows>().full_screen;
    // 처음 배치하거나 모니터가 바뀌어도 다음 감시 주기까지 전체 화면을 덮지 않는다.
    if top && super::fullscreen::detect(Some(target.screen)) == Some(true) {
        away.store(true, Ordering::Release);
    }
    w.set_always_on_top(top && !away.load(Ordering::Acquire))
        .map_err(|_| "top")?;
    Ok(())
}

pub fn at_edge(
    p: PhysicalPosition<f64>,
    pos: PhysicalPosition<i32>,
    size: PhysicalSize<u32>,
    screen: Bounds,
    side: Option<&str>,
    called: bool,
    full_edge: bool,
) -> bool {
    let (x, y) = (p.x - screen.x as f64, p.y - screen.y as f64);
    let (w, h) = (screen.width as f64, screen.height as f64);
    if !(0.0..w).contains(&x) || !(0.0..h).contains(&y) {
        return false;
    }
    let (left, top) = ((pos.x - screen.x) as f64, (pos.y - screen.y) as f64);
    let right = left + size.width as f64;
    let bottom = top + size.height as f64;
    let (along, distance, gap) = match side {
        Some("left") => ((top..bottom).contains(&y), x, left),
        Some("right") => ((top..bottom).contains(&y), w - x - 1., w - right),
        Some("top") => ((left..right).contains(&x), y, top),
        _ => ((left..right).contains(&x), h - y - 1., h - bottom),
    };
    (along || full_edge) && (distance <= 1. || (called && distance <= gap + 4.))
}

#[test]
fn full_edge_only_extends_along_the_selected_screen_side() {
    let screen = Bounds {
        x: -1920,
        y: 0,
        width: 1920,
        height: 1080,
    };
    for (side, x, y, dx, dy) in [
        ("top", -1900., 0., 0., 1.),
        ("left", -1920., 10., 1., 0.),
        ("right", -1., 10., -1., 0.),
        ("bottom", -20., 1079., 0., -1.),
    ] {
        let at = |d, full| {
            at_edge(
                PhysicalPosition::new(x + dx * d, y + dy * d),
                PhysicalPosition::new(-1880, 40),
                PhysicalSize::new(1840, 1000),
                screen,
                Some(side),
                false,
                full,
            )
        };
        assert!(!at(0., false));
        assert!(at(0., true));
        assert!(!at(2., true));
        assert!(!at(-1., true));
    }
}

#[test]
fn edges_do_not_leak_to_neighboring_displays() {
    let screen = Bounds {
        x: 0,
        y: 0,
        width: 1920,
        height: 1080,
    };
    let edge = |side, x, y, called| {
        at_edge(
            PhysicalPosition::new(x, y),
            PhysicalPosition::new(40, 40),
            PhysicalSize::new(1840, 1000),
            screen,
            Some(side),
            called,
            false,
        )
    };
    for (side, x, y, dx, dy) in [
        ("top", 400., 0., 0., 1.),
        ("left", 0., 400., 1., 0.),
        ("right", 1919., 400., -1., 0.),
        ("bottom", 400., 1079., 0., -1.),
    ] {
        let at = |d, called| edge(side, x + dx * d, y + dy * d, called);
        assert!(!at(-1., true));
        assert!(at(1., false));
        assert!(!at(2., false));
        assert!(at(44., true));
        assert!(!at(45., true));
    }
}

#[test]
fn negative_screen_and_taskbar() {
    let screen = Bounds {
        x: -1920,
        y: 0,
        width: 1920,
        height: 1080,
    };
    let b = bounds(
        Bounds {
            height: 1040,
            ..screen
        },
        13.,
        1.25,
        &Map::new(),
    );
    assert_eq!(
        b,
        Bounds {
            x: -1597,
            y: 855,
            width: 1275,
            height: 185
        }
    );
    let edge = |x, y, called| {
        at_edge(
            PhysicalPosition::new(x, y),
            PhysicalPosition::new(b.x, b.y),
            PhysicalSize::new(b.width, b.height),
            screen,
            None,
            called,
            false,
        )
    };
    assert!(edge(-900., 1078., false));
    assert!(!edge(-900., 1077., false));
    assert!(edge(-900., 1077., true));
    assert!(edge(-900., 1035., true));
    assert!(!edge(-900., 1034., true));
    assert!(!edge(-900., 1080., true));
    assert!(!edge(-322., 1078., true));
}
