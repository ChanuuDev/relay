//! Windows가 창 뒤를 흐려 주지 않는 PC의 대체 배경.
//!
//! 절전·그래픽 드라이버·원격 연결 같은 사정이 있으면 DWM은 아크릴을 받아들이고도 물들임 색 한 가지로만 칠한다. API는
//! 성공을 돌려주므로 실제 화면을 읽어야 안다. 그런 PC에서는 화면(bridge.js)이 그 PC의 바탕화면을 창 자리에 맞춰 흐리게 깐다.
use crate::{appearance, check_origin, role};
use base64::Engine;
use serde_json::{json, Value};
use std::{
    os::windows::ffi::OsStrExt,
    path::{Path, PathBuf},
    sync::{
        atomic::{AtomicBool, Ordering},
        Arc, Mutex,
    },
    thread,
    time::{Duration, Instant},
};
use tauri::{WebviewWindow, WindowEvent};
use windows::{
    core::{w, PCWSTR, PWSTR},
    Win32::{
        Foundation::{COLORREF, GENERIC_READ, HWND, LPARAM, LRESULT, POINT, RECT, WPARAM},
        Graphics::{
            Gdi::{
                ClientToScreen, GetDC, GetMonitorInfoW, GetPixel, GetStockObject, MonitorFromPoint,
                MonitorFromRect, ReleaseDC, BLACK_BRUSH, CLR_INVALID, HBRUSH, MONITORINFO,
                MONITOR_DEFAULTTONEAREST, MONITOR_DEFAULTTOPRIMARY,
            },
            Imaging::*,
        },
        System::{
            Com::{
                CoCreateInstance, CoInitializeEx, CoTaskMemFree, CoUninitialize, CLSCTX_ALL,
                CLSCTX_INPROC_SERVER, COINIT_APARTMENTTHREADED,
            },
            LibraryLoader::GetModuleHandleW,
        },
        UI::{Shell::*, WindowsAndMessaging::*},
    },
};

/// 이 PC가 뒤 배경을 그리지 않는 것으로 확인됐는가. 창을 옮길 때마다 자리를 알릴지 정한다.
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

/// 창 안쪽 왼쪽 위의 화면 좌표(물리 픽셀). 최소화한 창은 자리가 없다.
fn origin(hwnd: HWND) -> Option<(i32, i32)> {
    let mut point = POINT::default();
    unsafe {
        if IsIconic(hwnd).as_bool() || !ClientToScreen(hwnd, &mut point).as_bool() {
            return None;
        }
    }
    Some((point.x, point.y))
}

/// 창을 옮기면 배경이 화면에 붙어 있도록 자리를 알린다. 옮기는 동안 몰려오는 이벤트는 묶고, 마지막 자리는 늘 보낸다.
pub fn follow(window: &WebviewWindow) {
    if !appearance::eligible(role(window)) {
        return;
    }
    let waiting = Arc::new(AtomicBool::new(false));
    let page = window.clone();
    window.on_window_event(move |event| {
        if !matches!(event, WindowEvent::Moved(_) | WindowEvent::Resized(_))
            || !REFUSED.load(Ordering::Acquire)
            || waiting.swap(true, Ordering::AcqRel)
        {
            return;
        }
        let Ok(handle) = page.hwnd() else { return };
        let (page, waiting, hwnd) = (page.clone(), waiting.clone(), handle.0 as usize);
        thread::spawn(move || {
            thread::sleep(Duration::from_millis(8));
            waiting.store(false, Ordering::Release);
            if let Some((x, y)) = origin(HWND(hwnd as _)) {
                let _ = page.eval(format!(
                    "dispatchEvent(new CustomEvent('relay:backdrop-move',{{detail:[{x},{y}]}}))"
                ));
            }
        });
    });
}

