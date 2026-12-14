use super::{stack, Shelf};
use crate::Trial;
use base64::{engine::general_purpose::STANDARD, Engine};
use sha2::{Digest, Sha256};
use std::{
    fs,
    io::{self, BufRead, BufReader, Write},
    os::windows::process::CommandExt,
    path::{Path, PathBuf},
    process::{Child, Command, Stdio},
    sync::{
        atomic::{AtomicBool, Ordering},
        mpsc::{self, Receiver, Sender},
    },
    thread,
    time::Duration,
};
use tauri::{AppHandle, Manager};
use windows::{
    core::HSTRING,
    Win32::{
        Foundation::SIZE,
        Graphics::Gdi::*,
        System::Com::{CoInitializeEx, CoUninitialize, COINIT_APARTMENTTHREADED},
        UI::Shell::*,
    },
};

fn pixels(bitmap: HBITMAP) -> Option<Vec<u8>> {
    let mut info = BITMAP::default();
    unsafe {
        if GetObjectW(
            bitmap.into(),
            size_of::<BITMAP>() as i32,
            Some((&mut info as *mut BITMAP).cast()),
        ) == 0
        {
            return None;
        }
    }
    let (w, h) = (info.bmWidth, info.bmHeight);
    if !(1..=512).contains(&w) || !(1..=512).contains(&h) {
        return None;
    }
    let mut bytes = vec![0u8; (w * h * 4) as usize];
    let mut dib = BITMAPINFO {
        bmiHeader: BITMAPINFOHEADER {
            biSize: size_of::<BITMAPINFOHEADER>() as u32,
            biWidth: w,
            biHeight: -h,
            biPlanes: 1,
            biBitCount: 32,
            biCompression: BI_RGB.0,
            ..Default::default()
        },
        ..Default::default()
    };
    unsafe {
        let dc = CreateCompatibleDC(None);
        if dc.is_invalid() {
            return None;
        }
        let rows = GetDIBits(
            dc,
            bitmap,
            0,
            h as u32,
            Some(bytes.as_mut_ptr().cast()),
            &mut dib,
            DIB_RGB_COLORS,
        );
        let _ = DeleteDC(dc);
        if rows != h {
            return None;
        }
    }
    let opaque = bytes.chunks_exact(4).all(|p| p[3] == 0);
    let (w, h) = (w as usize, h as usize);
    let (mut x0, mut y0, mut x1, mut y1) = (w, h, 0, 0);
    for (n, p) in bytes.chunks_exact_mut(4).enumerate() {
        p.swap(0, 2);
        if opaque {
            p[3] = 255;
        }
        let a = p[3] as u16;
        if a < 8 {
            continue;
        }
        if a < 255 {
            for c in &mut p[..3] {
                *c = ((*c as u16 * 255) / a).min(255) as u8;
            }
        }
        x0 = x0.min(n % w);
        y0 = y0.min(n / w);
        x1 = x1.max(n % w + 1);
        y1 = y1.max(n / w + 1);
    }
    if x1 <= x0 || y1 <= y0 {
        return None;
    }
    let mut rgba = Vec::new();
    for y in y0..y1 {
        rgba.extend_from_slice(&bytes[(y * w + x0) * 4..(y * w + x1) * 4]);
    }
    let mut out = Vec::new();
    let mut enc = png::Encoder::new(&mut out, (x1 - x0) as u32, (y1 - y0) as u32);
    enc.set_color(png::ColorType::Rgba);
    enc.set_depth(png::BitDepth::Eight);
    enc.write_header().ok()?.write_image_data(&rgba).ok()?;
    Some(out)
}

fn extract(path: &Path, size: i32, keep: bool) -> Option<String> {
    if !path.is_absolute() || !matches!(size, 96 | 256) {
        return None;
    }
    let meta = fs::metadata(path).ok()?;
    let key = format!(
        "{}\0{:?}\0{}\0{size}",
        path.to_string_lossy().to_lowercase(),
        meta.modified().ok()?,
        meta.len()
    );
    let cache = Sha256::digest(key.as_bytes())
        .iter()
        .map(|b| format!("{b:02x}"))
        .collect::<String>()
        + ".png";
    if keep && fs::symlink_metadata(&cache).is_ok_and(|m| m.is_file() && m.len() < 2_000_000) {
        if let Ok(png) = fs::read(&cache) {
            if png.starts_with(b"\x89PNG\r\n\x1a\n") {
                return Some(STANDARD.encode(png));
            }
        }
    }
    let factory: IShellItemImageFactory =
        unsafe { SHCreateItemFromParsingName(&HSTRING::from(path.as_os_str()), None).ok()? };
    for (edge, flags) in [(size, SIIGBF_RESIZETOFIT), (32, SIIGBF_ICONONLY)] {
        let Ok(bitmap) = (unsafe { factory.GetImage(SIZE { cx: edge, cy: edge }, flags) }) else {
            continue;
        };
        let bytes = pixels(bitmap);
        unsafe {
            let _ = DeleteObject(bitmap.into());
        }
        if let Some(png) = bytes {
            if keep {
                if let Ok(mut f) = fs::File::create_new(&cache) {
                    let _ = f.write_all(&png);
                }
            }
            return Some(STANDARD.encode(png));
        }
    }
    None
}

