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
fn name(root: &Path) -> Result<HSTRING, Failure> {
    let canonical = root.canonicalize().map_err(|_| Failure::Config)?;
    let mut hash = Sha256::new();
    for unit in canonical.as_os_str().encode_wide() {
        hash.update(unit.to_le_bytes());
    }
    let id: String = hash.finalize().iter().map(|b| format!("{b:02x}")).collect();
    Ok(HSTRING::from(format!("Local\\Relay.Preview.Show.{id}")))
}

pub fn listen(root: &Path) -> Result<OwnedHandle, Failure> {
    let name = name(root)?;
    unsafe {
        let event = CreateEventW(None, false, false, &name).map_err(|_| Failure::Busy)?;
        Ok(OwnedHandle::from_raw_handle(event.0))
    }
}

pub fn notify(root: &Path, hidden: bool) -> bool {
    let Ok(name) = name(root) else { return false };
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

pub fn serve(app: AppHandle, event: OwnedHandle) {
    thread::spawn(move || {
        while unsafe { WaitForSingleObject(HANDLE(event.as_raw_handle()), INFINITE) }
            == WAIT_OBJECT_0
        {
            if shell::show_current(&app).is_err() {
                eprintln!("preview activation unavailable");
            }
        }
    });
}