/// 화면이 그릴 배경. key가 지금 바탕화면과 같으면 그림은 다시 만들지 않고 자리만 돌려준다.
#[tauri::command(async)]
pub fn backdrop(window: WebviewWindow, key: Option<String>) -> Result<Value, &'static str> {
    let panel = role(&window) == "panel";
    check_origin(&window, if panel { "panel" } else { "main" })?;
    if !appearance::eligible(role(&window)) {
        return Err("denied");
    }
    if !refused() {
        return Ok(json!({"refused":false}));
    }
    let hwnd = window.hwnd().map_err(|_| "closed")?.0 as usize;
    let place = origin(HWND(hwnd as _));
    let (now, screens) = thread::spawn(move || read(key.as_deref()))
        .join()
        .map_err(|_| "wallpaper")?
        .ok_or("wallpaper")?;
    Ok(
        json!({"refused":true,"key":now,"x":place.map(|p|p.0),"y":place.map(|p|p.1),"screens":screens}),
    )
}

/// 모니터 하나에 놓인 바탕화면.
struct Screen {
    area: RECT,
    file: Option<PathBuf>,
}

fn read(key: Option<&str>) -> Option<(String, Option<Vec<Value>>)> {
    if unsafe { CoInitializeEx(None, COINIT_APARTMENTTHREADED) }.is_err() {
        return None;
    }
    let result = unsafe { compose(key) };
    unsafe { CoUninitialize() };
    result
}

unsafe fn text(value: PWSTR) -> Option<String> {
    let text = value.to_string().ok();
    CoTaskMemFree(Some(value.0 as _));
    text.filter(|v| !v.is_empty())
}

unsafe fn compose(key: Option<&str>) -> Option<(String, Option<Vec<Value>>)> {
    let desktop: IDesktopWallpaper = CoCreateInstance(&DesktopWallpaper, None, CLSCTX_ALL).ok()?;
    let position = desktop.GetPosition().unwrap_or(DWPOS_FILL);
    let color = rgb(desktop.GetBackgroundColor().unwrap_or_default());
    let mut screens = Vec::new();
    for index in 0..desktop.GetMonitorDevicePathCount().ok()? {
        let Some(id) = desktop
            .GetMonitorDevicePathAt(index)
            .ok()
            .and_then(|v| text(v))
        else {
            continue;
        };
        let id: Vec<u16> = id.encode_utf16().chain([0]).collect();
        let id = PCWSTR(id.as_ptr());
        // 지금 꺼져 있는 모니터는 자리가 없다.
        let Ok(rect) = desktop.GetMonitorRECT(id) else {
            continue;
        };
        let mut info = MONITORINFO {
            cbSize: std::mem::size_of::<MONITORINFO>() as _,
            ..Default::default()
        };
        let monitor = MonitorFromRect(&rect, MONITOR_DEFAULTTONEAREST);
        if rect.right <= rect.left || !GetMonitorInfoW(monitor, &mut info).as_bool() {
            continue;
        }
        let file = desktop.GetWallpaper(id).ok().and_then(|v| text(v));
        screens.push(Screen {
            area: info.rcMonitor,
            file: file
                .map(PathBuf::from)
                .filter(|v| v.is_file())
                .or_else(transcoded),
        });
    }
    if screens.is_empty() {
        return None;
    }
    let now = signature(&screens, position.0, color);
    if key == Some(now.as_str()) {
        return Some((now, None));
    }
    let whole = screens
        .iter()
        .map(|s| s.area)
        .reduce(|a, b| RECT {
            left: a.left.min(b.left),
            top: a.top.min(b.top),
            right: a.right.max(b.right),
            bottom: a.bottom.max(b.bottom),
        })
        .unwrap();
    let factory: Option<IWICImagingFactory> =
        CoCreateInstance(&CLSID_WICImagingFactory, None, CLSCTX_INPROC_SERVER).ok();
    let images = screens
        .iter()
        .filter_map(|screen| {
            let mut canvas = Canvas::new(screen.area, color);
            if let Some((factory, file)) = factory.as_ref().zip(screen.file.as_deref()) {
                // 읽지 못하는 그림이면 배경색만 남는다.
                let _ = canvas.paint(factory, file, position, whole);
            }
            canvas.blur();
            let RECT { left, top, right, bottom } = screen.area;
            Some(json!({"x":left,"y":top,"width":right-left,"height":bottom-top,"image":canvas.png()?}))
        })
        .collect();
    Some((now, Some(images)))
}

/// 회사 정책이나 테마가 원본을 치운 PC에도 Windows가 실제로 그리는 사본은 남아 있다.
fn transcoded() -> Option<PathBuf> {
    let file = PathBuf::from(std::env::var_os("APPDATA")?)
        .join("Microsoft/Windows/Themes/TranscodedWallpaper");
    file.is_file().then_some(file)
}

