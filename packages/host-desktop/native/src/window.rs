//! The window: its size in the units the scene is laid out in, its state,
//! and what the system says through it (theme, locales, screen saver).
//!
//! Three sizes are involved. SDL's window coordinates are what the window
//! system counts in; the drawing buffer is in pixels; the scene is laid out
//! in units of which `scale` make one pixel, where `scale` is the display's
//! scale as the system reports it (2 on a "200 %" display, whether the
//! window system counts in points, as macOS and Wayland do, or in pixels, as
//! X11 and Windows do). So `width = pixelWidth / scale` on every system, and
//! pointer positions are converted the same way.
//!
//! Every size an app gives (the initial size, the minimum, `setSize`) is in
//! layout units too, so an app laid out for 1280 x 720 gets 1280 x 720 at any
//! scale. The window is created hidden, sized from its own metrics, fitted
//! to the usable area of its display, and only then shown (`open`).

use crate::napi::*;
use sdl3_sys::everything::*;
use std::cell::Cell;
use std::ffi::CStr;
use std::ptr;
use std::sync::atomic::{AtomicPtr, AtomicU32, AtomicU64, Ordering};

static WINDOW: AtomicPtr<SDL_Window> = AtomicPtr::new(ptr::null_mut());
/// A scale that stands in for the display's, as `f32` bits; 0 for none.
/// Only the test interface sets it.
static SCALE_OVERRIDE: AtomicU32 = AtomicU32::new(0);
/// The app's minimum size in layout units, as `f64` bits; 0 for none.
static MINIMUM_WIDTH: AtomicU64 = AtomicU64::new(0);
static MINIMUM_HEIGHT: AtomicU64 = AtomicU64::new(0);

pub fn handle() -> *mut SDL_Window {
    WINDOW.load(Ordering::Relaxed)
}

pub fn override_scale(scale: f32) {
    SCALE_OVERRIDE.store(scale.to_bits(), Ordering::Relaxed);
}

/// The window's size and minimum size in layout units, decided before SDL
/// starts: `--window-size` and `--min-window-size`, else `resources/app.json`
/// (`"window": { "width", "height", "minWidth", "minHeight" }`), else 1280 x
/// 720 with no minimum. A minimum of 0 is none.
#[derive(Clone, Copy, PartialEq, Debug)]
pub struct Sizing {
    pub width: f64,
    pub height: f64,
    pub min_width: f64,
    pub min_height: f64,
}

impl Default for Sizing {
    fn default() -> Sizing {
        Sizing { width: 1280.0, height: 720.0, min_width: 0.0, min_height: 0.0 }
    }
}

/// The largest size the window system takes, in either unit.
const MAX_SIZE: f64 = 65535.0;

/// `1000x600`, as the flags write a size: two numbers from `at_least` (1
/// for a size, 0 for a minimum, where 0 is none) to 65535.
pub fn parse_size(text: &str, at_least: f64) -> Option<(f64, f64)> {
    let (width, height) = text.split_once(['x', 'X'])?;
    let (width, height) = (width.trim().parse::<f64>().ok()?, height.trim().parse::<f64>().ok()?);
    let valid = |value: f64| (at_least..=MAX_SIZE).contains(&value);
    (valid(width) && valid(height)).then_some((width, height))
}

/// The number after `"key":` in `object`, if it is one.
fn json_number(object: &str, key: &str) -> Option<f64> {
    let at = object.find(&format!("\"{key}\""))?;
    let rest = object[at + key.len() + 2..].trim_start().strip_prefix(':')?.trim_start();
    let end = rest.find(|c: char| !(c.is_ascii_digit() || matches!(c, '.' | '-' | '+' | 'e' | 'E'))).unwrap_or(rest.len());
    rest[..end].parse::<f64>().ok().filter(|value| value.is_finite())
}

