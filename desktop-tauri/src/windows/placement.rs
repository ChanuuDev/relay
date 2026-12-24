use super::{PhysicalPosition, Place, WebviewWindow};
use ::windows::Win32::{
    Foundation::{HWND, RECT},
    UI::{
        HiDpi::{AdjustWindowRectExForDpi, GetDpiForWindow},
        WindowsAndMessaging::{
            GetWindowLongW, GetWindowPlacement, GWL_EXSTYLE, GWL_STYLE, WINDOWPLACEMENT,
            WINDOW_EX_STYLE, WINDOW_STYLE, WPF_RESTORETOMAXIMIZED, WS_CAPTION, WS_MAXIMIZE,
            WS_MINIMIZE,
        },
    },
};

impl Place {
    // 웹의 openPopout과 같은 간격을 쓰되 현재 창의 실제 화면 좌표에서 계산한다.
    pub(super) fn near_source(w: &WebviewWindow, width: u32, height: u32) -> Option<Self> {
        if !w.is_visible().ok()? || w.is_minimized().ok()? {
            return None;
        }
        let pt = w.outer_position().ok()?;
        let size = w.outer_size().ok()?;
        let scale = w.scale_factor().ok()?;
        let offset = |room: u32, length: u32, gap: f64| {
            ((room as f64 - length as f64) / 2. + gap * scale)
                .max(24. * scale)
                .round() as i32
        };
        Some(Self {
            x: (pt.x + offset(size.width, width, 48.)).clamp(-32000, 32000),
            y: (pt.y + offset(size.height, height, 36.)).clamp(-32000, 32000),
            width,
            height,
            maximized: false,
        })
    }

    pub(super) fn read(w: &WebviewWindow) -> Option<Self> {
        if !w.is_visible().ok()? {
            return None;
        }
        let hwnd = HWND(w.hwnd().ok()?.0);
        let mut placement = WINDOWPLACEMENT {
            length: std::mem::size_of::<WINDOWPLACEMENT>() as u32,
            ..Default::default()
        };
        let mut frame = RECT::default();
        // 이동 직후 최대화해도 Windows는 복원할 바깥 사각형을 갖고 있다.
        // 다시 열 때는 웹 제목 표시줄이 준비되기 전, 기본 제목이 있는 창에 안쪽 크기를 적용한다.
        // 저장할 때도 그 프레임을 빼야 열 때마다 제목과 테두리만큼 커지지 않는다.
        unsafe {
            GetWindowPlacement(hwnd, &mut placement).ok()?;
            let style = WINDOW_STYLE(GetWindowLongW(hwnd, GWL_STYLE) as u32);
            let ex = WINDOW_EX_STYLE(GetWindowLongW(hwnd, GWL_EXSTYLE) as u32);
            AdjustWindowRectExForDpi(
                &mut frame,
                (style | WS_CAPTION) & !(WS_MAXIMIZE | WS_MINIMIZE),
                false,
                ex,
                GetDpiForWindow(hwnd),
            )
            .ok()?;
        }
        let r = placement.rcNormalPosition;
        let monitor = w.current_monitor().ok()??;
        let work = monitor.work_area().position;
        let origin = monitor.position();
        let place = Self {
            x: r.left + work.x - origin.x,
            y: r.top + work.y - origin.y,
            width: (r.right - r.left - (frame.right - frame.left))
                .try_into()
                .ok()?,
            height: (r.bottom - r.top - (frame.bottom - frame.top))
                .try_into()
                .ok()?,
            maximized: w.is_maximized().ok()?
                || (w.is_minimized().ok()? && placement.flags.contains(WPF_RESTORETOMAXIMIZED)),
        };
        place.valid_size().then_some(place)
    }

    pub(super) fn valid_size(self) -> bool {
        (1..=32000).contains(&self.width) && (1..=32000).contains(&self.height)
    }

    pub(super) fn visible(self, x: i32, y: i32, width: u32, height: u32) -> bool {
        let dx = i64::from(self.x) - i64::from(x);
        let dy = i64::from(self.y) - i64::from(y);
        self.valid_size()
            && dy >= -8
            && dy < i64::from(height) - 24
            && (dx + i64::from(self.width)).min(i64::from(width)) - dx.max(0) >= 120
            && (dy + i64::from(self.height)).min(i64::from(height)) - dy.max(0) >= 48
    }

    pub(super) fn avoid_overlap(
        &mut self,
        taken: &[PhysicalPosition<i32>],
        visible: impl Fn(Self) -> bool,
    ) {
        for step in 0..=taken.len() as i32 {
            for direction in [1, -1] {
                let d = step * direction * 28;
                let candidate = Self {
                    x: self.x.saturating_add(d),
                    y: self.y.saturating_add(d),
                    ..*self
                };
                if visible(candidate)
                    && !taken
                        .iter()
                        .any(|p| p.x == candidate.x && p.y == candidate.y)
                {
                    *self = candidate;
                    return;
                }
            }
        }
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn title_and_overlap_limits_on_left_monitor() {
        let fits = |x, y| {
            Place {
                x,
                y,
                width: 600,
                height: 400,
                maximized: false,
            }
            .visible(-1920, 0, 1920, 1080)
        };
        assert!(fits(-120, -8));
        assert!(!fits(-119, -8));
        assert!(!fits(-120, -9));
        assert!(fits(-120, 1032));
        assert!(!fits(-120, 1033));
        assert!(!fits(i32::MIN, i32::MAX));
    }

    #[test]
    fn cascade_stays_reachable() {
        let mut p = Place {
            x: 900,
            y: 700,
            width: 500,
            height: 500,
            maximized: false,
        };
        p.avoid_overlap(&[PhysicalPosition::new(900, 700)], |p| {
            p.visible(0, 0, 1024, 768)
        });
        assert_eq!((p.x, p.y), (872, 672));
    }
}