fn signature(screens: &[Screen], position: i32, color: [u8; 3]) -> String {
    use sha2::{Digest, Sha256};
    let mut hash = Sha256::new();
    hash.update(format!("{position}{color:?}"));
    for Screen { area, file } in screens {
        let changed = file
            .as_ref()
            .and_then(|v| v.metadata().ok()?.modified().ok());
        hash.update(format!("{area:?}{file:?}{changed:?}"));
    }
    hash.finalize()[..12]
        .iter()
        .map(|b| format!("{b:02x}"))
        .collect()
}

/// 흐리게 볼 그림이라 작게 그리고 화면이 늘려 쓴다.
const WIDTH: f64 = 256.;
struct Canvas {
    area: RECT,
    scale: f64,
    width: usize,
    height: usize,
    pixels: Vec<[u8; 3]>,
}

/// 바탕화면의 맞춤 방식대로 그림이 놓이는 자리(화면 좌표의 왼쪽·위·너비·높이).
fn placed(
    size: (f64, f64),
    area: RECT,
    whole: RECT,
    position: DESKTOP_WALLPAPER_POSITION,
) -> (f64, f64, f64, f64) {
    let area = if position == DWPOS_SPAN { whole } else { area };
    let (left, top) = (area.left as f64, area.top as f64);
    let (width, height) = (
        (area.right - area.left) as f64,
        (area.bottom - area.top) as f64,
    );
    let (x, y) = (width / size.0, height / size.1);
    let (w, h) = match position {
        DWPOS_TILE => return (left, top, size.0, size.1),
        DWPOS_STRETCH => (width, height),
        DWPOS_CENTER => size,
        DWPOS_FIT => (size.0 * x.min(y), size.1 * x.min(y)),
        _ => (size.0 * x.max(y), size.1 * x.max(y)),
    };
    (left + (width - w) / 2., top + (height - h) / 2., w, h)
}

impl Canvas {
    fn new(area: RECT, color: [u8; 3]) -> Self {
        let scale = WIDTH / (area.right - area.left).max(1) as f64;
        let height = ((area.bottom - area.top) as f64 * scale).round().max(1.) as usize;
        let width = WIDTH as usize;
        Self {
            area,
            scale,
            width,
            height,
            pixels: vec![color; width * height],
        }
    }

    unsafe fn paint(
        &mut self,
        factory: &IWICImagingFactory,
        file: &Path,
        position: DESKTOP_WALLPAPER_POSITION,
        whole: RECT,
    ) -> windows::core::Result<()> {
        let name: Vec<u16> = file.as_os_str().encode_wide().chain([0]).collect();
        let frame = factory
            .CreateDecoderFromFilename(
                PCWSTR(name.as_ptr()),
                None,
                GENERIC_READ,
                WICDecodeMetadataCacheOnDemand,
            )?
            .GetFrame(0)?;
        let (mut width, mut height) = (0, 0);
        frame.GetSize(&mut width, &mut height)?;
        if width == 0 || height == 0 {
            return Ok(());
        }
        let (left, top, w, h) = placed((width as f64, height as f64), self.area, whole, position);
        let size = |v: f64| (v * self.scale).round().max(1.);
        let (w, h) = (size(w), size(h));
        // 비율이 극단적인 그림은 배경색으로 둔다.
        if w * h > 4_000_000. {
            return Ok(());
        }
        let (w, h) = (w as usize, h as usize);
        let scaler = factory.CreateBitmapScaler()?;
        scaler.Initialize(&frame, w as u32, h as u32, WICBitmapInterpolationModeFant)?;
        let converter = factory.CreateFormatConverter()?;
        converter.Initialize(
            &scaler,
            &GUID_WICPixelFormat24bppRGB,
            WICBitmapDitherTypeNone,
            None,
            0.,
            WICBitmapPaletteTypeCustom,
        )?;
        let mut data = vec![0; w * h * 3];
        converter.CopyPixels(std::ptr::null(), (w * 3) as u32, &mut data)?;
        let x = ((left - self.area.left as f64) * self.scale).round() as isize;
        let y = ((top - self.area.top as f64) * self.scale).round() as isize;
        let tile = position == DWPOS_TILE;
        let at = |to: usize, from: isize, size: usize| {
            let at = to as isize - from;
            if tile {
                Some(at.rem_euclid(size as isize) as usize)
            } else {
                usize::try_from(at).ok().filter(|v| *v < size)
            }
        };
        for row in 0..self.height {
            let Some(from) = at(row, y, h) else { continue };
            for column in 0..self.width {
                if let Some(column_from) = at(column, x, w) {
                    let start = (from * w + column_from) * 3;
                    self.pixels[row * self.width + column].copy_from_slice(&data[start..start + 3]);
                }
            }
        }
        Ok(())
    }

