//! Optional libmpv. Callbacks wake the existing event loop; only that loop
//! touches JavaScript. The software render API gives the scene RGBA frames.
use crate::napi::*;
use crate::{runtime::invoke, worker};
use sdl3_sys::everything::*;
use std::cell::RefCell;
use std::collections::HashMap;
use std::ffi::{c_char, c_int, c_void, CStr, CString};
use std::ptr;
use std::sync::atomic::{AtomicBool, AtomicU32, Ordering};
use std::sync::OnceLock;

type Handle = *mut c_void;
type WakeCallback = Option<unsafe extern "C" fn(*mut c_void)>;

const FLAG: c_int = 3;
const DOUBLE: c_int = 5;
const SHUTDOWN: c_int = 1;
const REPLY: c_int = 5;
const END_FILE: c_int = 7;
const FILE_LOADED: c_int = 8;
const RESTART: c_int = 21;
const PROPERTY: c_int = 22;
const QUEUE_OVERFLOW: c_int = 24;
const API_TYPE: c_int = 1;
const BLOCK_FOR_TARGET: c_int = 12;
const SW_SIZE: c_int = 17;
const SW_FORMAT: c_int = 18;
const SW_STRIDE: c_int = 19;
const SW_POINTER: c_int = 20;
const UPDATE_FRAME: u64 = 1;

#[repr(C)]
struct Event {
    id: c_int,
    error: c_int,
    ticket: u64,
    data: *const c_void,
}

#[repr(C)]
struct Property {
    name: *const c_char,
    format: c_int,
    data: *const c_void,
}

#[repr(C)]
struct EndFile {
    reason: c_int,
    error: c_int,
}

#[repr(C)]
struct RenderParam {
    kind: c_int,
    data: *mut c_void,
}

// The stable client and render entry points in libmpv.so.2. Loading the
// shared library is optional and never adds a link-time runtime dependency.
struct Api {
    create: unsafe extern "C" fn() -> Handle,
    initialize: unsafe extern "C" fn(Handle) -> c_int,
    destroy: unsafe extern "C" fn(Handle),
    option: unsafe extern "C" fn(Handle, *const c_char, *const c_char) -> c_int,
    observe: unsafe extern "C" fn(Handle, u64, *const c_char, c_int) -> c_int,
    command: unsafe extern "C" fn(Handle, u64, *const *const c_char) -> c_int,
    wait: unsafe extern "C" fn(Handle, f64) -> *const Event,
    on_event: unsafe extern "C" fn(Handle, WakeCallback, *mut c_void),
    render_create: unsafe extern "C" fn(*mut Handle, Handle, *mut RenderParam) -> c_int,
    render_free: unsafe extern "C" fn(Handle),
    render_frame: unsafe extern "C" fn(Handle, *mut RenderParam) -> c_int,
    render_update: unsafe extern "C" fn(Handle) -> u64,
    on_frame: unsafe extern "C" fn(Handle, WakeCallback, *mut c_void),
}

impl Api {
    unsafe fn bind(library: *mut SDL_SharedObject) -> Option<Self> {
        unsafe fn symbol<T: Copy>(library: *mut SDL_SharedObject, name: &CStr) -> Option<T> {
            let function = SDL_LoadFunction(library, name.as_ptr())?;
            Some(std::mem::transmute_copy(&function))
        }
        Some(Self {
            create: symbol(library, c"mpv_create")?,
            initialize: symbol(library, c"mpv_initialize")?,
            destroy: symbol(library, c"mpv_terminate_destroy")?,
            option: symbol(library, c"mpv_set_option_string")?,
            observe: symbol(library, c"mpv_observe_property")?,
            command: symbol(library, c"mpv_command_async")?,
            wait: symbol(library, c"mpv_wait_event")?,
            on_event: symbol(library, c"mpv_set_wakeup_callback")?,
            render_create: symbol(library, c"mpv_render_context_create")?,
            render_free: symbol(library, c"mpv_render_context_free")?,
            render_frame: symbol(library, c"mpv_render_context_render")?,
            render_update: symbol(library, c"mpv_render_context_update")?,
            on_frame: symbol(library, c"mpv_render_context_set_update_callback")?,
        })
    }
}