// 파일 이름은 프로세스 명령줄에 넣지 않고 전용 파이프에서만 받는다.
pub fn serve() {
    if unsafe { CoInitializeEx(None, COINIT_APARTMENTTHREADED) }.is_err() {
        return;
    }
    let mut out = io::stdout().lock();
    for line in io::stdin().lock().lines().map_while(Result::ok) {
        let image = serde_json::from_str::<(PathBuf, i32, bool)>(&line)
            .ok()
            .and_then(|(p, s, k)| extract(&p, s, k));
        if writeln!(out, "{}", image.unwrap_or_default())
            .and_then(|_| out.flush())
            .is_err()
        {
            break;
        }
    }
    unsafe {
        CoUninitialize();
    }
}

struct Helper {
    child: Child,
    replies: Receiver<String>,
}
impl Drop for Helper {
    fn drop(&mut self) {
        let _ = self.child.kill();
        let _ = self.child.wait();
    }
}
impl Helper {
    fn start(dir: &Path) -> Option<Self> {
        let mut child = Command::new(std::env::current_exe().ok()?)
            .arg("--preview-icons")
            .current_dir(dir)
            .creation_flags(0x08000000)
            .stdin(Stdio::piped())
            .stdout(Stdio::piped())
            .stderr(Stdio::null())
            .spawn()
            .ok()?;
        let stream = child.stdout.take()?;
        let (tx, replies) = mpsc::channel();
        thread::spawn(move || {
            for line in BufReader::new(stream).lines().map_while(Result::ok) {
                if tx.send(line).is_err() {
                    break;
                }
            }
        });
        Some(Self { child, replies })
    }
    fn request(&mut self, path: &Path, pin: bool) -> Option<String> {
        let msg = serde_json::to_string(&(path, if pin { 256 } else { 96 }, pin)).ok()?;
        let input = self.child.stdin.as_mut()?;
        writeln!(input, "{msg}").ok()?;
        self.replies.recv_timeout(Duration::from_secs(12)).ok()
    }
}

enum Target {
    Pin(String),
    Stack(u64, usize),
}
struct Job {
    path: PathBuf,
    target: Target,
}
struct Icons {
    jobs: Sender<Job>,
    scheduled: AtomicBool,
}

pub fn start(app: &AppHandle) {
    let (tx, rx) = mpsc::channel::<Job>();
    app.manage(Icons {
        jobs: tx,
        scheduled: AtomicBool::new(false),
    });
    let dir = app
        .state::<Trial>()
        .profile
        .parent()
        .unwrap()
        .join("data/preview-icons");
    pins(app);
    let app = app.clone();
    thread::spawn(move || {
        if fs::create_dir_all(&dir).is_err() {
            return;
        }
        let mut helper = None;
        loop {
            let job = match rx.recv_timeout(Duration::from_secs(20)) {
                Ok(j) => j,
                Err(mpsc::RecvTimeoutError::Timeout) => {
                    helper = None;
                    continue;
                }
                Err(_) => break,
            };
            if let Target::Stack(turn, _) = job.target {
                if !stack::active(&app, turn) {
                    continue;
                }
            }
            if helper.is_none() {
                helper = Helper::start(&dir);
            }
            let Some(png) = helper
                .as_mut()
                .and_then(|h| h.request(&job.path, matches!(job.target, Target::Pin(_))))
            else {
                helper = None;
                continue;
            };
            if png.is_empty() {
                continue;
            }
            match job.target {
                Target::Pin(id) => {
                    let shelf = app.state::<Shelf>();
                    let pins = shelf.pins.lock().unwrap();
                    if !pins.iter().any(|p| {
                        p.id == id
                            && p.path(shelf.root.as_ref().unwrap()).as_ref() == Some(&job.path)
                    }) {
                        continue;
                    }
                    shelf.images.lock().unwrap().insert(id, png);
                    drop(pins);
                    schedule(&app);
                }
                Target::Stack(turn, index) if stack::active(&app, turn) => {
                    let trial = app.state::<Trial>();
                    if let Some(page) = trial.window(&app, "stack") {
                        let detail =
                            serde_json::json!({"type":"icon","turn":turn,"index":index,"png":png});
                        let _=page.eval(format!("dispatchEvent(new CustomEvent('relay:panel-state',{{detail:{detail}}}))"));
                    }
                }
                _ => {}
            }
        }
    });
}

fn schedule(app: &AppHandle) {
    if app.state::<Icons>().scheduled.swap(true, Ordering::AcqRel) {
        return;
    }
    let app = app.clone();
    thread::spawn(move || {
        thread::sleep(Duration::from_millis(60));
        app.state::<Icons>()
            .scheduled
            .store(false, Ordering::Release);
        super::publish(&app);
    });
}

pub fn pins(app: &AppHandle) {
    let shelf = app.state::<Shelf>();
    let Some(root) = &shelf.root else { return };
    let pins = shelf.pins.lock().unwrap();
    let mut images = shelf.images.lock().unwrap();
    images.retain(|id, _| pins.iter().any(|p| &p.id == id));
    for pin in pins.iter() {
        if images.contains_key(&pin.id) {
            continue;
        }
        if let Some(path) = pin.path(root) {
            let _ = app.state::<Icons>().jobs.send(Job {
                path,
                target: Target::Pin(pin.id.clone()),
            });
        }
    }
}

pub fn entry(app: &AppHandle, turn: u64, index: usize, path: PathBuf) {
    let _ = app.state::<Icons>().jobs.send(Job {
        path,
        target: Target::Stack(turn, index),
    });
}