    /// 상자 흐림을 세 번 겹쳐 아크릴과 비슷한 부드러움을 낸다.
    fn blur(&mut self) {
        const RADIUS: isize = 4;
        let (width, height) = (self.width, self.height);
        let mut pass = |step: usize, length: usize, starts: Vec<usize>| {
            let mut line = vec![[0u8; 3]; length];
            for start in starts {
                for (at, value) in line.iter_mut().enumerate() {
                    *value = self.pixels[start + at * step];
                }
                for at in 0..length as isize {
                    let mut sum = [0u32; 3];
                    for near in at - RADIUS..=at + RADIUS {
                        let value = line[near.clamp(0, length as isize - 1) as usize];
                        for (total, part) in sum.iter_mut().zip(value) {
                            *total += part as u32;
                        }
                    }
                    self.pixels[start + at as usize * step] =
                        sum.map(|v| (v / (RADIUS as u32 * 2 + 1)) as u8);
                }
            }
        };
        for _ in 0..3 {
            pass(1, width, (0..height).map(|y| y * width).collect());
            pass(width, height, (0..width).collect());
        }
    }

    fn png(&self) -> Option<String> {
        let mut out = Vec::new();
        let mut encoder = png::Encoder::new(&mut out, self.width as u32, self.height as u32);
        encoder.set_color(png::ColorType::Rgb);
        encoder.set_depth(png::BitDepth::Eight);
        let mut writer = encoder.write_header().ok()?;
        writer.write_image_data(self.pixels.as_flattened()).ok()?;
        writer.finish().ok()?;
        Some(base64::engine::general_purpose::STANDARD.encode(out))
    }
}

#[test]
fn solid_only_when_nothing_behind_is_mixed() {
    assert!(solid(&[[36, 92, 64], [35, 91, 65]]));
    assert!(!solid(&[[36, 92, 64], [90, 120, 110]]));
    assert!(!solid(&[]));
}

#[test]
fn wallpaper_position() {
    let area = |left, right| RECT {
        left,
        top: 0,
        right,
        bottom: 1080,
    };
    let (one, both) = (area(1920, 3840), area(0, 3840));
    let at = |mode| placed((1000., 1000.), one, both, mode);
    assert_eq!(at(DWPOS_FILL), (1920., -420., 1920., 1920.));
    assert_eq!(at(DWPOS_FIT), (2340., 0., 1080., 1080.));
    assert_eq!(at(DWPOS_STRETCH), (1920., 0., 1920., 1080.));
    assert_eq!(at(DWPOS_CENTER), (2380., 40., 1000., 1000.));
    assert_eq!(at(DWPOS_SPAN), (0., -1380., 3840., 3840.));
    assert_eq!(at(DWPOS_TILE), (1920., 0., 1000., 1000.));
}

#[test]
fn canvas_is_blurred_and_encoded() {
    let mut canvas = Canvas::new(
        RECT {
            left: 0,
            top: 0,
            right: 2560,
            bottom: 1440,
        },
        [0; 3],
    );
    assert_eq!((canvas.width, canvas.height), (256, 144));
    for row in canvas.pixels.chunks_mut(256) {
        row[128..].fill([255; 3]);
    }
    canvas.blur();
    let row = &canvas.pixels[..256];
    assert!(row[0] == [0; 3] && row[255] == [255; 3]);
    assert!((100..=155).contains(&row[128][0]));
    assert!(row.windows(2).all(|v| v[0][0] <= v[1][0]));
    assert!(canvas.png().unwrap().starts_with("iVBOR"));
}
