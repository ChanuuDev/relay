use super::{link, Pin, Shelf, Target};
use crate::runtime::Failure;
use std::{
    fs,
    io::{self, Write},
    path::{Path, PathBuf},
};
use windows::{
    core::{Interface, HSTRING},
    Win32::{
        System::Com::{CoCreateInstance, IPersistFile, CLSCTX_INPROC_SERVER, STGM_READ},
        UI::Shell::{IShellLinkW, ShellLink},
    },
};

fn extension(path: &Path) -> String {
    path.extension()
        .and_then(|v| v.to_str())
        .unwrap_or("")
        .to_ascii_lowercase()
}

// WebView2의 STA에서 대상만 읽는다. 바로가기를 실행하거나 검색 대화상자를 띄우지 않는다.
fn folder_target(path: &Path) -> Option<PathBuf> {
    unsafe {
        let shell: IShellLinkW = CoCreateInstance(&ShellLink, None, CLSCTX_INPROC_SERVER).ok()?;
        let file: IPersistFile = shell.cast().ok()?;
        file.Load(&HSTRING::from(path.as_os_str()), STGM_READ)
            .ok()?;
        let mut chars = vec![0u16; 32768];
        shell.GetPath(&mut chars, std::ptr::null_mut(), 0).ok()?;
        let path =
            PathBuf::from(String::from_utf16(&chars[..chars.iter().position(|c| *c == 0)?]).ok()?);
        (path.is_absolute() && path.is_dir()).then_some(path)
    }
}

pub(super) fn file_target(path: PathBuf) -> Target {
    match extension(&path).as_str() {
        "lnk" if !path.is_dir() => folder_target(&path)
            .map(Target::File)
            .unwrap_or(Target::Shortcut(path)),
        "url" if !path.is_dir() => Target::Shortcut(path),
        _ => Target::File(path),
    }
}

impl Target {
    pub(super) fn same_path(&self, other: &Self) -> bool {
        match (self, other) {
            (Self::File(a), Self::File(b)) | (Self::Shortcut(a), Self::Shortcut(b)) => {
                a.to_string_lossy().to_lowercase() == b.to_string_lossy().to_lowercase()
            }
            _ => false,
        }
    }
}

impl Pin {
    fn managed(&self, root: &Path) -> Option<PathBuf> {
        let ext = match &self.target {
            Target::Shortcut(file) => extension(file),
            Target::Link(_) => "url".into(),
            _ => return None,
        };
        Some(root.join("dock-links").join(format!("{}.{ext}", self.id)))
    }
    pub(super) fn path(&self, root: &Path) -> Option<PathBuf> {
        match &self.target {
            Target::File(file) => Some(file.clone()),
            _ => self.managed(root),
        }
    }
}

fn safe_links(root: &Path) -> io::Result<()> {
    use std::os::windows::fs::MetadataExt;
    let links = root.join("dock-links");
    fs::create_dir_all(&links)?;
    if fs::symlink_metadata(links)?.file_attributes() & 0x400 != 0 {
        return Err(io::ErrorKind::InvalidInput.into());
    }
    Ok(())
}

impl Shelf {
    pub fn load(root: PathBuf) -> Result<Self, Failure> {
        let pins: Vec<Pin> = match fs::read(root.join("preview-dock.json")) {
            Ok(bytes) => serde_json::from_slice(&bytes).map_err(|_| Failure::Config)?,
            Err(e) if e.kind() == io::ErrorKind::NotFound => vec![],
            Err(_) => return Err(Failure::Config),
        };
        if !super::fits(&pins)
            || pins.iter().enumerate().any(|(i, p)| {
                p.id.is_empty()
                    || p.id.len() > 80
                    || !p.id.bytes().all(|b| b.is_ascii_alphanumeric() || b == b'-')
                    || pins[..i].iter().any(|old| old.id == p.id)
                    || p.parent.as_ref().is_some_and(|id| {
                        !pins
                            .iter()
                            .any(|g| &g.id == id && matches!(g.target, Target::Group))
                    })
                    || match &p.target {
                        Target::Group => p.parent.is_some(),
                        Target::App(app) => p.parent.is_none() || !crate::valid(app),
                        Target::File(file) => !file.is_absolute(),
                        Target::Shortcut(file) => {
                            !file.is_absolute()
                                || !matches!(extension(file).as_str(), "url" | "lnk")
                        }
                        Target::Link(url) => link(url.as_str()).is_none(),
                    }
            })
        {
            return Err(Failure::Config);
        }
        Ok(Self {
            pins: std::sync::Mutex::new(pins),
            root: Some(root),
            ..Default::default()
        })
    }

