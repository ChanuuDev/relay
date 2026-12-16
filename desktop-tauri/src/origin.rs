mod external;
use crate::{runtime::Runtime, switch, Trial};
use std::{sync::Arc, thread, time::Duration};
use tauri::{AppHandle, Manager, Url, WebviewWindow};
use webview2_com::{
    take_pwstr,
    Microsoft::Web::WebView2::Win32::{
        ICoreWebView2NavigationCompletedEventArgs2, ICoreWebView2_22,
        COREWEBVIEW2_PROCESS_FAILED_KIND_RENDER_PROCESS_EXITED,
        COREWEBVIEW2_WEB_ERROR_STATUS_OPERATION_CANCELED, COREWEBVIEW2_WEB_RESOURCE_CONTEXT_ALL,
        COREWEBVIEW2_WEB_RESOURCE_CONTEXT_DOCUMENT,
        COREWEBVIEW2_WEB_RESOURCE_REQUEST_SOURCE_KINDS_ALL,
    },
    NavigationCompletedEventHandler, ProcessFailedEventHandler, WebResourceRequestedEventHandler,
};
use windows::core::{w, Interface, PWSTR};

#[derive(Default, PartialEq, Eq)]
pub enum MainLoad {
    #[default]
    Normal,
    Waiting,
    Retrying,
    Failed,
}

// 서버가 다시 연결되더라도 정상 문서와 그 안의 편집 내용은 그대로 둔다.
fn recover(app: AppHandle, runtime: Arc<Runtime>) {
    let trial = app.state::<Trial>();
    for _ in 0..80 {
        thread::sleep(Duration::from_millis(250));
        if !Arc::ptr_eq(&runtime, &trial.runtime()) || trial.switching() {
            return;
        }
        if *runtime.main_load.lock().unwrap() != MainLoad::Waiting {
            return;
        }
        if runtime.active() && runtime.status().is_ok() {
            let _guard = trial.opening.lock().unwrap();
            if trial.switching() || !Arc::ptr_eq(&runtime, &trial.runtime()) {
                return;
            }
            let mut state = runtime.main_load.lock().unwrap();
            if *state != MainLoad::Waiting {
                return;
            }
            *state = MainLoad::Retrying;
            drop(state);
            if trial
                .window(&app, "main")
                .is_some_and(|page| page.reload().is_ok())
            {
                return;
            }
            break;
        }
    }
    let mut state = runtime.main_load.lock().unwrap();
    if *state == MainLoad::Normal || trial.switching() || !Arc::ptr_eq(&runtime, &trial.runtime()) {
        return;
    }
    *state = MainLoad::Failed;
    drop(state);
    let _ = switch::settings(&app);
}

pub fn reopen_main(page: &WebviewWindow) -> Result<(), &'static str> {
    let trial = page.state::<Trial>();
    let runtime = trial.runtime();
    if !runtime.active() {
        return Err("offline");
    }
    let failed = match *runtime.main_load.lock().unwrap() {
        MainLoad::Failed => true,
        MainLoad::Normal => false,
        _ => return Ok(()),
    };
    let empty = !failed && switch::eval(page,
        "document.readyState==='complete' && !document.querySelector('[data-shell]') && !document.body?.innerText.trim() && !document.querySelector('input,textarea,[contenteditable]')"
    ).is_ok_and(|value| value == true);
    if failed || empty {
        runtime.status().map_err(|_| "offline")?;
        let mut state = runtime.main_load.lock().unwrap();
        if (failed && *state == MainLoad::Failed) || (empty && *state == MainLoad::Normal) {
            *state = MainLoad::Retrying;
            drop(state);
            if page.reload().is_err() {
                *runtime.main_load.lock().unwrap() = MainLoad::Failed;
                return Err("reload");
            }
        }
    }
    Ok(())
}

