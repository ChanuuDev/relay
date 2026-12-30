use serde::{Deserialize, Serialize};
pub mod icons;
pub mod stack;
mod storage;
use serde_json::{json, Value};
use std::{path::PathBuf, sync::Mutex, time::Instant};
pub use storage::pick;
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
    root: Option<PathBuf>,
    pins: Mutex<Vec<Pin>>,
    images: Mutex<std::collections::HashMap<String, String>>,
    pending: Mutex<Vec<Pending>>,
}
struct Pending {
    at: Instant,
    label: String,
    group: Option<String>,
    event: String,
    index: Option<usize>,
    targets: Vec<Target>,
}
#[derive(Clone, PartialEq, Serialize, Deserialize)]
struct Pin {
    id: String,
    parent: Option<String>,
    name: Option<String>,
    target: Target,
}
#[derive(Clone, PartialEq, Serialize, Deserialize)]
enum Target {
    Shortcut(PathBuf),
    Group,
    App(String),
    File(PathBuf),
    Link(Url),
}

// 저장된 부모 관계를 따라가며 순환과 지나치게 깊은 트리를 차단한다.
fn valid_tree(pins: &[Pin]) -> bool {
    let groups: std::collections::HashMap<_, _> = pins
        .iter()
        .filter(|p| matches!(p.target, Target::Group))
        .map(|p| (p.id.as_str(), p.parent.as_deref()))
        .collect();
    pins.iter().all(|pin| {
        let mut parent = pin.parent.as_deref();
        for _ in 0..32 {
            let Some(id) = parent else { return true };
            let Some(next) = groups.get(id) else {
                return false;
            };
            parent = *next;
        }
        parent.is_none()
    })
}

fn fits(pins: &[Pin]) -> bool {
    let mut counts = std::collections::HashMap::new();
    for pin in pins {
        let count = counts.entry(pin.parent.as_deref()).or_insert(0);
        *count += 1;
        if *count > if pin.parent.is_some() { 60 } else { 40 } {
            return false;
        }
    }
    true
}

impl Shelf {
    pub fn dock_count(&self, apps: &[(String, String)], hidden: &[Value]) -> f64 {
        let pins = self.pins.lock().unwrap();
        let visible = apps
            .iter()
            .filter(|(id, _)| {
                !hidden.iter().any(|item| item == id)
                    && !pins
                        .iter()
                        .any(|p| matches!(&p.target, Target::App(app) if app == id))
            })
            .count();
        let count = pins.iter().filter(|p| p.parent.is_none()).count();
        (visible + count) as f64 + if count > 0 { 0.25 } else { 0. }
    }

    pub fn reset_page(&self, label: &str) {
        self.pending
            .lock()
            .unwrap()
            .retain(|item| item.label != label);
    }

    pub fn groups(&self, skip: Option<&str>) -> Vec<(String, String)> {
        self.pins
            .lock()
            .unwrap()
            .iter()
            .filter(|p| matches!(p.target, Target::Group) && Some(p.id.as_str()) != skip)
            .map(|p| {
                (
                    p.id.clone(),
                    p.name.as_deref().unwrap_or("새 폴더").replace('&', "&&"),
                )
            })
            .collect()
    }
    pub fn shown(&self) -> Value {
        let pins = self.pins.lock().unwrap();
        let images = self.images.lock().unwrap();
        let show = |pin: &Pin| -> Value {
            let (kind, default) = match &pin.target {
                Target::Group => ("group", "새 폴더"),
                Target::App(app) => return json!({"kind":"app","id":pin.id,"app":app}),
                Target::Shortcut(path) => (
                    "file",
                    path.file_stem()
                        .and_then(|s| s.to_str())
                        .unwrap_or("바로가기"),
                ),
                Target::File(path) => (
                    if path.is_dir() { "folder" } else { "file" },
                    path.file_name().and_then(|s| s.to_str()).unwrap_or("파일"),
                ),
                Target::Link(url) => ("file", url.host_str().unwrap_or("링크")),
            };
            json!({"id":pin.id,"kind":kind,"name":pin.name.as_deref().unwrap_or(default),"icon":images.get(&pin.id)})
        };
        fn children(pins: &[Pin], parent: Option<&str>, show: &impl Fn(&Pin) -> Value) -> Value {
            Value::Array(
                pins.iter()
                    .filter(|p| p.parent.as_deref() == parent)
                    .map(|p| {
                        let mut obj = show(p);
                        if matches!(p.target, Target::Group) {
                            obj["items"] = children(pins, Some(&p.id), show);
                        }
                        obj
                    })
                    .collect(),
            )
        }
        children(&pins, None, &show)
    }