    pub(super) fn save(&self, old: &[Pin], next: &[Pin]) -> io::Result<()> {
        let Some(root) = &self.root else {
            return Ok(());
        };
        safe_links(root)?;
        let tmp = root.join(format!("preview-dock-{}.tmp", std::process::id()));
        let mut file = fs::File::create_new(&tmp)?;
        let mut created = vec![];
        let result = (|| {
            for pin in next.iter().filter(|p| !old.iter().any(|o| o.id == p.id)) {
                let Some(copy) = pin.managed(root) else {
                    continue;
                };
                let mut out = fs::File::create_new(&copy)?;
                created.push(copy);
                match &pin.target {
                    Target::Shortcut(source) => {
                        io::copy(&mut fs::File::open(source)?, &mut out)?;
                    }
                    Target::Link(url) => write!(out, "[InternetShortcut]\r\nURL={url}\r\n")?,
                    _ => unreachable!(),
                }
                out.sync_all()?;
            }
            serde_json::to_writer(&mut file, next)?;
            file.sync_all()?;
            drop(file);
            fs::rename(&tmp, root.join("preview-dock.json"))
        })();
        if let Err(e) = result {
            for path in created {
                let _ = fs::remove_file(path);
            }
            let _ = fs::remove_file(tmp);
            return Err(e);
        }
        for path in old.iter().filter_map(|p| p.managed(root)) {
            if !next.iter().any(|p| p.path(root).as_ref() == Some(&path)) {
                let _ = fs::remove_file(path);
            }
        }
        Ok(())
    }
}
fn dialog(page: &tauri::WebviewWindow, folder: bool) -> windows::core::Result<Vec<Target>> {
    use windows::Win32::UI::Shell::{
        FileOpenDialog, IFileOpenDialog, FOS_ALLOWMULTISELECT, FOS_FORCEFILESYSTEM,
        FOS_NODEREFERENCELINKS, FOS_PICKFOLDERS, SIGDN_FILESYSPATH,
    };
    unsafe {
        let dialog: IFileOpenDialog =
            CoCreateInstance(&FileOpenDialog, None, CLSCTX_INPROC_SERVER)?;
        let mut flags = dialog.GetOptions()?
            | FOS_FORCEFILESYSTEM
            | FOS_ALLOWMULTISELECT
            | FOS_NODEREFERENCELINKS;
        if folder {
            flags |= FOS_PICKFOLDERS;
        }
        dialog.SetOptions(flags)?;
        let owner = page
            .hwnd()
            .map_err(|_| windows::core::Error::from_thread())?;
        if let Err(e) = dialog.Show(Some(owner)) {
            if e.code() == windows::core::HRESULT::from_win32(1223) {
                return Ok(vec![]);
            }
            return Err(e);
        }
        let items = dialog.GetResults()?;
        let mut targets = vec![];
        for i in 0..items.GetCount()?.min(30) {
            let path = PathBuf::from(webview2_com::take_pwstr(
                items.GetItemAt(i)?.GetDisplayName(SIGDN_FILESYSPATH)?,
            ));
            if path.is_absolute() {
                targets.push(file_target(path));
            }
        }
        Ok(targets)
    }
}

pub fn pick(
    page: &tauri::WebviewWindow,
    data: &serde_json::Value,
) -> Result<serde_json::Value, &'static str> {
    use tauri::Manager;
    let folder = match data["kind"].as_str() {
        Some("folder") => true,
        Some("file") => false,
        _ => return Err("kind"),
    };
    let (tx, rx) = std::sync::mpsc::channel();
    let owner = page.clone();
    page.run_on_main_thread(move || {
        let _ = tx.send(dialog(&owner, folder).map_err(|_| "pick"));
    })
    .map_err(|_| "closed")?;
    let targets = rx.recv().map_err(|_| "pick")??;
    crate::authorize(page, crate::role(page))?;
    if !targets.is_empty() {
        let id = unsafe { windows::Win32::System::Com::CoCreateGuid() }.map_err(|_| "id")?;
        if !page.state::<Shelf>().insert(
            &format!("{id:?}"),
            data["into"].as_str().map(str::to_owned),
            None,
            targets,
        ) {
            return Err("save");
        }
        super::refresh(page);
    }
    Ok(serde_json::Value::Null)
}
