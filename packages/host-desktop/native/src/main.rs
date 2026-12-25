//! Solid Multiplatform desktop runtime.
//!
//! One executable: the Hermes JavaScript engine, an SDL3 window and a GL
//! surface for the scene. JavaScript reaches the host through Node-API, so
//! the same interface serves native plugins.

#[cfg(all(feature = "accessibility", target_os = "linux"))]
mod a11y;
mod chrome;
mod console;
mod dialog;
mod files;
mod gl;
mod http;
mod http_cache;
mod images;
mod input;
mod intl;
mod keys;
mod napi;
#[cfg(all(feature = "connectivity", target_os = "linux"))]
mod network;
#[cfg(all(feature = "notifications", target_os = "linux"))]
mod notify;
mod pacing;
mod prefs;
mod runtime;
#[cfg(all(feature = "secure-storage", target_os = "linux"))]
mod secrets;
mod stats;
mod storage;
mod system;
mod testing;
mod window;
mod worker;

use napi::*;
use sdl3_sys::everything::*;
use std::ffi::{c_void, CStr, CString};
use std::path::{Path, PathBuf};
use std::process::exit;
use std::ptr;

const USAGE: &str = "usage: solid-desktop [--headless] [--first-frame-exit] [--title-bar=native|custom|hidden] [--window-size=WxH] [--min-window-size=WxH] <script.js | script.hbc> [argument...]
       solid-desktop [--headless] [--first-frame-exit] [--title-bar=...] [--window-size=WxH] [--min-window-size=WxH] --script <script.js | script.hbc> [argument...]
       solid-desktop --compile <script.js> <script.hbc>
       solid-desktop --version | --diagnostics [--title-bar=...]

A packaged app runs its resource directory's app.hbc or app.js without naming
a script. Everything after the options is the
app's arguments. --first-frame-exit prints that the first frame reached the
screen and ends, for tests that must not leave a window open.

--title-bar chooses the window's chrome at startup: native (the default) keeps
the window system's decorations, custom and hidden create a borderless window
whose scene draws its own. --window-size is the window's size as it opens
(1280x720 by default) and --min-window-size the smallest it can be made (none
by default), both in layout units, which the display's scale turns into
pixels. The packaging step writes the same settings to resources/app.json,
which is read before SDL starts; an explicit flag wins.";

/// The commit this executable was built from (`build.rs`), or `unknown`.
const COMMIT: &str = env!("SOLID_DESKTOP_COMMIT");

/// Whether SDL is part of this executable or a library the system supplies.
const SDL_LINKAGE: &str = if cfg!(feature = "static-sdl") { "static" } else { "dynamic" };

/// `--diagnostics`: what this executable is made of, one fact per line. The
/// video drivers are the ones compiled into SDL, not the ones that would
/// start here: nothing is initialised.
unsafe fn diagnostics() -> ! {
    println!("solid-desktop {}", env!("CARGO_PKG_VERSION"));
    println!("commit {COMMIT}");
    println!("target {}-{}", std::env::consts::OS, std::env::consts::ARCH);
    let version = SDL_GetVersion();
    println!("sdl {}.{}.{} {SDL_LINKAGE}", version / 1_000_000, version / 1000 % 1000, version % 1000);
    // The mode the next run would ask for: the flag, else app.json beside a
    // packaged app, else native. Nothing is decided from SDL here.
    let args: Vec<String> = std::env::args().skip(1).collect();
    let requested = title_bar_argument(&args).unwrap_or(chrome::Mode::Native);
    println!("title-bar {}", requested.as_str());
    // The active driver, if video can start at all. No window is opened.
    let driver = if SDL_Init(SDL_INIT_VIDEO) {
        let name = SDL_GetCurrentVideoDriver();
        if name.is_null() { "none".to_string() } else { CStr::from_ptr(name).to_string_lossy().into_owned() }
    } else {
        "none".to_string()
    };
    println!("video-driver {driver}");
    println!("hit-testing not-installed (no window; the running app reports it)");
    let drivers: Vec<String> = (0..SDL_GetNumVideoDrivers())
        .map(|index| SDL_GetVideoDriver(index))
        .filter(|name| !name.is_null())
        .map(|name| CStr::from_ptr(name).to_string_lossy().into_owned())
        .collect();
    println!("video-drivers {}", drivers.join(" "));
    let accessibility = cfg!(all(feature = "accessibility", target_os = "linux"));
    println!("accessibility {}", if accessibility { "at-spi" } else { "none" });
    let notifications = cfg!(all(feature = "notifications", target_os = "linux"));
    println!("notifications {}", if notifications { "dbus" } else { "none" });
    let connectivity = cfg!(all(feature = "connectivity", target_os = "linux"));
    println!("connectivity {}", if connectivity { "networkmanager" } else { "none" });
    let secure_storage = cfg!(all(feature = "secure-storage", target_os = "linux"));
    println!("secure-storage {}", if secure_storage { "dbus" } else { "none" });
    exit(0);
}

