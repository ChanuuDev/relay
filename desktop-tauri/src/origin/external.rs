use crate::{runtime::Runtime, Trial};
use std::sync::Arc;
use tauri::{AppHandle, Manager, Url};
use webview2_com::{
    take_pwstr,
    Microsoft::Web::WebView2::Win32::{
        ICoreWebView2, ICoreWebView2FrameInfo2, ICoreWebView2NewWindowRequestedEventArgs3,
        COREWEBVIEW2_FRAME_KIND_MAIN_FRAME,
    },
    NewWindowRequestedEventHandler,
};
use windows::{
    core::{w, Interface, HSTRING, PWSTR},
    Win32::UI::{Shell::ShellExecuteW, WindowsAndMessaging::SW_SHOWNORMAL},
};

fn external(url: &Url) -> bool {
    let Some(host) = url.host_str() else {
        return false;
    };
    let host = host.trim_end_matches('.');
    matches!(url.scheme(), "http" | "https")
        && url.username().is_empty()
        && url.password().is_none()
        && host != "localhost"
        && !host.ends_with(".localhost")
        && !host
            .trim_matches(['[', ']'])
            .parse::<std::net::IpAddr>()
            .is_ok_and(|ip| ip.to_canonical().is_loopback() || ip.is_unspecified())
}

// 새 WebView를 허용하지 않는다. 최초 요청 프레임과 현재 본 문서를 모두 확인한다.
pub(super) fn install(
    web: &ICoreWebView2,
    app: AppHandle,
    runtime: Arc<Runtime>,
    base: Url,
    label: String,
) -> windows::core::Result<()> {
    let origin = base.origin().ascii_serialization();
    let own = move |raw: String| {
        Url::parse(&raw).is_ok_and(|url| crate::allowed(&origin, &label, &url))
    };
    let handler = NewWindowRequestedEventHandler::create(Box::new(move |sender, args| unsafe {
        let (Some(sender), Some(args)) = (sender, args) else {
            return Ok(());
        };
        args.SetHandled(true)?;
        let mut user = false.into();
        args.IsUserInitiated(&mut user)?;
        let trial = app.state::<Trial>();
        if !user.as_bool()
            || trial.switching()
            || !Arc::ptr_eq(&runtime, &trial.runtime())
            || !runtime.active()
        {
            return Ok(());
        }
        let frame = args
            .cast::<ICoreWebView2NewWindowRequestedEventArgs3>()?
            .OriginalSourceFrameInfo()?;
        let mut kind = Default::default();
        frame
            .cast::<ICoreWebView2FrameInfo2>()?
            .FrameKind(&mut kind)?;
        if kind != COREWEBVIEW2_FRAME_KIND_MAIN_FRAME {
            return Ok(());
        }
        let mut raw = PWSTR::null();
        frame.Source(&mut raw)?;
        if !own(take_pwstr(raw)) {
            return Ok(());
        }
        sender.Source(&mut raw)?;
        if !own(take_pwstr(raw)) {
            return Ok(());
        }
        args.Uri(&mut raw)?;
        let Ok(target) = Url::parse(&take_pwstr(raw)) else {
            return Ok(());
        };
        if !external(&target) {
            return Ok(());
        }
        if std::env::var_os("RELAY_HIDDEN_DESKTOP").is_some() {
            eprintln!("preview external: {}", target.scheme());
            return Ok(());
        }
        let result = ShellExecuteW(
            None,
            w!("open"),
            &HSTRING::from(target.as_str()),
            None,
            None,
            SW_SHOWNORMAL,
        );
        if result.0 as usize <= 32 {
            eprintln!("preview external open failed");
        }
        Ok(())
    }));
    let mut token = 0;
    unsafe { web.add_NewWindowRequested(&handler, &mut token) }
}

#[test]
fn external_filter_allows_public_http_and_rejects_local_or_other_schemes() {
    let ok = |s: &str| external(&Url::parse(s).unwrap());
    assert!(ok("https://example.com/docs"));
    assert!(ok("http://example.com/path?a=1"));
    assert!(!ok("https://user@example.com/"));
    assert!(!ok("https://user:pass@example.com/"));
    assert!(!ok("http://localhost:7474/"));
    assert!(!ok("http://LOCALHOST./"));
    assert!(!ok("http://sub.localhost/"));
    assert!(!ok("http://127.0.0.1:7474/"));
    assert!(!ok("http://127.0.0.2/"));
    assert!(!ok("http://0.0.0.0/"));
    assert!(!ok("http://[::1]:7474/"));
    assert!(!ok("http://[::ffff:127.0.0.1]/"));
    assert!(!ok("http://[::]/"));
    assert!(!ok("file:///C:/Windows/win.ini"));
    assert!(!ok("javascript:alert(1)"));
}
