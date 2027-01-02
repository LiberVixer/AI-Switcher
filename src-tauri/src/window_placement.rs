use gtk::{gdk, glib, prelude::*};
use serde::{Deserialize, Serialize};
use std::cell::Cell;
use std::path::PathBuf;
use std::rc::Rc;
use std::time::Duration;

#[derive(Clone, Copy, Debug, Default, PartialEq, Eq, Deserialize, Serialize)]
struct Rect {
    x: i32,
    y: i32,
    width: i32,
    height: i32,
}

impl From<gdk::Rectangle> for Rect {
    fn from(rect: gdk::Rectangle) -> Self {
        Self {
            x: rect.x(),
            y: rect.y(),
            width: rect.width(),
            height: rect.height(),
        }
    }
}

impl Rect {
    fn fit_in(self, area: Self) -> Self {
        let width = self.width.clamp(1, area.width.max(1));
        let height = self.height.clamp(1, area.height.max(1));
        Self {
            x: area
                .x
                .saturating_add(self.x.clamp(0, (area.width - width).max(0))),
            y: area
                .y
                .saturating_add(self.y.clamp(0, (area.height - height).max(0))),
            width,
            height,
        }
    }
}

#[derive(Clone, Debug, PartialEq, Eq, Deserialize, Serialize)]
struct Monitor {
    manufacturer: Option<String>,
    model: Option<String>,
    bounds: Rect,
}

impl From<&gdk::Monitor> for Monitor {
    fn from(monitor: &gdk::Monitor) -> Self {
        Self {
            manufacturer: monitor.manufacturer().map(|name| name.to_string()),
            model: monitor.model().map(|name| name.to_string()),
            bounds: monitor.geometry().into(),
        }
    }
}

fn monitor_match(saved: &Monitor, current: &Monitor) -> Option<(u32, u64)> {
    let identity_matches = saved.model.is_some()
        && saved.model == current.model
        && saved.manufacturer == current.manufacturer;
    if !identity_matches && (saved.model.is_some() || saved.bounds != current.bounds) {
        return None;
    }
    let distance = u64::from(saved.bounds.x.abs_diff(current.bounds.x))
        + u64::from(saved.bounds.y.abs_diff(current.bounds.y))
        + u64::from(saved.bounds.width.abs_diff(current.bounds.width))
        + u64::from(saved.bounds.height.abs_diff(current.bounds.height));
    Some((u32::from(saved.bounds != current.bounds), distance))
}

#[derive(Clone, Debug, PartialEq, Eq, Deserialize, Serialize)]
pub(crate) struct Placement {
    monitor: Monitor,
    // Normal geometry is relative to the work area, so it remains useful
    // when the same display changes position in the layout.
    normal: Option<Rect>,
    maximized: bool,
    fullscreen: bool,
}

impl Placement {
    fn path() -> anyhow::Result<PathBuf> {
        Ok(crate::auth::get_config_dir()?.join("ai-switcher-window.json"))
    }

    pub(crate) fn load() -> Option<Self> {
        serde_json::from_slice(&std::fs::read(Self::path().ok()?).ok()?).ok()
    }

    fn save(&self) -> anyhow::Result<()> {
        crate::auth::write_atomic(&Self::path()?, &serde_json::to_vec(self)?)
    }

    fn restore(&self, window: &gtk::ApplicationWindow) {
        let display = window.display();
        let monitors = (0..display.n_monitors())
            .filter_map(|index| display.monitor(index).map(|monitor| (index, monitor)));
        let Some((index, monitor)) = monitors
            .clone()
            .filter_map(|(index, monitor)| {
                let score = monitor_match(&self.monitor, &Monitor::from(&monitor))?;
                Some((score, index, monitor))
            })
            .min_by_key(|(score, _, _)| *score)
            .map(|(_, index, monitor)| (index, monitor))
            .or_else(|| {
                let primary = display.primary_monitor()?;
                monitors.clone().find(|(_, monitor)| *monitor == primary)
            })
            .or_else(|| monitors.clone().next())
        else {
            return;
        };

        let area: Rect = monitor.workarea().into();
        let normal = self
            .normal
            .unwrap_or_else(|| {
                let (width, height) = window.default_size();
                let width = width.clamp(1, area.width.max(1));
                let height = height.clamp(1, area.height.max(1));
                Rect {
                    x: (area.width - width) / 2,
                    y: (area.height - height) / 2,
                    width,
                    height,
                }
            })
            .fit_in(area);
        window.resize(normal.width, normal.height);
        window.move_(normal.x, normal.y);
        if self.maximized {
            window.maximize();
        }
        if self.fullscreen {
            // On X11, fullscreen_on_monitor moves the window before mapping,
            // overwriting the normal position the window manager would restore.
            // Wayland ignores move_ and needs the explicit monitor request.
            match GtkWindowExt::screen(window) {
                Some(screen) if display.type_().name() == "GdkWaylandDisplay" => {
                    window.fullscreen_on_monitor(&screen, index);
                }
                _ => window.fullscreen(),
            }
        }
    }

