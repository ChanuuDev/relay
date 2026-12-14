use tauri::{Manager, Url, WebviewWindow};
use webview2_com::{
    take_pwstr,
    Microsoft::Web::WebView2::Win32::{
        ICoreWebView2_22, COREWEBVIEW2_WEB_RESOURCE_CONTEXT_ALL,
        COREWEBVIEW2_WEB_RESOURCE_REQUEST_SOURCE_KINDS_ALL,
    },
    WebResourceRequestedEventHandler,
};
use windows::core::{w, Interface, PWSTR};

// NavigationStarting만으로는 WebView2가 미리 보내는 HTTP 요청까지 막지 못한다.
pub fn restrict(window: &WebviewWindow, base: Url) -> tauri::Result<()> {
    let runtime = window.state::<crate::Trial>().runtime();
    let app = window.app_handle().clone();
    window.with_webview(move |view| unsafe {
        let install = || -> windows::core::Result<()> {
            let web = view.controller().CoreWebView2()?;
            let env = view.environment();
            let origin = base.origin();
            let handler = WebResourceRequestedEventHandler::create(Box::new(move |_, args| {
                let Some(args) = args else { return Ok(()) };
                let mut raw = PWSTR::null();
                let request = args.Request()?;
                request.Uri(&mut raw)?;
                let uri = take_pwstr(raw);
                let blocked = if app.state::<crate::Trial>().switching() {
                    let mut method = PWSTR::null();
                    request.Method(&mut method)?;
                    !matches!(take_pwstr(method).as_str(), "GET" | "HEAD")
                } else {
                    false
                };
                if blocked
                    || !Url::parse(&uri).is_ok_and(|url| url.origin() == origin)
                    || !runtime.active()
                {
                    let response = env.CreateWebResourceResponse(
                        None,
                        403,
                        w!("Forbidden"),
                        w!("Cache-Control: no-store"),
                    )?;
                    args.SetResponse(&response)?;
                }
                Ok(())
            }));
            let mut token = 0;
            web.add_WebResourceRequested(&handler, &mut token)?;
            web.cast::<ICoreWebView2_22>()?
                .AddWebResourceRequestedFilterWithRequestSourceKinds(
                    w!("http://*"),
                    COREWEBVIEW2_WEB_RESOURCE_CONTEXT_ALL,
                    COREWEBVIEW2_WEB_RESOURCE_REQUEST_SOURCE_KINDS_ALL,
                )
        };
        if install().is_err() {
            std::process::exit(2)
        }
    })
}
