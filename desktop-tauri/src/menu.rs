use crate::{role, shell, valid, windows::Windows, Trial};
use ::windows::{
    core::HSTRING,
    Win32::{Foundation::POINT, UI::WindowsAndMessaging::*},
};
use serde_json::{json, Value};
use tauri::{Manager, WebviewWindow};

struct Popup(HMENU);
impl Drop for Popup {
    fn drop(&mut self) {
        unsafe {
            let _ = DestroyMenu(self.0);
        }
    }
}

type Row<'a> = (usize, &'a str, bool, bool);
pub const GROUP: usize = 90;
const SIDE: usize = 91;
const MONITOR: usize = 92;
pub const APPS: usize = 93;
const SIDES: [(&str, &str); 4] = [
    ("bottom", "아래"),
    ("top", "위"),
    ("left", "왼쪽"),
    ("right", "오른쪽"),
];
pub fn choose(
    w: &WebviewWindow,
    items: Vec<Row<'static>>,
    skip: Option<&str>,
) -> Result<(i32, Option<String>), &'static str> {
    let groups = w.state::<crate::pins::Shelf>().groups(skip);
    let prefs = w
        .state::<Windows>()
        .preferences
        .lock()
        .unwrap()
        .dock
        .clone();
    let mut choices = vec![];
    for (i, (side, label)) in SIDES.iter().enumerate() {
        choices.push((
            SIDE,
            200 + i,
            label.to_string(),
            prefs
                .get("side")
                .and_then(Value::as_str)
                .unwrap_or("bottom")
                == *side,
        ));
    }
    let mut displays = vec![];
    if items.iter().any(|row| row.0 == MONITOR) {
        displays = crate::dock::layout::displays(w.app_handle());
        let selected = crate::dock::layout::selected(&displays, &prefs);
        choices.push((MONITOR, 300, "주 모니터".into(), selected.is_none()));
        for (index, m) in displays.iter().take(64).enumerate() {
            let size = m.screen;
            let name = m.name.replace('&', "&&");
            choices.push((
                MONITOR,
                301 + index,
                format!("{}. {name} ({}×{})", index + 1, size.width, size.height),
                selected == Some(m.id),
            ));
        }
    }
    let (tx, rx) = std::sync::mpsc::channel();
    let display = move |owner| {
        let result = popup_with_groups(owner, &items, &groups, &choices).and_then(|n| match n {
            1000 => Ok((GROUP as i32, Some("new".into()))),
            1001.. => groups
                .get((n - 1001) as usize)
                .map(|(id, _)| (GROUP as i32, Some(id.clone())))
                .ok_or("group"),
            _ => Ok((n, None)),
        });
        let _ = tx.send(result);
    };
    if crate::tray::available(w.app_handle()) {
        crate::tray::popup(w.app_handle(), Box::new(display))?;
    } else {
        let owner = w.hwnd().map_err(|_| "closed")?.0 as usize;
        w.run_on_main_thread(move || display(::windows::Win32::Foundation::HWND(owner as _)))
            .map_err(|_| "menu")?;
    }
    let result = rx
        .recv_timeout(std::time::Duration::from_secs(120))
        .map_err(|_| "menu")??;
    crate::authorize(w, role(w))?;
    if (301..=364).contains(&result.0) {
        let monitor = displays.get((result.0 - 301) as usize).ok_or("monitor")?;
        shell::change(w.app_handle(), &json!({"displayId":monitor.id}), false)?;
        return Ok((0, None));
    }
    Ok(result)
}

pub fn popup(
    owner: ::windows::Win32::Foundation::HWND,
    items: &[Row],
    apps: &[(String, String)],
) -> Result<i32, &'static str> {
    let choices: Vec<_> = apps
        .iter()
        .enumerate()
        .map(|(i, (_, label))| (APPS, 100 + i, label.clone(), false))
        .collect();
    popup_with_groups(owner, items, &[], &choices)
}