// NavigationStarting만으로는 WebView2가 미리 보내는 HTTP 요청까지 막지 못한다.
pub fn restrict(window: &WebviewWindow, base: Url) -> tauri::Result<()> {
    let runtime = window.state::<crate::Trial>().runtime();
    let app = window.app_handle().clone();
    let main = crate::role(window) == "main";
    let dock = crate::role(window) == "dock";
    let label = crate::role(window).to_owned();
    let links = main || label.starts_with("app-");
    window.with_webview(move |view| unsafe {
        let install = || -> windows::core::Result<()> {
            let web = view.controller().CoreWebView2()?;
            if links {
                external::install(&web, app.clone(), runtime.clone(), base.clone(), label)?;
            }
            if dock {
                let runtime = runtime.clone();
                let failed = ProcessFailedEventHandler::create(Box::new(move |_, args| {
                    let Some(args) = args else { return Ok(()) };
                    let mut kind = Default::default();
                    args.ProcessFailedKind(&mut kind)?;
                    if kind == COREWEBVIEW2_PROCESS_FAILED_KIND_RENDER_PROCESS_EXITED {
                        runtime.dock_load.lock().unwrap().crashed();
                    }
                    Ok(())
                }));
                let mut token = 0;
                web.add_ProcessFailed(&failed, &mut token)?;
            }
            if main || dock {
                let app = app.clone();
                let runtime = runtime.clone();
                let completed =
                    NavigationCompletedEventHandler::create(Box::new(move |_, args| {
                        let Some(args) = args else { return Ok(()) };
                        let mut success = windows::core::BOOL::default();
                        let mut error = Default::default();
                        let mut status = 0;
                        args.IsSuccess(&mut success)?;
                        args.WebErrorStatus(&mut error)?;
                        args.cast::<ICoreWebView2NavigationCompletedEventArgs2>()?
                            .HttpStatusCode(&mut status)?;
                        let trial = app.state::<Trial>();
                        if trial.switching()
                            || !Arc::ptr_eq(&runtime, &trial.runtime())
                            || error == COREWEBVIEW2_WEB_ERROR_STATUS_OPERATION_CANCELED
                        {
                            return Ok(());
                        }
                        if dock {
                            if !success.as_bool() || status >= 400 {
                                runtime.dock_load.lock().unwrap().failed(status >= 400);
                            }
                            return Ok(());
                        }
                        let mut state = runtime.main_load.lock().unwrap();
                        if success.as_bool() && status < 400 {
                            *state = MainLoad::Normal;
                        } else if *state == MainLoad::Normal {
                            *state = MainLoad::Waiting;
                            let (handle, target) = (app.clone(), runtime.clone());
                            thread::spawn(move || recover(handle, target));
                        } else if *state == MainLoad::Retrying {
                            *state = MainLoad::Failed;
                            let handle = app.clone();
                            thread::spawn(move || {
                                let _ = switch::settings(&handle);
                            });
                        }
                        Ok(())
                    }));
                let mut token = 0;
                web.add_NavigationCompleted(&completed, &mut token)?;
            }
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
                let allowed = Url::parse(&uri).is_ok_and(|url| {
                    if url.origin() == origin {
                        return true;
                    }
                    // YouTube 래퍼는 동일 포트의 별도 출처로만 제공한다. 쿼리는 서버가 검사한다.
                    if !main
                        || url.scheme() != "http"
                        || url.host_str() != Some("localhost")
                        || url.port() != Some(runtime.port)
                        || url.path() != "/youtube/player"
                        || !url.username().is_empty()
                        || url.password().is_some()
                    {
                        return false;
                    }
                    let mut context = Default::default();
                    let mut method = PWSTR::null();
                    args.ResourceContext(&mut context).is_ok()
                        && context == COREWEBVIEW2_WEB_RESOURCE_CONTEXT_DOCUMENT
                        && request.Method(&mut method).is_ok()
                        && take_pwstr(method) == "GET"
                });
                if blocked || !allowed || !runtime.active() {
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