/// The `window` object of `resources/app.json`'s text: `(size, minimum)`,
/// each present when the file gives a usable value for it. The file has one
/// object of simple values and no parser is linked for it, as for the title
/// bar's mode (`chrome::mode_from_app_json`).
pub fn sizing_from_app_json(text: &str) -> (Option<(f64, f64)>, Option<(f64, f64)>) {
    let Some(object) = text.find("\"window\"").and_then(|at| {
        let rest = text[at + "\"window\"".len()..].trim_start().strip_prefix(':')?.trim_start();
        let body = rest.strip_prefix('{')?;
        Some(&body[..body.find('}')?])
    }) else {
        return (None, None);
    };
    let size = |key: &str, at_least: f64| json_number(object, key).filter(|value| (at_least..=MAX_SIZE).contains(value));
    let defaults = Sizing::default();
    let (width, height) = (size("width", 1.0), size("height", 1.0));
    let (min_width, min_height) = (size("minWidth", 0.0), size("minHeight", 0.0));
    let given = width.is_some() || height.is_some();
    let minimum = min_width.is_some() || min_height.is_some();
    (
        given.then(|| (width.unwrap_or(defaults.width), height.unwrap_or(defaults.height))),
        minimum.then(|| (min_width.unwrap_or(0.0), min_height.unwrap_or(0.0))),
    )
}

/// The window's size in window coordinates: the layout size times
/// `to_window`, scaled down as a whole (its aspect ratio kept) until it fits
/// `usable`, the usable area of its display. An unknown area fits anything.
fn fit(width: f64, height: f64, to_window: f64, usable: (i32, i32)) -> (i32, i32) {
    let (width, height) = (width * to_window, height * to_window);
    let shrink = if usable.0 > 0 && usable.1 > 0 {
        (usable.0 as f64 / width).min(usable.1 as f64 / height).min(1.0)
    } else {
        1.0
    };
    ((width * shrink).round().max(1.0) as i32, (height * shrink).round().max(1.0) as i32)
}

/// The minimum in window coordinates: rounded up, so that the layout is never
/// smaller than asked, and no larger than `usable`, so that the window can
/// still be put on its display. 0 stays 0.
fn minimum(width: f64, height: f64, to_window: f64, usable: (i32, i32)) -> (i32, i32) {
    let one = |size: f64, limit: i32| {
        let size = (size * to_window - 1e-6).ceil().max(0.0) as i32;
        if limit > 0 { size.min(limit) } else { size }
    };
    (one(width, usable.0), one(height, usable.1))
}

/// The usable area of the display `window` is on, in window coordinates; 0
/// by 0 when SDL cannot say.
unsafe fn usable_area(window: *mut SDL_Window) -> (i32, i32) {
    let mut area = SDL_Rect { x: 0, y: 0, w: 0, h: 0 };
    if SDL_GetDisplayUsableBounds(SDL_GetDisplayForWindow(window), &mut area) {
        (area.w, area.h)
    } else {
        (0, 0)
    }
}

/// Window coordinates per layout unit for `window`.
unsafe fn to_window(window: *mut SDL_Window) -> f64 {
    let from_window = metrics_of(window).from_window;
    if from_window > 0.0 { 1.0 / from_window } else { 1.0 }
}

/// Applies the app's minimum in the window's current coordinates: when it is
/// set or changed, and when the display's scale changes.
unsafe fn apply_minimum(window: *mut SDL_Window) {
    let width = f64::from_bits(MINIMUM_WIDTH.load(Ordering::Relaxed));
    let height = f64::from_bits(MINIMUM_HEIGHT.load(Ordering::Relaxed));
    let (width, height) = minimum(width, height, to_window(window), usable_area(window));
    SDL_SetWindowMinimumSize(window, width, height);
}

fn store_minimum(width: f64, height: f64) -> bool {
    let changed = MINIMUM_WIDTH.swap(width.to_bits(), Ordering::Relaxed) != width.to_bits();
    MINIMUM_HEIGHT.swap(height.to_bits(), Ordering::Relaxed) != height.to_bits() || changed
}