fn api() -> Option<&'static Api> {
    static API: OnceLock<Option<Api>> = OnceLock::new();
    API.get_or_init(|| {
        let fallback: &[&CStr] = match std::env::consts::OS {
            "linux" => &[c"libmpv.so.2"],
            "macos" => &[c"libmpv.2.dylib"],
            "windows" => &[c"mpv-2.dll", c"libmpv-2.dll"],
            _ => &[],
        };
        let explicit = std::env::var("SOLID_DESKTOP_LIBMPV")
            .ok()
            .and_then(|path| CString::new(path).ok());
        let names = match &explicit {
            Some(path) => vec![path.as_c_str()],
            None => fallback.to_vec(),
        };
        // An explicit path identifies the library to load, including failure.
        for name in names {
            unsafe {
                let library = SDL_LoadObject(name.as_ptr());
                if library.is_null() {
                    continue;
                }
                if let Some(api) = Api::bind(library) {
                    return Some(api);
                }
                SDL_UnloadObject(library);
            }
        }
        None
    })
    .as_ref()
}

struct Wake {
    id: u32,
    queued: AtomicBool,
}

unsafe extern "C" fn wake(context: *mut c_void) {
    let wake = &*context.cast::<Wake>();
    if !wake.queued.swap(true, Ordering::AcqRel) {
        let id = wake.id;
        worker::complete(Box::new(move |env| pump(env, id)));
    }
}

struct Player {
    handle: Handle,
    render: Handle,
    callback: napi_ref,
    wake: Box<Wake>,
    scratch: Vec<u8>,
}

thread_local! {
    static PLAYERS: RefCell<HashMap<u32, Player>> = RefCell::new(HashMap::new());
}
static NEXT_ID: AtomicU32 = AtomicU32::new(1);

unsafe fn put(env: napi_env, object: napi_value, key: &CStr, value: napi_value) {
    napi_set_named_property(env, object, key.as_ptr(), value);
}

unsafe fn notification(env: napi_env, kind: &str) -> napi_value {
    let mut object = ptr::null_mut();
    napi_create_object(env, &mut object);
    put(env, object, c"kind", string(env, kind));
    object
}

unsafe fn event_value(env: napi_env, event: &Event) -> Option<napi_value> {
    let name = match event.id {
        FILE_LOADED => "loaded",
        RESTART => "restart",
        REPLY => "reply",
        END_FILE => "end",
        SHUTDOWN | QUEUE_OVERFLOW => "failure",
        PROPERTY => "property",
        _ => return None,
    };
    let value = notification(env, name);
    if event.id == REPLY {
        put(env, value, c"ticket", number(env, event.ticket as f64));
        put(env, value, c"error", number(env, event.error as f64));
    } else if event.id == END_FILE && !event.data.is_null() {
        let detail = &*event.data.cast::<EndFile>();
        put(env, value, c"reason", number(env, detail.reason as f64));
        put(env, value, c"error", number(env, detail.error as f64));
    } else if event.id == PROPERTY && !event.data.is_null() {
        let property = &*event.data.cast::<Property>();
        let name = CStr::from_ptr(property.name).to_string_lossy();
        let data = match property.format {
            FLAG if !property.data.is_null() => boolean(env, *property.data.cast::<c_int>() != 0),
            DOUBLE if !property.data.is_null() => number(env, *property.data.cast::<f64>()),
            _ => null(env),
        };
        put(env, value, c"name", string(env, &name));
        put(env, value, c"value", data);
    }
    Some(value)
}