fn popup_with_groups(
    owner: ::windows::Win32::Foundation::HWND,
    items: &[Row],
    groups: &[(String, String)],
    choices: &[(usize, usize, String, bool)],
) -> Result<i32, &'static str> {
    unsafe {
        let popup = Popup(CreatePopupMenu().map_err(|_| "menu")?);
        for &(id, title, enabled, checked) in items {
            if matches!(id, SIDE | MONITOR | APPS) {
                let sub = Popup(CreatePopupMenu().map_err(|_| "menu")?);
                for (_, action, name, on) in choices.iter().filter(|(key, ..)| *key == id) {
                    AppendMenuW(
                        sub.0,
                        if *on {
                            MF_STRING | MF_CHECKED
                        } else {
                            MF_STRING
                        },
                        *action,
                        &HSTRING::from(name),
                    )
                    .map_err(|_| "menu")?;
                }
                AppendMenuW(popup.0, MF_POPUP, sub.0 .0 as usize, &HSTRING::from(title))
                    .map_err(|_| "menu")?;
                std::mem::forget(sub);
                continue;
            }
            if id == GROUP {
                let sub = Popup(CreatePopupMenu().map_err(|_| "menu")?);
                for (i, (_, name)) in groups.iter().enumerate() {
                    AppendMenuW(sub.0, MF_STRING, 1001 + i, &HSTRING::from(name))
                        .map_err(|_| "group")?;
                }
                if !groups.is_empty() {
                    AppendMenuW(sub.0, MF_SEPARATOR, 0, None).map_err(|_| "menu")?;
                }
                AppendMenuW(sub.0, MF_STRING, 1000, ::windows::core::w!("새 폴더"))
                    .map_err(|_| "menu")?;
                AppendMenuW(popup.0, MF_POPUP, sub.0 .0 as usize, &HSTRING::from(title))
                    .map_err(|_| "menu")?;
                std::mem::forget(sub); // 부모 메뉴가 함께 해제한다.
                continue;
            }
            let mut flags = if id == 0 { MF_SEPARATOR } else { MF_STRING };
            if !enabled {
                flags |= MF_GRAYED;
            }
            if checked {
                flags |= MF_CHECKED;
            }
            AppendMenuW(popup.0, flags, id, &HSTRING::from(title)).map_err(|_| "item")?;
        }
        let mut pt = POINT::default();
        // 숨김 데스크톱은 입력 커서가 없으므로 메뉴 시험에만 고정 위치를 쓴다.
        if cfg!(debug_assertions) && std::env::var_os("RELAY_HIDDEN_DESKTOP").is_some() {
            pt = POINT { x: 100, y: 100 };
        } else {
            GetCursorPos(&mut pt).map_err(|_| "cursor")?;
        }
        Ok(TrackPopupMenu(
            popup.0,
            TPM_RETURNCMD | TPM_RIGHTBUTTON | TPM_NONOTIFY,
            pt.x,
            pt.y,
            None,
            owner,
            None,
        )
        .0)
    }
}