    // 한 번의 드롭으로 두 항목을 묶을 때도 저장과 화면 갱신은 한 번만 한다.
    fn put_in(pins: &mut Vec<Pin>, data: &Value, parent: &str) -> Result<(), &'static str> {
        let mut pin = if let Some(app) = data["app"].as_str() {
            if !crate::valid(app) || matches!(app, "command" | "youtube") {
                return Err("app");
            }
            if let Some(i) = pins
                .iter()
                .position(|p| matches!(&p.target,Target::App(a) if a==app))
            {
                pins.remove(i)
            } else {
                Pin {
                    id: format!("app-{app}"),
                    target: Target::App(app.into()),
                    parent: None,
                    name: None,
                }
            }
        } else {
            let id = data["pin"]
                .as_str()
                .or_else(|| data["id"].as_str())
                .ok_or("pin")?;
            let i = pins.iter().position(|p| p.id == id).ok_or("pin")?;
            pins.remove(i)
        };
        pin.parent = Some(parent.to_owned());
        pins.push(pin);
        Ok(())
    }

    fn edit(&self, action: &str, data: &Value) -> Result<Option<String>, &'static str> {
        let mut saved = self.pins.lock().unwrap();
        let mut pins = saved.clone();
        let id = data["id"]
            .as_str()
            .or_else(|| data["pin"].as_str())
            .unwrap_or("");
        let mut parent = data["into"].as_str().or_else(|| data["group"].as_str());
        let mut created = None;
        if action == "group" || (action == "into" && parent == Some("new")) {
            let n = (1..=pins.len() + 1)
                .find(|n| !pins.iter().any(|p| p.id == format!("group-{n}")))
                .ok_or("full")?;
            let id = format!("group-{n}");
            let at = data["target"]["pin"]
                .as_str()
                .and_then(|id| pins.iter().position(|p| p.id == id && p.parent.is_none()))
                .unwrap_or(pins.len());
            pins.insert(
                at,
                Pin {
                    id: id.clone(),
                    target: Target::Group,
                    parent: None,
                    name: Some(if n == 1 {
                        "새 폴더".into()
                    } else {
                        format!("새 폴더 {n}")
                    }),
                },
            );
            created = Some(id);
            parent = created.as_deref();
        }
        if parent.is_some_and(|g| {
            !pins
                .iter()
                .any(|p| p.id == g && matches!(p.target, Target::Group))
        }) {
            return Err("group");
        }
        match action {
            "arrange" => {
                let ids = data["ids"].as_array().ok_or("ids")?;
                let roots = pins.iter().filter(|p| p.parent.is_none());
                if ids.len() != roots.clone().count()
                    || roots
                        .into_iter()
                        .any(|p| !ids.iter().any(|v| v.as_str() == Some(&p.id)))
                {
                    return Err("ids");
                }
                pins.sort_by_key(|p| {
                    ids.iter()
                        .position(|v| v.as_str() == Some(&p.id))
                        .unwrap_or(ids.len())
                });
            }
            "group" => {}
            "app" | "into" | "put" if parent.is_some() => {
                let parent = parent.unwrap();
                if let Some(target) = data.get("target") {
                    if action != "into" || created.is_none() {
                        return Err("invalid");
                    }
                    Self::put_in(&mut pins, target, parent)?;
                }
                Self::put_in(&mut pins, data, parent)?;
                if data.get("target").is_some()
                    && pins
                        .iter()
                        .filter(|p| p.parent.as_deref() == Some(parent))
                        .count()
                        != 2
                {
                    return Err("invalid");
                }
            }
            _ => {
                let i = pins.iter().position(|p| p.id == id).ok_or("pin")?;
                let group = matches!(pins[i].target, Target::Group);
                match action {
                    "rename" => {
                        if matches!(pins[i].target, Target::App(_)) {
                            return Err("pin");
                        }
                        let raw = data["name"].as_str().ok_or("name")?;
                        if raw.chars().any(char::is_control) {
                            return Err("name");
                        }
                        let name = raw.split_whitespace().collect::<Vec<_>>().join(" ");
                        if name.is_empty() || name.chars().count() > 60 {
                            return Err("name");
                        }
                        pins[i].name = Some(name);
                    }
                    "remove" => {
                        let mut removed = std::collections::HashSet::from([id.to_owned()]);
                        loop {
                            let count = removed.len();
                            for pin in &pins {
                                if pin.parent.as_ref().is_some_and(|p| removed.contains(p)) {
                                    removed.insert(pin.id.clone());
                                }
                            }
                            if removed.len() == count {
                                break;
                            }
                        }
                        pins.retain(|p| !removed.contains(&p.id));
                    }
                    "ungroup" if group => {
                        let outer = pins[i].parent.clone();
                        let mut leaves = vec![];
                        pins.retain_mut(|p| {
                            if p.parent.as_deref() != Some(id) {
                                return true;
                            }
                            if outer.is_some() || !matches!(p.target, Target::App(_)) {
                                p.parent = outer.clone();
                                leaves.push(p.clone());
                            }
                            false
                        });
                        let at = pins.iter().position(|p| p.id == id).ok_or("group")?;
                        pins.splice(at..=at, leaves);
                    }
                    "put" => {
                        let mut pin = pins.remove(i);
                        if !matches!(pin.target, Target::App(_)) {
                            pin.parent = None;
                            let index = data["index"].as_u64().unwrap_or(u64::MAX) as usize;
                            let at = pins
                                .iter()
                                .enumerate()
                                .filter(|(_, p)| p.parent.is_none())
                                .nth(index)
                                .map(|(idx, _)| idx)
                                .unwrap_or(pins.len());
                            pins.insert(at, pin);
                        }
                    }
                    _ => return Err("invalid"),
                }
            }
        }
        if !valid_tree(&pins) {
            return Err("group");
        }
        if !fits(&pins) {
            return Err("full");
        }
        self.save(&saved, &pins).map_err(|_| "save")?;
        *saved = pins;
        Ok((action == "group").then_some(created).flatten())
    }

    fn insert(
        &self,
        event: &str,
        group: Option<String>,
        index: Option<usize>,
        targets: Vec<Target>,
    ) -> bool {
        let mut saved = self.pins.lock().unwrap();
        let mut pins = saved.clone();
        if group.as_ref().is_some_and(|g| {
            !pins
                .iter()
                .any(|p| p.id == *g && matches!(p.target, Target::Group))
        }) {
            return false;
        }
        let roots = pins.iter().enumerate().filter(|(_, p)| p.parent.is_none());
        if index.is_some_and(|n| n > roots.clone().count()) {
            return false;
        }
        let at = index
            .and_then(|n| roots.into_iter().nth(n).map(|(i, _)| i))
            .unwrap_or(pins.len());
        if targets.is_empty()
            || at > pins.len()
            || event.len() != 36
            || !event.bytes().all(|b| b.is_ascii_hexdigit() || b == b'-')
            || pins.iter().any(|p| p.id.starts_with(event))
        {
            return false;
        }
        let mut at = at;
        for (n, target) in targets.into_iter().enumerate() {
            let old = pins
                .iter()
                .position(|p| p.parent == group && p.target.same_path(&target));
            let pin = if let Some(i) = old {
                if i < at {
                    at -= 1;
                }
                pins.remove(i)
            } else {
                Pin {
                    id: format!("{event}-{n}"),
                    parent: group.clone(),
                    name: None,
                    target,
                }
            };
            pins.insert(at, pin);
            at += 1;
        }
        if !valid_tree(&pins) || !fits(&pins) || self.save(&saved, &pins).is_err() {
            return false;
        }
        *saved = pins;
        true
    }
}

