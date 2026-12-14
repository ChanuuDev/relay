use serde::Deserialize;
use serde_json::{json, Value};
use std::{path::PathBuf, sync::Mutex, time::Instant};
use tauri::{Manager, Url, WebviewWindow};
use webview2_com::{
    take_pwstr,
    Microsoft::Web::WebView2::Win32::{
        ICoreWebView2File, ICoreWebView2WebMessageReceivedEventArgs2,
    },
    WebMessageReceivedEventHandler,
};
use windows::core::{Interface, PWSTR};

#[derive(Default)]
pub struct Shelf {
    pins: Mutex<Vec<Pin>>,
    pending: Mutex<Vec<Pending>>,
}
struct Pending {
    at: Instant,
    label: String,
    event: String,
    index: Option<usize>,
    targets: Vec<Target>,
}
struct Pin {
    id: String,
    target: Target,
}
enum Target {
    File(PathBuf),
    Link(Url),
}

impl Shelf {
    pub fn reset_page(&self, label: &str) {
        self.pending
            .lock()
            .unwrap()
            .retain(|item| item.label != label);
    }

    pub fn shown(&self) -> Value {
        Value::Array(
            self.pins
                .lock()
                .unwrap()
                .iter()
                .map(|pin| {
                    let name = match &pin.target {
                        Target::File(path) => {
                            path.file_name().and_then(|s| s.to_str()).unwrap_or("파일")
                        }
                        Target::Link(url) => url.host_str().unwrap_or("링크"),
                    };
                    json!({"id":pin.id,"kind":"file","name":name})
                })
                .collect(),
        )
    }

    fn insert(&self, event: &str, index: Option<usize>, targets: Vec<Target>) -> bool {
        let mut pins = self.pins.lock().unwrap();
        let at = index.unwrap_or(pins.len());
        if targets.is_empty()
            || pins.len() + targets.len() > 40
            || at > pins.len()
            || event.len() != 36
            || !event.bytes().all(|b| b.is_ascii_hexdigit() || b == b'-')
            || pins.iter().any(|p| p.id.starts_with(event))
        {
            return false;
        }
        pins.splice(
            at..at,
            targets.into_iter().enumerate().map(|(n, target)| Pin {
                id: format!("{event}-{n}"),
                target,
            }),
        );
        true
    }
}

#[derive(Deserialize)]
struct DropMessage {
    event: String,
    index: Option<usize>,
    links: Vec<String>,
}
#[derive(Deserialize)]
struct Envelope {
    cmd: String,
    payload: DropMessage,
}

fn authorize(window: &WebviewWindow) -> Result<(), &'static str> {
    match super::role(window) {
        "panel" | "dock" => super::authorize(window, super::role(window)),
        _ => Err("denied"),
    }
}

#[tauri::command]
pub async fn receive_drop(window: WebviewWindow) -> Result<(), &'static str> {
    authorize(&window)
}

#[tauri::command]
pub async fn commit_drop(window: WebviewWindow, event: String) -> Result<(), &'static str> {
    authorize(&window)?;
    let shelf = window.state::<Shelf>();
    let item = {
        let mut pending = shelf.pending.lock().unwrap();
        let i = pending
            .iter()
            .position(|p| p.label == window.label() && p.event == event)
            .ok_or("missing")?;
        pending.remove(i)
    };
    if item.at.elapsed().as_secs() >= 5 || !shelf.insert(&event, item.index, item.targets) {
        return Err("expired or full");
    }
    let app = window.app_handle();
    let trial = app.state::<crate::Trial>();
    if let Some(dock) = trial.window(app, "dock") {
        let pins = shelf.shown();
        let _ = dock.eval(format!(
            "dispatchEvent(new CustomEvent('relay:dock-items',{{detail:{{pins:{pins}}}}}))"
        ));
    }
    if let Some(panel) = trial.window(app, "panel") {
        let _ = panel.eval("dispatchEvent(new CustomEvent('relay:panel',{detail:{type:'ready'}}))");
    }
    Ok(())
}

fn link(text: &str) -> Option<Target> {
    let url = Url::parse(text).ok()?;
    (matches!(url.scheme(), "http" | "https")
        && url.username().is_empty()
        && url.password().is_none())
    .then_some(Target::Link(url))
}

pub fn attach(window: &WebviewWindow, target: String) -> tauri::Result<()> {
    let app = window.app_handle().clone();
    let label = window.label().to_owned();
    // WebView2가 넘긴 파일 객체에서만 경로를 얻는다. 웹에서 전달한 문자열은 URL만 허용한다.
    window.with_webview(move |view| unsafe {
        let web = view.controller().CoreWebView2().unwrap();
        let handler = WebMessageReceivedEventHandler::create(Box::new(move |_, args| {
            let Some(args) = args else { return Ok(()) };
            let mut raw = PWSTR::null();
            args.Source(&mut raw)?;
            if take_pwstr(raw) != target || app.state::<crate::Trial>().switching() {
                return Ok(());
            }
            args.TryGetWebMessageAsString(&mut raw)?;
            let Ok(envelope) = serde_json::from_str::<Envelope>(&take_pwstr(raw)) else {
                return Ok(());
            };
            if envelope.cmd != "receive_drop" {
                return Ok(());
            }
            let msg = envelope.payload;
            let mut targets = Vec::new();
            if msg.links.is_empty() {
                let objects = args
                    .cast::<ICoreWebView2WebMessageReceivedEventArgs2>()?
                    .AdditionalObjects()?;
                let mut count = 0;
                objects.Count(&mut count)?;
                for n in 0..count.min(30) {
                    let file = objects.GetValueAtIndex(n)?.cast::<ICoreWebView2File>()?;
                    file.Path(&mut raw)?;
                    let path = PathBuf::from(take_pwstr(raw));
                    if !path.is_absolute() {
                        return Ok(());
                    }
                    targets.push(Target::File(path));
                }
            } else {
                for text in msg.links.into_iter().take(10) {
                    let Some(url) = link(&text) else {
                        return Ok(());
                    };
                    targets.push(url);
                }
            }
            let shelf = app.state::<Shelf>();
            let mut pending = shelf.pending.lock().unwrap();
            pending.retain(|p| p.at.elapsed().as_secs() < 5);
            if pending.len() < 8 {
                pending.push(Pending {
                    label: label.clone(),
                    event: msg.event,
                    index: msg.index,
                    at: Instant::now(),
                    targets,
                });
            }
            Ok(())
        }));
        let mut token = 0;
        web.add_WebMessageReceived(&handler, &mut token).unwrap();
    })
}

#[test]
fn atomic_drop() {
    let shelf = Shelf::default();
    let id = "a".repeat(36);
    let target = || link("https://example.test/").unwrap();
    assert!(link("file:///C:/example").is_none());
    assert!(shelf.insert(&id, None, vec![target()]));
    assert!(!shelf.insert(&id, None, vec![target()]));
    assert!(!shelf.insert(&"b".repeat(36), None, (0..40).map(|_| target()).collect()));
    assert_eq!(shelf.shown().as_array().unwrap().len(), 1);
}
