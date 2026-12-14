use std::{
    ffi::OsString,
    io,
    os::windows::{
        ffi::OsStringExt,
        io::{AsRawHandle, FromRawHandle, OwnedHandle},
        process::CommandExt,
    },
    path::{Path, PathBuf},
    process::{Child, Command, Stdio},
};
use windows::{
    core::PWSTR,
    Win32::{
        Foundation::{HANDLE, WAIT_TIMEOUT},
        System::{JobObjects::*, Threading::*},
    },
};

// PID 재사용을 피하도록 검증한 프로세스의 핸들을 닫힐 때까지 보관한다.
pub struct Process(OwnedHandle);

// health 헤더의 PID와 Windows가 보고하는 루프백 수신 소켓의 소유자가 같아야 한다.
pub fn listener(port: u16) -> io::Result<Option<u32>> {
    use windows::Win32::NetworkManagement::IpHelper::{
        GetExtendedTcpTable, MIB_TCPROW_OWNER_PID, TCP_TABLE_OWNER_PID_LISTENER,
    };
    let mut bytes = 0;
    let query = |ptr, size| unsafe {
        GetExtendedTcpTable(ptr, size, false, 2, TCP_TABLE_OWNER_PID_LISTENER, 0)
    };
    query(None, &mut bytes);
    for _ in 0..3 {
        let mut buffer = vec![0u32; (bytes as usize).div_ceil(4).max(1)];
        let result = query(Some(buffer.as_mut_ptr().cast()), &mut bytes);
        if result == 122 {
            continue;
        }
        if result != 0 {
            return Err(io::Error::from_raw_os_error(result as i32));
        }
        let count = buffer[0] as usize;
        if count > (buffer.len() - 1) * 4 / size_of::<MIB_TCPROW_OWNER_PID>() {
            break;
        }
        // MIB_TCPTABLE_OWNER_PID는 DWORD 개수 뒤에 DWORD 정렬된 행이 이어진다.
        let rows = unsafe {
            std::slice::from_raw_parts(buffer[1..].as_ptr().cast::<MIB_TCPROW_OWNER_PID>(), count)
        };
        let mut found = None;
        for row in rows {
            if u16::from_be(row.dwLocalPort as u16) != port {
                continue;
            }
            if row.dwLocalAddr == 0 {
                return Err(io::ErrorKind::AddrInUse.into());
            }
            if row.dwLocalAddr.to_ne_bytes() == [127, 0, 0, 1]
                && found.replace(row.dwOwningPid).is_some()
            {
                return Err(io::ErrorKind::AddrInUse.into());
            }
        }
        return Ok(found);
    }
    Err(io::ErrorKind::InvalidData.into())
}

impl Process {
    pub fn verify(pid: u32, expected: &Path) -> Option<Self> {
        let handle = unsafe {
            let raw = OpenProcess(
                PROCESS_QUERY_LIMITED_INFORMATION | PROCESS_SYNCHRONIZE,
                false,
                pid,
            )
            .ok()?;
            OwnedHandle::from_raw_handle(raw.0)
        };
        let mut buffer = vec![0u16; 32768];
        let mut len = buffer.len() as u32;
        unsafe {
            QueryFullProcessImageNameW(
                HANDLE(handle.as_raw_handle()),
                PROCESS_NAME_WIN32,
                PWSTR(buffer.as_mut_ptr()),
                &mut len,
            )
            .ok()?;
        }
        let image = PathBuf::from(OsString::from_wide(&buffer[..len as usize]));
        if image.canonicalize().ok()? != expected.canonicalize().ok()? {
            return None;
        }
        let process = Self(handle);
        process.alive().then_some(process)
    }

    pub fn alive(&self) -> bool {
        unsafe { WaitForSingleObject(HANDLE(self.0.as_raw_handle()), 0) == WAIT_TIMEOUT }
    }
}

// 격리 시험에서 직접 띄운 자식만 묶는다. 부모가 비정상 종료되어도 시험 서버가 남지 않는다.
pub struct TrialChild {
    job: OwnedHandle,
    pub child: Child,
}
impl TrialChild {
    // 정상 종료 승인 뒤에만 Job의 자동 정리를 해제한다.
    pub fn keep_alive(&self) -> io::Result<()> {
        let limits = JOBOBJECT_EXTENDED_LIMIT_INFORMATION::default();
        unsafe {
            SetInformationJobObject(
                HANDLE(self.job.as_raw_handle()),
                JobObjectExtendedLimitInformation,
                (&raw const limits).cast(),
                std::mem::size_of_val(&limits) as u32,
            )?;
        }
        Ok(())
    }

    pub fn launch(cli: &Path, data: &Path, port: u16) -> io::Result<Self> {
        let job = unsafe {
            let handle = CreateJobObjectW(None, None)?;
            let owned = OwnedHandle::from_raw_handle(handle.0);
            let mut limits = JOBOBJECT_EXTENDED_LIMIT_INFORMATION::default();
            limits.BasicLimitInformation.LimitFlags = JOB_OBJECT_LIMIT_KILL_ON_JOB_CLOSE;
            SetInformationJobObject(
                handle,
                JobObjectExtendedLimitInformation,
                (&raw const limits).cast(),
                std::mem::size_of_val(&limits) as u32,
            )?;
            owned
        };
        let mut child = Command::new(cli)
            .args(["web", "--port", &port.to_string(), "--data-dir"])
            .arg(data)
            .env("RELAY_SKIP_HOOK_INSTALL", "1")
            .env("RELAY_DATA_DIR", data)
            .env_remove("WEBVIEW2_ADDITIONAL_BROWSER_ARGUMENTS")
            .creation_flags(CREATE_NO_WINDOW.0)
            .stdin(Stdio::null())
            .stdout(Stdio::null())
            .stderr(Stdio::null())
            .spawn()?;
        if let Err(err) = unsafe {
            AssignProcessToJobObject(HANDLE(job.as_raw_handle()), HANDLE(child.as_raw_handle()))
        } {
            let _ = child.kill();
            let _ = child.wait();
            return Err(err.into());
        }
        Ok(Self { job, child })
    }
}