#[derive(Deserialize)]
struct DropMessage {
    group: Option<String>,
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
    if item.at.elapsed().as_secs() >= 5
        || !shelf.insert(&event, item.group, item.index, item.targets)
    {
        return Err("expired or full");
    }
    refresh(&window);
    Ok(())
}

pub fn update(window: &WebviewWindow, action: &str, data: &Value) -> Result<Value, &'static str> {
    let created = match window.state::<Shelf>().edit(action, data) {
        Ok(created) => created,
        Err(reason) => {
            publish(window.app_handle());
            return Err(reason);
        }
    };
    let focus = (crate::role(window) == "panel" && action == "group")
        .then_some(created)
        .flatten()
        .map(|id| json!({"section":"items","id":id}));
    refresh_with(window, focus);
    Ok(Value::Null)
}
fn refresh(window: &WebviewWindow) {
    refresh_with(window, None);
}
fn refresh_with(window: &WebviewWindow, focus: Option<Value>) {
    let app = window.app_handle();
    if crate::role(window) != "stack" {
        stack::fold(app);
    }
    publish_with(app, focus);
    crate::dock::layout::request();
    icons::pins(app);
}

fn publish(app: &tauri::AppHandle) {
    publish_with(app, None);
}

fn publish_with(app: &tauri::AppHandle, focus: Option<Value>) {
    let shelf = app.state::<Shelf>();
    let trial = app.state::<crate::Trial>();
    if let Some(dock) = trial.window(app, "dock") {
        let pins = shelf.shown();
        let _ = dock.eval(format!(
            "dispatchEvent(new CustomEvent('relay:dock-items',{{detail:{{pins:{pins}}}}}))"
        ));
    }
    if let Some(panel) = trial.window(app, "panel") {
        let mut detail = crate::shell::panel_state(app);
        if let Some(focus) = focus {
            detail["focus"] = focus;
        }
        let _ = panel.eval(format!(
            "dispatchEvent(new CustomEvent('relay:panel-state',{{detail:{detail}}}))"
        ));
    }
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
                    targets.push(storage::file_target(path));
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
                    group: msg.group,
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
    assert!(shelf.insert(&id, None, None, vec![target()]));
    assert!(!shelf.insert(&id, None, None, vec![target()]));
    assert!(!shelf.insert(
        &"b".repeat(36),
        None,
        None,
        (0..40).map(|_| target()).collect()
    ));
    assert_eq!(shelf.shown().as_array().unwrap().len(), 1);
}