/// A path without Windows' verbatim prefix. `canonicalize` on Windows
/// answers `\\?\D:\app`, and JavaScript joins such a path with forward
/// slashes; a verbatim path must use backslashes only, so the prefix is
/// dropped where it names a plain drive path.
fn plain(path: PathBuf) -> PathBuf {
    match path.to_str() {
        Some(text) => match text.strip_prefix(r"\\?\") {
            Some(rest) if rest.as_bytes().get(1) == Some(&b':') => PathBuf::from(rest),
            _ => path,
        },
        None => path,
    }
}

/// The script beside `bin/` in a portable app or in `Contents/Resources`
/// in a macOS bundle. Follow the executable's canonical path so moving the
/// package or launching it through a link does not change resource lookup.
fn packaged_script() -> Option<String> {
    let executable = plain(std::env::current_exe().ok()?.canonicalize().ok()?);
    let bin = executable.parent()?;
    let directory = bin.parent()?;
    let resources = if cfg!(target_os = "macos")
        && bin.file_name().is_some_and(|name| name == "MacOS")
        && directory.file_name().is_some_and(|name| name == "Contents")
    {
        directory.join("Resources")
    } else {
        directory.join("resources")
    };
    ["app.hbc", "app.js"]
        .iter()
        .map(|name| resources.join(name))
        .find(|path| path.is_file())
        .map(|path| path.to_string_lossy().into_owned())
}

/// The options that take a value, as `--name=value` or `--name value`.
const VALUED: [&str; 3] = ["--title-bar", "--window-size", "--min-window-size"];

/// The value of the last `--name=value` (or `--name value`) before `--`,
/// wherever it stands in the command line.
fn option_value<'a>(args: &'a [String], name: &str, needs: &str) -> Option<&'a str> {
    let mut found = None;
    let mut index = 0;
    while index < args.len() {
        let arg = args[index].as_str();
        if arg == "--" {
            break;
        }
        if let Some(value) = arg.strip_prefix(name).and_then(|rest| rest.strip_prefix('=')) {
            found = Some(value);
        } else if arg == name {
            index += 1;
            found = Some(args.get(index).map(String::as_str).unwrap_or_else(|| fail(&format!("{name} needs {needs}"))));
        }
        index += 1;
    }
    found
}

/// `--title-bar=native|custom|hidden`.
fn title_bar_argument(args: &[String]) -> Option<chrome::Mode> {
    let value = option_value(args, "--title-bar", "native, custom or hidden")?;
    let Some(mode) = chrome::Mode::parse(value) else {
        fail(&format!("--title-bar: \"{value}\" is not native, custom or hidden"));
    };
    Some(mode)
}

/// `--window-size=WxH` (each side from 1) or `--min-window-size=WxH` (from
/// 0, which leaves that side free), in layout units.
fn size_argument(args: &[String], name: &str, at_least: f64) -> Option<(f64, f64)> {
    let value = option_value(args, name, "a size such as 1280x720")?;
    let Some(size) = window::parse_size(value, at_least) else {
        fail(&format!("{name}: \"{value}\" is not a size such as 1280x720 (each side from {at_least} to 65535)"));
    };
    Some(size)
}

/// What the command line asks for. A packaged app's script is its own, so
/// every plain argument is the app's (a URL it was opened with); otherwise
/// the first one names the script.
struct CommandLine {
    headless: bool,
    first_frame_exit: bool,
    script: String,
    app_args: Vec<String>,
    title_bar: Option<chrome::Mode>,
    window_size: Option<(f64, f64)>,
    min_window_size: Option<(f64, f64)>,
}

fn command_line(args: Vec<String>) -> CommandLine {
    let title_bar = title_bar_argument(&args);
    let window_size = size_argument(&args, "--window-size", 1.0);
    let min_window_size = size_argument(&args, "--min-window-size", 0.0);
    let (mut headless, mut first_frame_exit, mut script, mut rest) =
        (false, false, None, Vec::new());
    let mut args = args.into_iter().peekable();
    while let Some(arg) = args.next() {
        match arg.as_str() {
            "--headless" => headless = true,
            "--first-frame-exit" => first_frame_exit = true,
            // The value was read (and checked) above.
            flag if VALUED.contains(&flag) => {
                args.next();
            }
            flag if VALUED.iter().any(|name| flag.strip_prefix(name).is_some_and(|rest| rest.starts_with('='))) => {}
            "--script" => script = Some(args.next().unwrap_or_else(|| fail(USAGE))),
            "--" => rest.extend(&mut args),
            flag if flag.starts_with("--") => fail(USAGE),
            _ => rest.push(arg),
        }
    }
    let script = script.or_else(packaged_script).unwrap_or_else(|| {
        if rest.is_empty() {
            fail(USAGE);
        }
        rest.remove(0)
    });
    CommandLine { headless, first_frame_exit, script, app_args: rest, title_bar, window_size, min_window_size }
}