    fn capture(window: &gtk::ApplicationWindow, previous: Option<&Self>) -> Option<Self> {
        let surface = window.window()?;
        let flags = surface.state();
        if !window.is_mapped()
            || flags.intersects(gdk::WindowState::WITHDRAWN | gdk::WindowState::ICONIFIED)
        {
            return None;
        }
        let monitor = window.display().monitor_at_window(&surface)?;
        let fullscreen = flags.contains(gdk::WindowState::FULLSCREEN);
        let maximized = flags.contains(gdk::WindowState::MAXIMIZED);
        let normal = if fullscreen || maximized {
            previous.and_then(|placement| placement.normal)
        } else {
            let area = monitor.workarea();
            let (x, y) = window.position();
            let (width, height) = window.size();
            Some(Rect {
                x: x - area.x(),
                y: y - area.y(),
                width,
                height,
            })
        };
        Some(Self {
            monitor: Monitor::from(&monitor),
            normal,
            maximized,
            fullscreen,
        })
    }
}

pub(crate) fn record(window: &gtk::ApplicationWindow) {
    let previous = Placement::load();
    let Some(placement) = Placement::capture(window, previous.as_ref()) else {
        return;
    };
    if previous.as_ref() != Some(&placement) {
        if let Err(error) = placement.save() {
            eprintln!("Could not save AI Switcher window placement: {error}");
        }
    }
}

pub(crate) fn setup(window: &gtk::ApplicationWindow, saved: Option<Placement>) {
    if let Some(placement) = saved {
        placement.restore(window);
    }
    let pending = Rc::new(Cell::new(None::<glib::SourceId>));
    let schedule = move |window: &gtk::ApplicationWindow| {
        if let Some(source) = pending.take() {
            source.remove();
        }
        let window = window.downgrade();
        let callback = Rc::clone(&pending);
        // Wait for the window manager to settle both geometry and mode.
        pending.set(Some(glib::timeout_add_local_once(
            Duration::from_millis(180),
            move || {
                callback.set(None);
                if let Some(window) = window.upgrade() {
                    record(&window);
                }
            },
        )));
    };
    let on_configure = schedule.clone();
    window.connect_configure_event(move |window, _| {
        on_configure(window);
        false
    });
    let on_state = schedule.clone();
    window.connect_window_state_event(move |window, _| {
        on_state(window);
        glib::Propagation::Proceed
    });
    window.connect_map(schedule);
}

pub(crate) fn hide_to_tray(window: &gtk::ApplicationWindow) {
    // The debounced recorder skips invisible windows. Save the current
    // placement before asking the window manager to hide it.
    record(window);
    if window.display().is::<gdkx11::X11Display>() {
        // Keep the window managed. Withdrawing it on X11 discards the window
        // manager's position and the rectangle behind maximize/fullscreen.
        window.set_skip_taskbar_hint(true);
        window.set_skip_pager_hint(true);
        window.iconify();
    } else {
        window.hide();
    }
}

pub(crate) fn show_from_tray(window: &gtk::ApplicationWindow) {
    // An iconified window is still visible to GTK. The window manager already
    // retains its geometry, so only restore placement for a withdrawn window.
    if !window.is_visible() {
        if let Some(placement) = Placement::load() {
            placement.restore(window);
        }
    }
    window.show_all();
    window.set_skip_taskbar_hint(false);
    window.set_skip_pager_hint(false);
    window.deiconify();
    if let Some(surface) = window.window().and_downcast::<gdkx11::X11Window>() {
        // Tray actions arrive over D-Bus without a GTK input-event timestamp.
        // Muffin can reject activation of an iconified window with time zero.
        window.present_with_time(gdkx11::functions::x11_get_server_time(&surface));
    } else {
        window.present();
    }
}

pub(crate) fn toggle_fullscreen(window: &gtk::ApplicationWindow) {
    if window
        .window()
        .is_some_and(|surface| surface.state().contains(gdk::WindowState::FULLSCREEN))
    {
        window.unfullscreen();
    } else {
        record(window);
        window.fullscreen();
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn fits_a_saved_window_after_a_monitor_moves_or_shrinks() {
        let normal = Rect {
            x: 700,
            y: -50,
            width: 900,
            height: 700,
        };
        let area = Rect {
            x: -1280,
            y: 24,
            width: 1280,
            height: 640,
        };
        assert_eq!(
            normal.fit_in(area),
            Rect {
                x: -900,
                y: 24,
                width: 900,
                height: 640
            }
        );
    }

    #[test]
    fn matches_a_moved_monitor_but_prefers_the_original_location_for_identical_displays() {
        let saved = Monitor {
            manufacturer: Some("Vendor".into()),
            model: Some("Display".into()),
            bounds: Rect {
                x: 1920,
                y: 0,
                width: 1920,
                height: 1080,
            },
        };
        let mut moved = saved.clone();
        moved.bounds.x = -1920;
        assert!(monitor_match(&saved, &moved) > monitor_match(&saved, &saved));
        moved.model = Some("Different display".into());
        assert_eq!(monitor_match(&saved, &moved), None);
    }
}
