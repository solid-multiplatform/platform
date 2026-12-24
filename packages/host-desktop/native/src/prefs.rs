//! `__solid.system.reducedMotion(done)`: whether the user asked the system
//! for less motion, read off the JavaScript thread.
//!
//! - Linux: the Settings portal (`org.freedesktop.portal.Settings` on the
//!   session bus), which desktops fill from their own settings. The
//!   standard `org.freedesktop.appearance` `reduced-motion` (1 is reduced)
//!   wins where the portal has it; then GNOME's `enable-animations` (false
//!   is reduced); then KDE's `AnimationDurationFactor` (0 is reduced). No
//!   bus, no portal or none of the keys: not reduced.
//! - Windows: `SPI_GETCLIENTAREAANIMATION` (off is reduced).
//! - macOS: not read yet; always not reduced.
//!
//! Nothing here watches: the host asks as it starts and again when the
//! window gains focus or the system's theme changes, the moments a changed
//! setting can matter. Each question is one call on a thread of the file
//! pool.

use crate::napi::*;
use crate::runtime::invoke;
use crate::worker::{self, Callback};

#[cfg(all(feature = "reduced-motion", target_os = "linux"))]
mod portal {
    use std::sync::OnceLock;
    use std::time::Duration;
    use zbus::blocking::Connection;
    use zbus::zvariant::{OwnedValue, Value};

    const PORTAL: &str = "org.freedesktop.portal.Desktop";
    const PATH: &str = "/org/freedesktop/portal/desktop";
    const SETTINGS: &str = "org.freedesktop.portal.Settings";

    /// The session bus, connected to when first asked; `None` when there is
    /// none. A portal that has to be started may take a moment; one that
    /// never answers is given up on rather than holding a thread.
    fn session() -> Option<&'static Connection> {
        static SESSION: OnceLock<Option<Connection>> = OnceLock::new();
        SESSION
            .get_or_init(|| {
                zbus::blocking::connection::Builder::session()
                    .ok()?
                    .method_timeout(Duration::from_secs(5))
                    .build()
                    .ok()
            })
            .as_ref()
    }

    /// One setting, or `None` when the portal does not have it. `ReadOne`
    /// is the portal's second version; the first has only `Read`, which
    /// wraps the value in one more variant.
    fn read(bus: &Connection, namespace: &str, key: &str) -> Option<OwnedValue> {
        let call = |method: &str| {
            bus.call_method(Some(PORTAL), PATH, Some(SETTINGS), method, &(namespace, key))
                .and_then(|reply| reply.body().deserialize::<OwnedValue>())
        };
        match call("ReadOne") {
            Ok(value) => Some(value),
            Err(zbus::Error::MethodError(name, _, _)) if name.as_str() == "org.freedesktop.DBus.Error.UnknownMethod" => {
                let value = call("Read").ok()?;
                match &*value {
                    Value::Value(inner) => OwnedValue::try_from(&**inner).ok(),
                    _ => Some(value),
                }
            }
            Err(_) => None,
        }
    }

    /// A number however the portal typed it: KDE's settings are text.
    fn number(value: &Value) -> Option<f64> {
        match value {
            Value::U8(n) => Some(*n as f64),
            Value::U16(n) => Some(*n as f64),
            Value::I16(n) => Some(*n as f64),
            Value::U32(n) => Some(*n as f64),
            Value::I32(n) => Some(*n as f64),
            Value::U64(n) => Some(*n as f64),
            Value::I64(n) => Some(*n as f64),
            Value::F64(n) => Some(*n),
            Value::Str(text) => text.trim().parse().ok(),
            _ => None,
        }
    }

    pub fn reduced_motion() -> bool {
        let Some(bus) = session() else {
            return false;
        };
        if let Some(value) = read(bus, "org.freedesktop.appearance", "reduced-motion").as_deref().and_then(number) {
            return value == 1.0;
        }
        if let Some(value) = read(bus, "org.gnome.desktop.interface", "enable-animations") {
            if let Value::Bool(enabled) = &*value {
                return !enabled;
            }
        }
        read(bus, "org.kde.kdeglobals.KDE", "AnimationDurationFactor").as_deref().and_then(number) == Some(0.0)
    }
}

#[cfg(all(feature = "reduced-motion", target_os = "linux"))]
use portal::reduced_motion;

#[cfg(target_os = "windows")]
fn reduced_motion() -> bool {
    #[link(name = "user32")]
    extern "system" {
        fn SystemParametersInfoW(action: u32, parameter: u32, value: *mut std::ffi::c_void, update: u32) -> i32;
    }
    const SPI_GETCLIENTAREAANIMATION: u32 = 0x1042;
    let mut animate: i32 = 1;
    let read = unsafe { SystemParametersInfoW(SPI_GETCLIENTAREAANIMATION, 0, (&mut animate as *mut i32).cast(), 0) };
    read != 0 && animate == 0
}

#[cfg(not(any(all(feature = "reduced-motion", target_os = "linux"), target_os = "windows")))]
fn reduced_motion() -> bool {
    false
}

/// `system.reducedMotion(done)`: `done(null, reduced)` on the JavaScript
/// thread once the system has answered.
unsafe extern "C" fn read_reduced_motion(env: napi_env, info: napi_callback_info) -> napi_value {
    let [done] = arguments::<1>(env, info);
    let mut kind = NAPI_UNDEFINED;
    napi_typeof(env, done, &mut kind);
    if kind != NAPI_FUNCTION {
        return throw(env, "system.reducedMotion: pass a callback");
    }
    let done = Callback(reference(env, done));
    worker::submit_waiting(move || {
        let reduced = reduced_motion();
        Box::new(move |env| {
            let done = done;
            invoke(env, dereference(env, done.0), &[null(env), boolean(env, reduced)]);
            napi_delete_reference(env, done.0);
        })
    });
    undefined(env)
}

/// Installs `reducedMotion` on `__solid.system`.
pub unsafe fn install(env: napi_env, system: napi_value) {
    define_function(env, system, c"reducedMotion", read_reduced_motion);
}
