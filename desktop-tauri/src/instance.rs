use crate::{runtime::Failure, shell};
use sha2::{Digest, Sha256};
use std::{
    os::windows::{
        ffi::OsStrExt,
        io::{AsRawHandle, FromRawHandle, OwnedHandle},
    },
    path::Path,
    thread,
    time::Duration,
};
use tauri::AppHandle;
use windows::{
    core::HSTRING,
    Win32::{
        Foundation::{HANDLE, WAIT_OBJECT_0},
        System::Threading::{
            CreateEventW, OpenEventW, SetEvent, WaitForSingleObject, EVENT_MODIFY_STATE, INFINITE,
        },
    },
};

// 실행 권한은 계속 파일 잠금으로 판정한다. 이벤트는 같은 세션의 창 표시만 요청한다.
fn name(root: &Path, ask: &str) -> Result<HSTRING, Failure> {
    let canonical = root.canonicalize().map_err(|_| Failure::Config)?;
    let mut hash = Sha256::new();
    for unit in canonical.as_os_str().encode_wide() {
        hash.update(unit.to_le_bytes());
    }
    let id: String = hash.finalize().iter().map(|b| format!("{b:02x}")).collect();
    Ok(HSTRING::from(format!("Local\\Relay.Preview.{ask}.{id}")))
}

pub struct Requests {
    show: OwnedHandle,
    quit: OwnedHandle,
}

pub fn listen(root: &Path) -> Result<Requests, Failure> {
    let event = |ask: &str| -> Result<OwnedHandle, Failure> {
        let name = name(root, ask)?;
        unsafe {
            let event = CreateEventW(None, false, false, &name).map_err(|_| Failure::Busy)?;
            Ok(OwnedHandle::from_raw_handle(event.0))
        }
    };
    Ok(Requests {
        show: event("Show")?,
        quit: event("Quit")?,
    })
}

/// 떠 있는 앱에 종료를 부탁한다. 저장하지 않은 편집이나 도는 작업이 있으면 그 앱이 알리고 남는다.
pub fn ask_quit(root: &Path) -> bool {
    request(root, "Quit", false)
}

pub fn notify(root: &Path, hidden: bool) -> bool {
    request(root, "Show", hidden)
}

fn request(root: &Path, ask: &str, hidden: bool) -> bool {
    let Ok(name) = name(root, ask) else {
        return false;
    };
    // 동시 시작 시 첫 앱이 파일 잠금을 잡고 이벤트를 만들 때까지 기다린다.
    for _ in 0..10 {
        if let Ok(handle) = unsafe { OpenEventW(EVENT_MODIFY_STATE, false, &name) } {
            let event = unsafe { OwnedHandle::from_raw_handle(handle.0) };
            return hidden || unsafe { SetEvent(HANDLE(event.as_raw_handle())).is_ok() };
        }
        thread::sleep(Duration::from_millis(30));
    }
    false
}

fn each(event: OwnedHandle, mut act: impl FnMut() + Send + 'static) {
    thread::spawn(move || {
        while unsafe { WaitForSingleObject(HANDLE(event.as_raw_handle()), INFINITE) }
            == WAIT_OBJECT_0
        {
            act();
        }
    });
}

pub fn serve(app: AppHandle, requests: Requests) {
    let quitting = app.clone();
    each(requests.show, move || {
        if shell::show_current(&app).is_err() {
            eprintln!("preview activation unavailable");
        }
    });
    each(requests.quit, move || crate::tray::quit(&quitting));
}
