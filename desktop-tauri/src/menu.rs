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

fn choose(w: &WebviewWindow, items: &[(usize, &str, bool, bool)]) -> Result<i32, &'static str> {
    let owner = w.hwnd().map_err(|_| "closed")?;
    popup(owner, items)
}

pub fn popup(
    owner: ::windows::Win32::Foundation::HWND,
    items: &[(usize, &str, bool, bool)],
) -> Result<i32, &'static str> {
    unsafe {
        let popup = Popup(CreatePopupMenu().map_err(|_| "menu")?);
        for &(id, title, enabled, checked) in items {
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
        GetCursorPos(&mut pt).map_err(|_| "cursor")?;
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
            items.push((11, "폴더 풀기", true, false));
        } else {
            items.push((13, "열기", true, false));
        }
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
            (5, "독바에서 빼기", true, false),
        ]
    } else {
        vec![
            (6, "통합 화면으로 바꾸기", true, false),
            (7, "독바 설정…", true, false),
            sep,
            (8, "항상 위", true, top),
            (9, "자동 숨김", true, auto),
            sep,
            (10, "서버 포트 변경…", true, false),
        ]
    };
    let (tx, rx) = std::sync::mpsc::channel();
    let page = w.clone();
    w.run_on_main_thread(move || {
        let _ = tx.send(choose(&page, &items));
    })
    .map_err(|_| "menu")?;
    let selected = rx.recv().map_err(|_| "menu")??;
    crate::authorize(w, "dock")?;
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
        11 => return crate::pins::update(w, "ungroup", data),
        12 => return crate::pins::update(w, "remove", data),
        13 => return crate::pins::stack::open_external(w, data["pin"].as_str().ok_or("pin")?),
        _ => {}
    }
    Ok(Value::Null)
}