pub fn show(w: &WebviewWindow, data: &Value) -> Result<Value, &'static str> {
    let app = w.app_handle();
    let trial = app.state::<Trial>();
    let windows = app.state::<Windows>();
    let prefs = windows.preferences.lock().unwrap().clone();
    let top = prefs.dock.get("alwaysOnTop") != Some(&Value::Bool(false));
    let auto = prefs.dock.get("autoHide") == Some(&Value::Bool(true));
    let sep = (0, "", true, false);
    let id = data["app"].as_str().filter(|name| valid(name));
    let target = id.and_then(|id| trial.window(app, &format!("app-{id}")));
    let items = if let Some(pin) = data["pin"].as_str() {
        let pins = app.state::<crate::pins::Shelf>().shown();
        let item = pins
            .as_array()
            .and_then(|list| list.iter().find(|p| p["id"] == pin))
            .ok_or("pin")?;
        let mut items = vec![];
        if item["kind"] == "group" {
            items.push((
                11,
                "폴더 풀기",
                item["items"]
                    .as_array()
                    .is_some_and(|items| !items.is_empty()),
                false,
            ));
        } else {
            items.push((
                13,
                if item["kind"] == "folder" {
                    "탐색기에서 열기"
                } else {
                    "열기"
                },
                true,
                false,
            ));
            items.push((14, "파일 위치 열기", true, false));
            items.push(sep);
            items.push((GROUP, "폴더에 넣기", true, false));
        }
        items.push((15, "이름 바꾸기…", true, false));
        items.push((12, "독바에서 빼기", true, false));
        items
    } else if id.is_some() {
        vec![
            (
                1,
                if target.is_some() {
                    "앞으로 가져오기"
                } else {
                    "열기"
                },
                true,
                false,
            ),
            (
                2,
                "최소화",
                target
                    .as_ref()
                    .is_some_and(|w| !w.is_minimized().unwrap_or(true)),
                false,
            ),
            (3, "닫기", target.is_some(), false),
            sep,
            (4, "창 자리 되돌리기", true, false),
            sep,
            (GROUP, "폴더에 넣기", true, false),
            (5, "독바에서 빼기", true, false),
        ]
    } else {
        vec![
            (6, "통합 화면으로 바꾸기", true, false),
            (7, "독바 설정…", true, false),
            sep,
            (8, "항상 위", true, top),
            (9, "자동 숨김", true, auto),
            (SIDE, "위치", true, false),
            (MONITOR, "모니터", true, false),
            sep,
            (16, "바로 가기 추가…", true, false),
            (17, "PC 폴더 추가…", true, false),
            (18, "새 폴더", true, false),
            sep,
            (
                19,
                "앱 창 모두 닫기",
                app.webview_windows()
                    .values()
                    .any(|p| role(p).starts_with("app-")),
                false,
            ),
            (20, "설정…", true, false),
            sep,
            (
                10,
                if trial.live {
                    "서버 설정…"
                } else {
                    "시험 서버 설정…"
                },
                true,
                false,
            ),
            (
                21,
                match (trial.live, crate::stage::staging().is_some()) {
                    (false, _) => "Relay Preview 종료",
                    (true, false) => "Relay 종료",
                    (true, true) => "Relay 시험 종료",
                },
                crate::tray::available(app),
                false,
            ),
        ]
    };
    let (selected, group) = choose(w, items, None)?;
    if let Some(group) = group {
        return crate::pins::update(
            w,
            "into",
            &json!({"pin":data["pin"],"app":id,"group":group}),
        );
    }
    match selected {
        1 => {
            crate::open(app, id.ok_or("app")?)?;
        }
        2 => target.ok_or("closed")?.minimize().map_err(|_| "closed")?,
        3 => target.ok_or("closed")?.close().map_err(|_| "closed")?,
        4 => windows.reset_one(app, id.ok_or("app")?)?,
        5 => {
            let mut hidden = prefs
                .dock
                .get("hidden")
                .and_then(Value::as_array)
                .cloned()
                .unwrap_or_default();
            hidden.push(json!(id));
            shell::change(app, &json!({"hidden":hidden}), false)?;
        }
        6 => shell::change(app, &json!({"mode":"desktop"}), false)?,
        7 => shell::change(app, &json!({"settings":true}), false)?,
        8 => shell::change(app, &json!({"alwaysOnTop":!top}), false)?,
        9 => shell::change(app, &json!({"autoHide":!auto}), false)?,
        10 => {
            if let Some(main) = trial.window(app, "main") {
                if role(&main) == "main" {
                    crate::switch::open_port(&main)?;
                }
            }
        }
        16 | 17 => {
            return crate::pins::pick(w, &json!({"kind":if selected==16{"file"}else{"folder"}}))
        }
        18 => return crate::pins::update(w, "group", &json!({})),
        19 => {
            for page in app
                .webview_windows()
                .values()
                .filter(|p| role(p).starts_with("app-"))
            {
                let _ = page.close();
            }
        }
        20 => {
            crate::open(app, "settings")?;
        }
        21 => {
            crate::tray::request_quit(app);
        }
        200..=203 => shell::change(
            app,
            &json!({"side":SIDES[(selected-200) as usize].0}),
            false,
        )?,
        300 => shell::change(app, &json!({"displayId":null}), false)?,
        11 => return crate::pins::update(w, "ungroup", data),
        12 => return crate::pins::update(w, "remove", data),
        14 => crate::pins::stack::reveal_pin(w, data["pin"].as_str().ok_or("pin")?)?,
        15 => {
            shell::change(app, &json!({"settings":true}), false)?;
            let page = trial.window(app, "panel").ok_or("panel")?;
            crate::switch::ready(
                &page,
                "document.documentElement.dataset.previewReady==='panel'",
            )?;
            let mut state = shell::panel_state(app);
            state["focus"] = json!({"section":"items","id":data["pin"]});
            page.eval(format!(
                "dispatchEvent(new CustomEvent('relay:panel-state',{{detail:{state}}}))"
            ))
            .map_err(|_| "panel")?;
        }
        13 => return crate::pins::stack::open_external(w, data["pin"].as_str().ok_or("pin")?),
        _ => {}
    }
    Ok(Value::Null)
}