unsafe fn pump(env: napi_env, id: u32) {
    let Some(api) = api() else { return };
    let result = PLAYERS.with(|players| {
        let players = players.borrow();
        let player = players.get(&id)?;
        player.wake.queued.store(false, Ordering::Release);
        let mut values = ptr::null_mut();
        napi_create_array(env, &mut values);
        let mut index = 0;
        loop {
            let event = &*(api.wait)(player.handle, 0.0);
            if event.id == 0 {
                break;
            }
            if let Some(value) = event_value(env, event) {
                napi_set_element(env, values, index, value);
                index += 1;
            }
        }
        if (api.render_update)(player.render) & UPDATE_FRAME != 0 {
            napi_set_element(env, values, index, notification(env, "frame"));
            index += 1;
        }
        (index > 0).then(|| (dereference(env, player.callback), values))
    });
    if let Some((callback, values)) = result {
        // The callback may dispose the player. No registry borrow survives.
        invoke(env, callback, &[values]);
    }
}

unsafe extern "C" fn available(env: napi_env, _: napi_callback_info) -> napi_value {
    boolean(env, api().is_some())
}

unsafe extern "C" fn create(env: napi_env, info: napi_callback_info) -> napi_value {
    let Some(api) = api() else {
        return throw(env, "libmpv is unavailable");
    };
    let [callback] = arguments::<1>(env, info);
    let mut kind = 0;
    if napi_typeof(env, callback, &mut kind) != NAPI_OK || kind != NAPI_FUNCTION {
        return throw(env, "mpv.create needs an event callback");
    }
    let handle = (api.create)();
    if handle.is_null() {
        return throw(env, "libmpv could not create a player");
    }
    for (name, value) in [
        (c"config", c"no"),
        (c"load-scripts", c"no"),
        (c"ytdl", c"no"),
        (c"terminal", c"no"),
        (c"idle", c"yes"),
        (c"pause", c"yes"),
        (c"vo", c"libmpv"),
        (c"network-timeout", c"10"),
    ] {
        (api.option)(handle, name.as_ptr(), value.as_ptr());
    }
    if std::env::var_os("SOLID_DESKTOP_TEST").is_some() {
        (api.option)(handle, c"ao".as_ptr(), c"null".as_ptr());
    }
    if (api.initialize)(handle) < 0 {
        (api.destroy)(handle);
        return throw(env, "libmpv initialization failed");
    }
    let mut render = ptr::null_mut();
    let mut params = [
        RenderParam {
            kind: API_TYPE,
            data: c"sw".as_ptr().cast_mut().cast(),
        },
        RenderParam {
            kind: 0,
            data: ptr::null_mut(),
        },
    ];
    if (api.render_create)(&mut render, handle, params.as_mut_ptr()) < 0 {
        (api.destroy)(handle);
        return throw(env, "libmpv software rendering is unavailable");
    }
    let id = NEXT_ID.fetch_add(1, Ordering::Relaxed);
    let mut wake_state = Box::new(Wake {
        id,
        queued: AtomicBool::new(false),
    });
    let pointer = (&mut *wake_state as *mut Wake).cast();
    PLAYERS.with(|players| {
        players.borrow_mut().insert(
            id,
            Player {
                handle,
                render,
                callback: reference(env, callback),
                wake: wake_state,
                scratch: Vec::new(),
            },
        )
    });
    (api.on_event)(handle, Some(wake), pointer);
    (api.on_frame)(render, Some(wake), pointer);
    for (name, format) in [
        (c"time-pos", DOUBLE),
        (c"duration", DOUBLE),
        (c"seekable", FLAG),
        (c"pause", FLAG),
        (c"paused-for-cache", FLAG),
    ] {
        (api.observe)(handle, 0, name.as_ptr(), format);
    }
    number(env, id as f64)
}