/// The first bytes of Hermes bytecode (its magic number, little-endian).
const BYTECODE_MAGIC: [u8; 8] = 0x1F19_03C1_03BC_1FC6u64.to_le_bytes();

fn fail(message: &str) -> ! {
    eprintln!("{message}");
    exit(2);
}

/// The script's bytes, NUL-terminated so that the engine reads source in
/// place. They live as long as the process: functions are compiled, or read
/// from bytecode, when first called.
fn read_script(path: &str) -> &'static [u8] {
    let mut bytes = std::fs::read(path).unwrap_or_else(|reason| fail(&format!("Cannot read {path}: {reason}")));
    bytes.push(0);
    bytes.leak()
}

/// `--compile`: source to optimized bytecode, which starts faster because
/// nothing is parsed at launch.
unsafe fn compile(input: &str, output: &str) -> ! {
    let source = read_script(input);
    let name = CString::new(input).unwrap();
    let engine = solid_engine_create(ptr::null_mut());
    let env = solid_engine_env(engine);
    let mut scope: *mut c_void = ptr::null_mut();
    napi_open_handle_scope(env, &mut scope);
    let (mut bytecode, mut size) = (ptr::null_mut(), 0usize);
    if solid_engine_compile(engine, source.as_ptr(), source.len(), name.as_ptr(), &mut bytecode, &mut size) != NAPI_OK {
        eprintln!("{}", take_exception(env).unwrap_or_else(|| "compilation failed".into()));
        exit(1);
    }
    if let Err(reason) = std::fs::write(output, std::slice::from_raw_parts(bytecode, size)) {
        fail(&format!("Cannot write {output}: {reason}"));
    }
    solid_engine_free_bytecode(bytecode);
    exit(0);
}