/// Sizes the hidden `window` as `sizing` asks, in layout units at the scale
/// of the display it is on, and shows it. Before the app's script runs, so
/// that its first look at the viewport is the size it asked for. The hidden
/// window's own metrics say how window coordinates relate to layout units:
/// pixels on X11 and Windows, points on Wayland and macOS.
pub unsafe fn open(window: *mut SDL_Window, sizing: Sizing) {
    let scale = to_window(window);
    let usable = usable_area(window);
    let (width, height) = fit(sizing.width, sizing.height, scale, usable);
    let (mut current_width, mut current_height) = (0, 0);
    SDL_GetWindowSize(window, &mut current_width, &mut current_height);
    if (width, height) != (current_width, current_height) {
        SDL_SetWindowSize(window, width, height);
        // Centred again at its new size, as it was at the size it was made.
        let centred = SDL_WINDOWPOS_CENTERED_DISPLAY(SDL_GetDisplayForWindow(window));
        SDL_SetWindowPosition(window, centred, centred);
    }
    store_minimum(sizing.min_width, sizing.min_height);
    if sizing.min_width > 0.0 || sizing.min_height > 0.0 {
        apply_minimum(window);
    }
    SDL_ShowWindow(window);
    // Until the window system has applied all of it: some apply a hidden
    // window's size only when it is shown, and the size is read from here on.
    SDL_SyncWindow(window);
}