#[test]
fn combined_drop_persists_nested_groups_and_removes_descendants() {
    let root = std::env::temp_dir().join(format!("relay-dock-{:?}", unsafe {
        windows::Win32::System::Com::CoCreateGuid().unwrap()
    }));
    std::fs::create_dir(&root).unwrap();
    let shelf = Shelf::load(root.clone()).unwrap();
    let pair = json!({"app":"notes","group":"new","target":{"app":"chat"}});
    shelf.edit("into", &pair).unwrap();
    let before = shelf.shown();
    assert_eq!(before[0]["items"][0]["app"], "chat");
    assert_eq!(before[0]["items"][1]["app"], "notes");
    assert!(shelf
        .edit(
            "into",
            &json!({"pin":"absent","group":"new","target":{"app":"chat"}})
        )
        .is_err());
    assert_eq!(shelf.shown(), before);
    let id = "a".repeat(36);
    assert!(shelf.insert(
        &id,
        None,
        None,
        vec![link("https://example.test/").unwrap()]
    ));
    shelf
        .edit(
            "into",
            &json!({"app":"settings","group":"new","target":{"pin":format!("{id}-0")}}),
        )
        .unwrap();
    shelf
        .edit("into", &json!({"pin":"group-1","group":"group-2"}))
        .unwrap();
    let saved = shelf.shown();
    assert_eq!(saved[0]["items"][2], before[0]);
    let reload = Shelf::load(root.clone()).unwrap();
    assert_eq!(reload.shown(), saved);
    assert!(reload
        .edit("into", &json!({"pin":"group-2","group":"group-1"}))
        .is_err());
    reload.edit("remove", &json!({"id":"group-2"})).unwrap();
    assert!(Shelf::load(root.clone())
        .unwrap()
        .pins
        .lock()
        .unwrap()
        .is_empty());
    std::fs::remove_dir_all(root).unwrap();
}