unsafe extern "C" fn command(env: napi_env, info: napi_callback_info) -> napi_value {
    let [id, ticket, input] = arguments::<3>(env, info);
    let id = number_or(env, id, 0.0) as u32;
    let ticket = number_or(env, ticket, 0.0) as u64;
    let mut count = 0;
    if napi_get_array_length(env, input, &mut count) != NAPI_OK || !(1..=8).contains(&count) {
        return throw(env, "mpv.command needs a command array");
    }
    let mut arguments = Vec::with_capacity(count as usize);
    for index in 0..count {
        let mut item = ptr::null_mut();
        napi_get_element(env, input, index, &mut item);
        let Some(value) = string_argument(env, item).and_then(|value| CString::new(value).ok())
        else {
            return throw(
                env,
                "mpv.command arguments must be strings without NUL bytes",
            );
        };
        arguments.push(value);
    }
    if !matches!(arguments[0].as_bytes(), b"loadfile" | b"set" | b"seek") {
        return throw(env, "unsupported native media command");
    }
    let mut pointers: Vec<_> = arguments.iter().map(|value| value.as_ptr()).collect();
    pointers.push(ptr::null());
    let result = PLAYERS.with(|players| {
        let players = players.borrow();
        players
            .get(&id)
            .map(|player| (api().unwrap().command)(player.handle, ticket, pointers.as_ptr()))
    });
    match result {
        Some(code) if code >= 0 => undefined(env),
        _ => throw(env, "libmpv rejected the command"),
    }
}

unsafe extern "C" fn frame(env: napi_env, info: napi_callback_info) -> napi_value {
    let [id, w, h] = arguments::<3>(env, info);
    let id = number_or(env, id, 0.0) as u32;
    let width = number_or(env, w, 0.0) as usize;
    let height = number_or(env, h, 0.0) as usize;
    if !(1..=1280).contains(&width) || !(1..=1280).contains(&height) {
        return throw(env, "mpv.frame size must be between 1 and 1280");
    }
    let rendered = PLAYERS.with(|players| {
        let mut players = players.borrow_mut();
        let player = players.get_mut(&id)?;
        let row = width * 4;
        let mut stride = row.next_multiple_of(64);
        player.scratch.resize(stride * height + 63, 0);
        let offset = player.scratch.as_ptr().align_offset(64);
        let pixels = &mut player.scratch[offset..offset + stride * height];
        let mut size = [width as c_int, height as c_int];
        let mut wait: c_int = 0;
        let mut params = [
            RenderParam {
                kind: SW_SIZE,
                data: size.as_mut_ptr().cast(),
            },
            RenderParam {
                kind: SW_FORMAT,
                data: c"rgb0".as_ptr().cast_mut().cast(),
            },
            RenderParam {
                kind: SW_STRIDE,
                data: (&mut stride as *mut usize).cast(),
            },
            RenderParam {
                kind: SW_POINTER,
                data: pixels.as_mut_ptr().cast(),
            },
            RenderParam {
                kind: BLOCK_FOR_TARGET,
                data: (&mut wait as *mut c_int).cast(),
            },
            RenderParam {
                kind: 0,
                data: ptr::null_mut(),
            },
        ];
        if (api().unwrap().render_frame)(player.render, params.as_mut_ptr()) < 0 {
            return None;
        }
        let mut rgba = Vec::with_capacity(row * height);
        for line in pixels.chunks_exact(stride) {
            rgba.extend_from_slice(&line[..row]);
        }
        // libmpv's rgb0 leaves the fourth byte unspecified.
        for pixel in rgba.chunks_exact_mut(4) {
            pixel[3] = 255;
        }
        Some(rgba)
    });
    match rendered {
        Some(bytes) => adopt_bytes(env, bytes),
        None => throw(env, "libmpv could not render the frame"),
    }
}

unsafe extern "C" fn dispose(env: napi_env, info: napi_callback_info) -> napi_value {
    let [id] = arguments::<1>(env, info);
    let id = number_or(env, id, 0.0) as u32;
    if let Some(player) = PLAYERS.with(|players| players.borrow_mut().remove(&id)) {
        let api = api().unwrap();
        (api.on_event)(player.handle, None, ptr::null_mut());
        (api.on_frame)(player.render, None, ptr::null_mut());
        (api.render_free)(player.render);
        (api.destroy)(player.handle);
        napi_delete_reference(env, player.callback);
    }
    undefined(env)
}

pub unsafe fn install(env: napi_env, host: napi_value) {
    let bridge = define_object(env, host, c"mpv");
    define_function(env, bridge, c"available", available);
    define_function(env, bridge, c"create", create);
    define_function(env, bridge, c"command", command);
    define_function(env, bridge, c"frame", frame);
    define_function(env, bridge, c"dispose", dispose);
}