fn main() {
    // The clock starts with the process: `performance.now()` counts from here.
    runtime::now_ns();
    // Before any thread starts: it decides which thread receives SIGUSR1.
    stats::install();
    let args: Vec<String> = std::env::args().skip(1).collect();
    match args.iter().map(String::as_str).collect::<Vec<_>>()[..] {
        ["--compile", input, output] => unsafe { compile(input, output) },
        ["--version"] => {
            println!("solid-desktop {} {COMMIT}", env!("CARGO_PKG_VERSION"));
            exit(0);
        }
        // `--diagnostics` may be told the title bar mode the next run would
        // ask for, as its own output says. Everything else is a usage error.
        [flag, ..] if flag == "--diagnostics" => unsafe { diagnostics() },
        _ => {}
    }
    let CommandLine { headless, first_frame_exit, script, app_args, title_bar, window_size, min_window_size } =
        command_line(args);
    if first_frame_exit {
        runtime::exit_after_first_frame();
    }
    let script = script.as_str();
    let source = read_script(script);
    let name = CString::new(script).unwrap();
    // Assets are named relative to the script: for a packaged app that is
    // its resources directory, wherever the app has been put.
    let directory = Path::new(script)
        .canonicalize()
        .ok()
        .map(plain)
        .and_then(|path| path.parent().map(|parent| parent.to_string_lossy().into_owned()))
        .unwrap_or_else(|| fail(&format!("Cannot resolve the directory of {script}")));
    // The flags win; a packaged app's resources/app.json is next; then the
    // defaults (a native title bar, 1280 x 720 layout units, no minimum).
    // This is read before SDL starts, because the window's flags are fixed
    // at creation and its size is set before it is shown.
    let app_json = std::fs::read_to_string(Path::new(&directory).join("app.json")).unwrap_or_default();
    let requested = title_bar
        .or_else(|| chrome::mode_from_app_json(&app_json))
        .unwrap_or(chrome::Mode::Native);
    let (packaged_size, packaged_minimum) = window::sizing_from_app_json(&app_json);
    let mut sizing = window::Sizing::default();
    if let Some((width, height)) = window_size.or(packaged_size) {
        (sizing.width, sizing.height) = (width, height);
    }
    if let Some((width, height)) = min_window_size.or(packaged_minimum) {
        (sizing.min_width, sizing.min_height) = (width, height);
    }
    unsafe {
        let mut window = ptr::null_mut();
        if !headless {
            // The system's motion preference, asked now so that the answer
            // is in by the time the app first looks (`prefs.rs`).
            prefs::read_at_start();
            // SDL turns the screen saver off for anything with a window unless
            // told otherwise; an app that wants the screen kept awake asks
            // (`window.allowScreenSaver`).
            SDL_SetHint(SDL_HINT_VIDEO_ALLOW_SCREENSAVER, c"1".as_ptr());
            // Closing the window asks the app, which may keep it open
            // (`WindowChrome.onCloseRequest`): SDL must not turn the request
            // into a quit, which nothing can refuse.
            SDL_SetHint(SDL_HINT_QUIT_ON_LAST_WINDOW_CLOSE, c"0".as_ptr());
            // Nothing here opens a joystick or a sensor, and SDL must never
            // start polling for them on its own: with these on and such a
            // device open its event wait wakes every few milliseconds.
            SDL_SetHint(SDL_HINT_AUTO_UPDATE_JOYSTICKS, c"0".as_ptr());
            SDL_SetHint(SDL_HINT_AUTO_UPDATE_SENSORS, c"0".as_ptr());
            if !SDL_Init(SDL_INIT_VIDEO) {
                fail(&format!("SDL could not start a video driver: {}", CStr::from_ptr(SDL_GetError()).to_string_lossy()));
            }
            SDL_GL_SetAttribute(SDL_GL_CONTEXT_PROFILE_MASK, SDL_GL_CONTEXT_PROFILE_ES.0 as i32);
            SDL_GL_SetAttribute(SDL_GL_CONTEXT_MAJOR_VERSION, 3);
            SDL_GL_SetAttribute(SDL_GL_CONTEXT_MINOR_VERSION, 0);
            // The drawing buffer has the display's pixels, not one per point.
            // A custom or hidden title bar makes the window borderless and
            // installs the hit test; a refusal falls back to a native
            // window here, before the first frame. The window is made hidden
            // at the layout size, which is right where window coordinates
            // are points; `open` corrects it where they are pixels, then
            // shows it.
            let (width, height) = (sizing.width.round() as i32, sizing.height.round() as i32);
            window = chrome::create_window(c"Solid", width, height, requested).unwrap_or_else(|reason| fail(&reason));
            window::open(window, sizing);
            worker::wake_through_sdl();
        }

        let engine = solid_engine_create(ptr::null_mut());
        let env = solid_engine_env(engine);
        let mut scope: *mut c_void = ptr::null_mut();
        napi_open_handle_scope(env, &mut scope);
        let mut global = ptr::null_mut();
        napi_get_global(env, &mut global);
        if !window.is_null() {
            gl::create_context(window).unwrap_or_else(|reason| fail(&reason));
        }
        let host = runtime::install(env, engine, global, window);
        napi_set_named_property(env, host, c"appDir".as_ptr(), string(env, &directory));
        // What the app was started with: a URL of its scheme, a file.
        let mut arguments = ptr::null_mut();
        napi_create_array(env, &mut arguments);
        for (index, argument) in app_args.iter().enumerate() {
            napi_set_element(env, arguments, index as u32, string(env, argument));
        }
        napi_set_named_property(env, host, c"args".as_ptr(), arguments);
        console::install(env, engine, global, host);
        files::install(env, host);
        images::install(env, host);
        system::install(env, host);
        storage::install(env, host);
        http::install(env, host);
        intl::install(env, host);
        #[cfg(all(feature = "notifications", target_os = "linux"))]
        notify::install(env, host);
        #[cfg(all(feature = "connectivity", target_os = "linux"))]
        network::install(env, host);
        #[cfg(all(feature = "secure-storage", target_os = "linux"))]
        secrets::install(env, host);
        if !window.is_null() {
            gl::install(env, host);
            window::install(env, host, window);
            input::install(env, host);
            dialog::install(env, host);
            #[cfg(all(feature = "accessibility", target_os = "linux"))]
            a11y::install(env, host, window);
            if std::env::var_os("SOLID_DESKTOP_TEST").is_some() {
                testing::install(env, host);
            }
        }

        let mut result = ptr::null_mut();
        let status = if source.starts_with(&BYTECODE_MAGIC) {
            // Without the terminator: it is not part of the bytecode.
            solid_engine_run_bytecode(engine, source.as_ptr(), source.len() - 1, name.as_ptr(), &mut result)
        } else {
            solid_engine_run(engine, source.as_ptr(), source.len(), name.as_ptr(), &mut result)
        };
        let mut code = 0;
        if status != NAPI_OK {
            // A script that cannot start is fatal; so is bytecode this
            // engine cannot read, which leaves no exception behind.
            let reason = take_exception(env)
                .map(|exception| format!("Uncaught {exception}"))
                .unwrap_or_else(|| format!("{script} is not bytecode this runtime can run"));
            eprintln!("{reason}");
            code = 1;
        }
        solid_engine_drain(engine);
        napi_close_handle_scope(env, scope);
        if code == 0 {
            code = runtime::run(env);
        }
        if stats::enabled() {
            stats::report();
        }
        // No teardown: the process is ending, and worker threads may still
        // hold what a tidy shutdown would free.
        exit(code);
    }
}