/// What an event means to the window's own settings: the minimum follows the
/// display's scale. Called while the loop drains the system's queue.
pub unsafe fn observe(event: &SDL_Event) {
    if SDL_EventType(event.r#type) == SDL_EVENT_WINDOW_DISPLAY_SCALE_CHANGED
        && (MINIMUM_WIDTH.load(Ordering::Relaxed) != 0 || MINIMUM_HEIGHT.load(Ordering::Relaxed) != 0)
    {
        apply_minimum(handle());
    }
}

pub struct Metrics {
    /// Layout units.
    pub width: f64,
    pub height: f64,
    /// The drawing buffer.
    pub pixel_width: f64,
    pub pixel_height: f64,
    /// Pixels per layout unit.
    pub scale: f64,
    /// Layout units per unit of SDL's window coordinates.
    pub from_window: f64,
}

pub unsafe fn metrics() -> Metrics {
    metrics_of(handle())
}

unsafe fn metrics_of(window: *mut SDL_Window) -> Metrics {
    let (mut width, mut height, mut pixel_width, mut pixel_height) = (0, 0, 0, 0);
    SDL_GetWindowSize(window, &mut width, &mut height);
    SDL_GetWindowSizeInPixels(window, &mut pixel_width, &mut pixel_height);
    let forced = f32::from_bits(SCALE_OVERRIDE.load(Ordering::Relaxed));
    let reported = if forced > 0.0 { forced } else { SDL_GetWindowDisplayScale(window) };
    // SDL reports 0 when it cannot tell.
    let scale = if reported.is_finite() && reported > 0.0 { reported as f64 } else { 1.0 };
    let density = if width > 0 { pixel_width as f64 / width as f64 } else { 1.0 };
    Metrics {
        width: pixel_width as f64 / scale,
        height: pixel_height as f64 / scale,
        pixel_width: pixel_width as f64,
        pixel_height: pixel_height as f64,
        scale,
        from_window: density / scale,
    }
}

unsafe fn set(env: napi_env, object: napi_value, name: &CStr, value: napi_value) {
    napi_set_named_property(env, object, name.as_ptr(), value);
}

/// `__solid.window.size()`: `{ width, height, pixelWidth, pixelHeight, scale }`.
unsafe extern "C" fn size(env: napi_env, _info: napi_callback_info) -> napi_value {
    let metrics = metrics();
    let mut object = ptr::null_mut();
    napi_create_object(env, &mut object);
    set(env, object, c"width", number(env, metrics.width));
    set(env, object, c"height", number(env, metrics.height));
    set(env, object, c"pixelWidth", number(env, metrics.pixel_width));
    set(env, object, c"pixelHeight", number(env, metrics.pixel_height));
    set(env, object, c"scale", number(env, metrics.scale));
    object
}

/// `__solid.window.setSize(width, height)` in layout units. A `resize` event
/// follows once the window system has applied it.
unsafe extern "C" fn set_size(env: napi_env, info: napi_callback_info) -> napi_value {
    let [width, height] = arguments::<2>(env, info);
    let (width, height) = (number_or(env, width, 0.0), number_or(env, height, 0.0));
    if !(width >= 1.0 && height >= 1.0 && width <= 65535.0 && height <= 65535.0) {
        return throw(env, "window.setSize: width and height must be between 1 and 65535");
    }
    let to_window = 1.0 / metrics().from_window;
    if !SDL_SetWindowSize(handle(), (width * to_window).round() as i32, (height * to_window).round() as i32) {
        return throw(env, "window.setSize: the window system refused the size");
    }
    undefined(env)
}

/// `__solid.window.setMinimumSize(width, height)` in layout units; 0 by 0
/// removes the minimum. A window smaller than it grows to it. It is kept in
/// layout units: a move to a display of another scale converts it again.
unsafe extern "C" fn set_minimum_size(env: napi_env, info: napi_callback_info) -> napi_value {
    let [width, height] = arguments::<2>(env, info);
    let (width, height) = (number_or(env, width, f64::NAN), number_or(env, height, f64::NAN));
    if !((0.0..=MAX_SIZE).contains(&width) && (0.0..=MAX_SIZE).contains(&height)) {
        return throw(env, "window.setMinimumSize: width and height must be between 0 and 65535");
    }
    if store_minimum(width, height) {
        apply_minimum(handle());
    }
    undefined(env)
}

/// The system cursors an app can ask for, by the names `setCursor` takes.
const CURSORS: [(&str, SDL_SystemCursor); 7] = [
    ("default", SDL_SYSTEM_CURSOR_DEFAULT),
    ("pointer", SDL_SYSTEM_CURSOR_POINTER),
    ("text", SDL_SYSTEM_CURSOR_TEXT),
    ("move", SDL_SYSTEM_CURSOR_MOVE),
    ("not-allowed", SDL_SYSTEM_CURSOR_NOT_ALLOWED),
    ("wait", SDL_SYSTEM_CURSOR_WAIT),
    ("crosshair", SDL_SYSTEM_CURSOR_CROSSHAIR),
];
/// `CURSORS.len()`: the cursor is hidden.
const HIDDEN: usize = CURSORS.len();

thread_local! {
    /// The shape shown (an index into `CURSORS`, or `HIDDEN`), the cursors
    /// made so far (once each, kept for the process), and how many times the
    /// shape changed, for tests. The JavaScript thread's alone.
    static CURSOR: Cell<(usize, [*mut SDL_Cursor; CURSORS.len()], u32)> =
        const { Cell::new((0, [ptr::null_mut(); CURSORS.len()], 0)) };
}

/// `__solid.window.setCursor(name)`: one of `default`, `pointer`, `text`,
/// `move`, `not-allowed`, `wait`, `crosshair`, or `none` to hide it. SDL is
/// called only when the shape changes.
unsafe extern "C" fn set_cursor(env: napi_env, info: napi_callback_info) -> napi_value {
    let [name] = arguments::<1>(env, info);
    let name = string_argument(env, name).unwrap_or_default();
    let Some(wanted) = (if name == "none" { Some(HIDDEN) } else { CURSORS.iter().position(|(known, _)| *known == name) })
    else {
        return throw(env, &format!("window.setCursor: unknown cursor \"{name}\""));
    };
    let (shown, mut made, changes) = CURSOR.get();
    if wanted == shown {
        return undefined(env);
    }
    if wanted == HIDDEN {
        SDL_HideCursor();
    } else {
        if made[wanted].is_null() {
            made[wanted] = SDL_CreateSystemCursor(CURSORS[wanted].1);
        }
        // A system without that shape keeps the one it has.
        if !made[wanted].is_null() {
            SDL_SetCursor(made[wanted]);
        }
        if shown == HIDDEN {
            SDL_ShowCursor();
        }
    }
    CURSOR.set((wanted, made, changes + 1));
    undefined(env)
}

/// The cursor's name as `setCursor` last set it, and how many times it
/// changed, for the test interface.
pub fn cursor() -> (&'static str, u32) {
    let (shown, _, changes) = CURSOR.get();
    (if shown == HIDDEN { "none" } else { CURSORS[shown].0 }, changes)
}

/// `__solid.window.setTitle(text)`.
unsafe extern "C" fn set_title(env: napi_env, info: napi_callback_info) -> napi_value {
    let [title] = arguments::<1>(env, info);
    let Some(title) = string_argument(env, title).and_then(|text| std::ffi::CString::new(text).ok()) else {
        return throw(env, "window.setTitle: the title must be a string without NUL");
    };
    SDL_SetWindowTitle(handle(), title.as_ptr());
    undefined(env)
}

/// `__solid.window.state()`: `{ focused, minimized, occluded, hidden }`.
unsafe extern "C" fn state(env: napi_env, _info: napi_callback_info) -> napi_value {
    let flags = SDL_GetWindowFlags(handle());
    let has = |flag: SDL_WindowFlags| flags.0 & flag.0 != 0;
    let mut object = ptr::null_mut();
    napi_create_object(env, &mut object);
    set(env, object, c"focused", boolean(env, has(SDL_WINDOW_INPUT_FOCUS)));
    set(env, object, c"minimized", boolean(env, has(SDL_WINDOW_MINIMIZED)));
    set(env, object, c"occluded", boolean(env, has(SDL_WINDOW_OCCLUDED)));
    set(env, object, c"hidden", boolean(env, has(SDL_WINDOW_HIDDEN)));
    object
}

/// `__solid.window.hasTouch()`: whether a touch device is attached now.
unsafe extern "C" fn has_touch(env: napi_env, _info: napi_callback_info) -> napi_value {
    let mut count = 0;
    let devices = SDL_GetTouchDevices(&mut count);
    if !devices.is_null() {
        SDL_free(devices.cast());
    }
    boolean(env, count > 0)
}

/// `__solid.window.theme()`: `"light"`, `"dark"`, or `"unknown"` when the
/// system does not say.
unsafe extern "C" fn theme(env: napi_env, _info: napi_callback_info) -> napi_value {
    let name = match SDL_GetSystemTheme() {
        SDL_SYSTEM_THEME_DARK => "dark",
        SDL_SYSTEM_THEME_LIGHT => "light",
        _ => "unknown",
    };
    string(env, name)
}

/// `__solid.window.allowScreenSaver(allow)`: lets the screen blank and lock
/// as the user set it up (`true`, how the runtime starts), or keeps it awake.
/// Returns whether the system took the request.
unsafe extern "C" fn allow_screen_saver(env: napi_env, info: napi_callback_info) -> napi_value {
    let [allow] = arguments::<1>(env, info);
    let mut value = true;
    if napi_get_value_bool(env, allow, &mut value) != NAPI_OK {
        return throw(env, "window.allowScreenSaver: pass true or false");
    }
    let done = if value { SDL_EnableScreenSaver() } else { SDL_DisableScreenSaver() };
    boolean(env, done)
}

/// `__solid.window.screenSaverAllowed()`.
unsafe extern "C" fn screen_saver_allowed(env: napi_env, _info: napi_callback_info) -> napi_value {
    boolean(env, SDL_ScreenSaverEnabled())
}

/// `__solid.clipboard.read()`: the clipboard's text, empty when it has none.
unsafe extern "C" fn clipboard_read(env: napi_env, _info: napi_callback_info) -> napi_value {
    let text = SDL_GetClipboardText();
    if text.is_null() {
        return string(env, "");
    }
    let mut result = ptr::null_mut();
    napi_create_string_utf8(env, text, NAPI_AUTO_LENGTH, &mut result);
    SDL_free(text.cast());
    result
}

/// `__solid.clipboard.write(text)`.
unsafe extern "C" fn clipboard_write(env: napi_env, info: napi_callback_info) -> napi_value {
    let [text] = arguments::<1>(env, info);
    let Some(text) = string_argument(env, text) else {
        return throw(env, "clipboard.write: the text must be a string");
    };
    // The clipboard holds C strings: text ends at a NUL.
    let Ok(text) = std::ffi::CString::new(text) else {
        return throw(env, "clipboard.write: the text contains a NUL character");
    };
    if !SDL_SetClipboardText(text.as_ptr()) {
        return throw(env, &format!("clipboard.write: {}", CStr::from_ptr(SDL_GetError()).to_string_lossy()));
    }
    undefined(env)
}

/// Installs `window` and `clipboard` on `host` for `window`.
pub unsafe fn install(env: napi_env, host: napi_value, window: *mut SDL_Window) {
    WINDOW.store(window, Ordering::Relaxed);
    let object = define_object(env, host, c"window");
    define_function(env, object, c"size", size);
    define_function(env, object, c"setSize", set_size);
    define_function(env, object, c"setMinimumSize", set_minimum_size);
    define_function(env, object, c"setCursor", set_cursor);
    define_function(env, object, c"setTitle", set_title);
    define_function(env, object, c"state", state);
    define_function(env, object, c"hasTouch", has_touch);
    define_function(env, object, c"theme", theme);
    define_function(env, object, c"allowScreenSaver", allow_screen_saver);
    define_function(env, object, c"screenSaverAllowed", screen_saver_allowed);
    // The chrome object exists in every mode; in native mode it reports the
    // mode and the state and its controls are never drawn by the scene.
    crate::chrome::install(env, object);
    let clipboard = define_object(env, host, c"clipboard");
    define_function(env, clipboard, c"read", clipboard_read);
    define_function(env, clipboard, c"write", clipboard_write);
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn sizes_parse_as_the_flags_write_them() {
        assert_eq!(parse_size("1000x600", 1.0), Some((1000.0, 600.0)));
        assert_eq!(parse_size("1280X720", 1.0), Some((1280.0, 720.0)));
        assert_eq!(parse_size("640.5x400", 1.0), Some((640.5, 400.0)));
        for bad in ["", "1000", "x600", "0x600", "1000x0", "-1x5", "70000x600", "axb", "1000x600x2"] {
            assert_eq!(parse_size(bad, 1.0), None, "{bad}");
        }
        // A minimum may leave a side free.
        assert_eq!(parse_size("640x0", 0.0), Some((640.0, 0.0)));
        assert_eq!(parse_size("-1x0", 0.0), None);
    }

    #[test]
    fn app_json_gives_the_window_its_size_and_minimum() {
        let text = r#"{
  "titleBar": "custom",
  "window": {
    "width": 1000,
    "height": 600,
    "minWidth": 640,
    "minHeight": 400
  }
}"#;
        assert_eq!(sizing_from_app_json(text), (Some((1000.0, 600.0)), Some((640.0, 400.0))));
        // Only a minimum: the default size.
        assert_eq!(sizing_from_app_json(r#"{"window":{"minWidth":320}}"#), (None, Some((320.0, 0.0))));
        // One side of the size: the other is the default's.
        assert_eq!(sizing_from_app_json(r#"{"window":{"height":900}}"#), (Some((1280.0, 900.0)), None));
        // Nothing usable asks for nothing.
        for text in [r#"{"titleBar":"native"}"#, r#"{"window":{"width":"wide"}}"#, r#"{"window":{"width":0}}"#, r#"{"window":5}"#, ""] {
            assert_eq!(sizing_from_app_json(text), (None, None), "{text}");
        }
    }

    #[test]
    fn the_size_is_in_layout_units_at_every_scale() {
        // X11 and Windows count in pixels: to_window is the display's scale.
        assert_eq!(fit(1280.0, 720.0, 2.0, (2560, 1440)), (2560, 1440));
        assert_eq!(fit(1280.0, 720.0, 1.5, (1920, 1080)), (1920, 1080));
        assert_eq!(fit(1280.0, 720.0, 1.0, (1920, 1080)), (1280, 720));
        // Wayland and macOS count in points: one to one at any scale.
        assert_eq!(fit(1280.0, 720.0, 1.0, (1280, 720)), (1280, 720));
        // An unknown area fits anything.
        assert_eq!(fit(1000.0, 600.0, 1.25, (0, 0)), (1250, 750));
    }

    #[test]
    fn a_window_too_large_for_its_display_shrinks_with_its_aspect_ratio() {
        // 2560 x 1440 at 200 % on a 1280 x 720 screen: the whole screen.
        assert_eq!(fit(1280.0, 720.0, 2.0, (1280, 720)), (1280, 720));
        // A usable area without the panel's height: the height decides.
        assert_eq!(fit(1280.0, 720.0, 2.0, (1280, 680)), (1209, 680));
        // A tall window on a wide screen.
        assert_eq!(fit(600.0, 1000.0, 1.0, (1920, 800)), (480, 800));
    }

    #[test]
    fn the_minimum_rounds_up_and_stays_on_the_display() {
        assert_eq!(minimum(640.0, 400.0, 1.5, (1920, 1080)), (960, 600));
        assert_eq!(minimum(333.0, 0.0, 1.5, (1920, 1080)), (500, 0));
        assert_eq!(minimum(333.4, 10.0, 1.5, (1920, 1080)), (501, 15));
        assert_eq!(minimum(1000.0, 800.0, 2.0, (1280, 720)), (1280, 720));
        assert_eq!(minimum(1000.0, 800.0, 2.0, (0, 0)), (2000, 1600));
    }
}