#[test]
fn regroup_preserves_targets_and_order() {
    let shelf = Shelf::default();
    shelf.edit("group", &json!({})).unwrap();
    let group = shelf.shown()[0]["id"].as_str().unwrap().to_owned();
    shelf
        .edit("app", &json!({"app":"notes","into":group}))
        .unwrap();
    let link_target = || link("https://example.test/").unwrap();
    assert!(shelf.insert(
        &"a".repeat(36),
        Some(group.clone()),
        None,
        vec![link_target()]
    ));
    assert!(shelf.insert(&"b".repeat(36), None, Some(0), vec![link_target()]));
    let first = shelf.shown()[0]["id"].clone();
    assert!(shelf
        .edit("arrange", &json!({"ids":[first,first]}))
        .is_err());
    shelf
        .edit("arrange", &json!({"ids":[group,first]}))
        .unwrap();
    assert_eq!(shelf.shown()[0]["items"].as_array().unwrap().len(), 2);
    assert!(shelf
        .edit("into", &json!({"pin":group,"group":group}))
        .is_err());
    shelf.edit("ungroup", &json!({"id":group})).unwrap();
    let shown = shelf.shown();
    assert_eq!(shown.as_array().unwrap().len(), 2);
    assert_eq!(shown[1]["id"], first);
    assert_eq!(shown[0]["id"], format!("{}-0", "a".repeat(36)));
}

#[test]
fn ungroup_overflow_keeps_all_ids_and_shortcuts() {
    let root = std::env::temp_dir().join(format!("relay-w12-{:?}", unsafe {
        windows::Win32::System::Com::CoCreateGuid().unwrap()
    }));
    std::fs::create_dir(&root).unwrap();
    let shelf = Shelf::load(root.clone()).unwrap();
    shelf.edit("group", &json!({})).unwrap();
    let group = shelf.shown()[0]["id"].as_str().unwrap().to_owned();
    let links = |count| {
        (0..count)
            .map(|i| link(&format!("https://example.test/{i}")).unwrap())
            .collect()
    };
    assert!(shelf.insert(&"a".repeat(36), Some(group.clone()), None, links(2)));
    assert!(shelf.insert(&"b".repeat(36), None, None, links(39)));
    let saved = std::fs::read(root.join("preview-dock.json")).unwrap();
    let before = shelf.shown();
    assert_eq!(shelf.edit("ungroup", &json!({"id":group})), Err("full"));
    assert_eq!(shelf.shown(), before);
    assert_eq!(
        std::fs::read(root.join("preview-dock.json")).unwrap(),
        saved
    );
    let reload = Shelf::load(root.clone()).unwrap();
    assert_eq!(reload.shown(), before);
    for pin in reload.pins.lock().unwrap().iter() {
        if let Some(path) = pin.path(&root) {
            assert!(path.is_file());
        }
    }
    std::fs::remove_dir_all(root).unwrap();
}

#[test]
fn locked_list_rolls_back_only_new_copies() {
    use std::{fs, os::windows::fs::OpenOptionsExt};
    let root = std::env::temp_dir().join(format!("relay-w14-{:?}", unsafe {
        windows::Win32::System::Com::CoCreateGuid().unwrap()
    }));
    fs::create_dir(&root).unwrap();
    let shelf = Shelf::load(root.clone()).unwrap();
    let source = root.join("source.url");
    fs::write(
        &source,
        b"[InternetShortcut]\r\nURL=https://example.test/\r\n",
    )
    .unwrap();
    assert!(shelf.insert(
        &"a".repeat(36),
        None,
        None,
        vec![Target::Shortcut(source.clone())]
    ));
    let before = shelf.shown();
    let manifest = root.join("preview-dock.json");
    let saved = fs::read(&manifest).unwrap();
    let lock = fs::OpenOptions::new()
        .read(true)
        .share_mode(1)
        .open(&manifest)
        .unwrap();
    assert!(!shelf.insert(
        &"b".repeat(36),
        None,
        None,
        vec![link("https://example.test/new").unwrap()]
    ));
    assert_eq!(shelf.shown(), before);
    assert_eq!(fs::read(&manifest).unwrap(), saved);
    assert_eq!(fs::read_dir(root.join("dock-links")).unwrap().count(), 1);
    assert_eq!(
        fs::read(
            root.join("dock-links")
                .join(format!("{}-0.url", "a".repeat(36)))
        )
        .unwrap(),
        fs::read(&source).unwrap()
    );
    drop(lock);
    fs::remove_dir_all(root).unwrap();
}

#[test]
fn rename_and_put_validation() {
    let shelf = Shelf::default();
    let g1 = shelf.edit("group", &json!({})).unwrap().unwrap();
    let g2 = shelf.edit("group", &json!({})).unwrap().unwrap();
    assert_eq!(g1, "group-1");
    assert_eq!(g2, "group-2");
    assert_eq!(
        shelf.edit("rename", &json!({"id": g1, "name": "   "})),
        Err("name")
    );
    assert_eq!(
        shelf.edit("rename", &json!({"id": g1, "name": "a\nb"})),
        Err("name")
    );
    assert_eq!(
        shelf.edit("rename", &json!({"id": g1, "name": "가".repeat(61)})),
        Err("name")
    );
    let max60 = "가".repeat(60);
    shelf.edit("rename", &json!({"id": g1, "name": max60})).unwrap();
    assert_eq!(shelf.shown()[0]["name"], max60);
    shelf
        .edit("rename", &json!({"id": g1, "name": "  작업   폴더  "}))
        .unwrap();
    assert_eq!(shelf.shown()[0]["name"], "작업 폴더");

    // P12: 앱 중복 방지 및 앱 이름 변경 거부
    shelf.edit("app", &json!({"app": "notes", "into": g1})).unwrap();
    shelf.edit("app", &json!({"app": "notes", "into": g1})).unwrap();
    assert_eq!(shelf.shown()[0]["items"].as_array().unwrap().len(), 1);
    assert_eq!(
        shelf.edit("rename", &json!({"id": "app-notes", "name": "변경"})),
        Err("pin")
    );
    assert_eq!(
        shelf.edit("app", &json!({"app": "command", "into": g1})),
        Err("app")
    );
    shelf.edit("app", &json!({"app": "notes", "into": g2})).unwrap();
    assert_eq!(shelf.shown()[0]["items"].as_array().unwrap().len(), 0);
    assert_eq!(shelf.shown()[1]["items"].as_array().unwrap().len(), 1);

    // P11/P13: 그룹 안팎 이동(index 포함), 그룹 중첩과 순환 거부, ungroup
    let target = link("https://example.test/").unwrap();
    assert!(shelf.insert(&"c".repeat(36), Some(g2.clone()), None, vec![target]));
    let leaf = format!("{}-0", "c".repeat(36));
    shelf.edit("put", &json!({"id": g1, "into": g2})).unwrap();
    assert_eq!(
        shelf.edit("put", &json!({"id": g2, "into": g1})),
        Err("group")
    );
    shelf
        .edit("put", &json!({"id": g1, "into": null, "index": 0}))
        .unwrap();
    assert_eq!(shelf.edit("ungroup", &json!({"id": leaf})), Err("invalid"));
    shelf
        .edit("put", &json!({"id": leaf, "into": null, "index": 0}))
        .unwrap();
    assert_eq!(shelf.shown()[0]["id"], leaf);
    shelf.edit("put", &json!({"id": leaf, "into": g2})).unwrap();
    shelf.edit("ungroup", &json!({"id": g2})).unwrap();
    let shown = shelf.shown();
    assert_eq!(shown.as_array().unwrap().len(), 2);
    assert_eq!(shown[0]["id"], g1);
    assert_eq!(shown[1]["id"], leaf);
}
