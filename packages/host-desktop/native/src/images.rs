//! Image decoding on a worker thread: PNG, JPEG, WebP and GIF (its first
//! frame) to 8-bit RGBA, with what `createImageBitmap` takes besides the
//! image: a source rectangle, a size to resample to, the EXIF orientation,
//! a vertical flip and the alpha.
//!
//! The steps are `createImageBitmap`'s, in its order: decode, orient (EXIF,
//! unless `imageOrientation` is `none`), crop (in the oriented image's
//! pixels), resample, flip (`flipY`). Resampling multiplies colour by alpha
//! first, so that a transparent pixel's colour does not bleed into its
//! neighbours, and divides it back out afterwards when straight alpha was
//! asked for. All of it runs on the decode pool; a decode can be cancelled
//! until its image reaches JavaScript. The source may also be a decoded
//! image's pixels (`createImageBitmap` of an `ImageBitmap`): then there is
//! nothing to decode or orient, and its alpha is taken as it is.
//!
//! A decoded image reaches JavaScript as `{ width, height, data, close() }`,
//! the shape of an `ImageBitmap` plus its pixels. `data` is a `Uint8Array`
//! over the decoder's own buffer, so nothing is copied on the way to
//! `gl.texImage2D`, and `close()` frees the pixels at once.
//!
//! Hermes does neither for memory it is handed: it does not count it toward
//! a collection, and detaching the buffer does not free it, a later
//! collection does. So the pixels sit in a slot that the buffer and the
//! image share. `close()` detaches the buffer, after which no view reaches
//! the memory, and frees what is in the slot; the collector frees only what
//! is still there. The renderer closes every image once it has uploaded it.

use crate::gl::BITMAP_TAG;
use crate::napi::*;
use crate::runtime::invoke;
use crate::worker::{self, Completion};
use fast_image_resize as resize;
use image::error::{ImageError, ImageFormatHint};
use image::metadata::Orientation;
use image::{DynamicImage, ImageDecoder, ImageReader};
use std::cell::{Cell, RefCell};
use std::collections::HashMap;
use std::ffi::{c_void, CStr};
use std::io::Cursor;
use std::ptr;
use std::rc::Rc;
use std::sync::atomic::{AtomicBool, Ordering};
use std::sync::Arc;

/// The most pixels a cropped or resampled image may have: 1 GiB of RGBA.
const MAX_PIXELS: u64 = 1 << 28;

struct Decoded {
    width: u32,
    height: u32,
    pixels: Vec<u8>,
}

/// The part of the image to keep, as `createImageBitmap` takes it: the
/// rectangle may reach outside the image, where it is transparent.
struct Crop {
    x: i64,
    y: i64,
    width: u32,
    height: u32,
}

/// `resizeQuality`: the filter that resamples.
#[derive(Clone, Copy, Debug, PartialEq)]
enum Quality {
    /// Nearest neighbour.
    Pixelated,
    Low,
    Medium,
    High,
}

/// `imageOrientation`.
#[derive(Clone, Copy, Debug, PartialEq)]
enum Orient {
    /// As the image's EXIF orientation says.
    FromImage,
    /// As the pixels are stored, whatever the EXIF data says.
    AsStored,
    /// As the EXIF orientation says, then upside down.
    FlipY,
}

/// Pixels given instead of an encoded image: a decoded image's, which
/// `createImageBitmap` takes as a source (the renderer resizes one it had
/// to decode at its own size).
#[derive(Clone, Copy)]
struct Raw {
    width: u32,
    height: u32,
    /// Whether colour is multiplied by alpha in them.
    premultiplied: bool,
}

struct Options {
    crop: Option<Crop>,
    resize_width: Option<u32>,
    resize_height: Option<u32>,
    quality: Quality,
    orientation: Orient,
    premultiply: bool,
    /// The bytes are RGBA pixels of this size, not an encoded image.
    pixels: Option<Raw>,
}

/// Why a decode gave no image.
#[derive(Debug)]
enum Failure {
    Cancelled,
    /// The scene contract's reason (`decode`, `unsupported`) and a message.
    Error(&'static str, String),
}

impl From<ImageError> for Failure {
    fn from(error: ImageError) -> Failure {
        let reason = match &error {
            // A format it knows and does not decode (AVIF), or larger than
            // the decoder's limits.
            ImageError::Unsupported(unsupported) if unsupported.format_hint() != ImageFormatHint::Unknown => {
                "unsupported"
            }
            ImageError::Limits(_) => "unsupported",
            // Bytes that are no image it knows, or a broken one.
            _ => "decode",
        };
        Failure::Error(reason, format!("Cannot decode the image: {error}"))
    }
}

fn internal(error: impl std::fmt::Display) -> Failure {
    Failure::Error("decode", format!("Cannot decode the image: {error}"))
}

/// The size `createImageBitmap` resamples a `width` x `height` rectangle
/// to: one side given keeps the proportions, rounded up.
fn output_size(width: u32, height: u32, resize_width: Option<u32>, resize_height: Option<u32>) -> (u32, u32) {
    let scaled = |side: u32, by: u32, of: u32| (side as u64 * by as u64).div_ceil(of as u64).max(1);
    let clamp = |side: u64| side.min(u32::MAX as u64) as u32;
    match (resize_width, resize_height) {
        (Some(w), Some(h)) => (w, h),
        (Some(w), None) => (w, clamp(scaled(height, w, width))),
        (None, Some(h)) => (clamp(scaled(width, h, height)), h),
        (None, None) => (width, height),
    }
}

/// `bytes` decoded and oriented, or taken as the pixels `raw` describes;
/// whether any pixel is not opaque, and whether colour is multiplied by
/// alpha.
fn source(
    bytes: Arc<Vec<u8>>,
    raw: Option<Raw>,
    orientation: Orient,
    go_on: impl Fn() -> Result<(), Failure>,
) -> Result<(Decoded, bool, bool), Failure> {
    if let Some(Raw { width, height, premultiplied }) = raw {
        // A decoded image's own pixels, copied here unless it was closed
        // meanwhile. It has no EXIF data: only flipY changes it.
        let pixels = Arc::try_unwrap(bytes).unwrap_or_else(|shared| shared.as_slice().to_vec());
        let has_alpha = pixels.chunks_exact(4).any(|pixel| pixel[3] != u8::MAX);
        return Ok((Decoded { width, height, pixels }, has_alpha, premultiplied));
    }
    let mut decoder = ImageReader::new(Cursor::new(bytes.as_slice()))
        .with_guessed_format()
        .map_err(ImageError::from)?
        .into_decoder()?;
    let orientation = match orientation {
        Orient::AsStored => Orientation::NoTransforms,
        // Unreadable EXIF data is no orientation.
        Orient::FromImage | Orient::FlipY => decoder.orientation().unwrap_or(Orientation::NoTransforms),
    };
    let image = DynamicImage::from_decoder(decoder)?;
    go_on()?;
    let has_alpha = image.color().has_alpha();
    let mut image = DynamicImage::ImageRgba8(image.into_rgba8());
    image.apply_orientation(orientation);
    let image = image.into_rgba8();
    let (width, height) = image.dimensions();
    if width == 0 || height == 0 {
        // A GIF can say so. There is nothing to draw, or to resample.
        return Err(internal("it has no pixels"));
    }
    Ok((Decoded { width, height, pixels: image.into_raw() }, has_alpha, false))
}

fn decode(bytes: Arc<Vec<u8>>, options: &Options, cancelled: &AtomicBool) -> Result<Decoded, Failure> {
    let go_on = || if cancelled.load(Ordering::Relaxed) { Err(Failure::Cancelled) } else { Ok(()) };
    go_on()?;
    let (mut decoded, mut has_alpha, premultiplied) = source(bytes, options.pixels, options.orientation, go_on)?;
    let (width, height) = (decoded.width, decoded.height);

    if let Some(crop) = &options.crop {
        let (right, bottom) = (crop.x + crop.width as i64, crop.y + crop.height as i64);
        if (crop.x, crop.y, right, bottom) != (0, 0, width as i64, height as i64) {
            // Past the image's edges the rectangle is transparent.
            has_alpha |= crop.x < 0 || crop.y < 0 || right > width as i64 || bottom > height as i64;
            decoded = cut(&decoded, crop);
        }
    }
    let (out_width, out_height) =
        output_size(decoded.width, decoded.height, options.resize_width, options.resize_height);
    if out_width as u64 * out_height as u64 > MAX_PIXELS {
        return Err(Failure::Error(
            "unsupported",
            format!("Cannot decode the image at {out_width} x {out_height}: more than {MAX_PIXELS} pixels"),
        ));
    }
    go_on()?;
    // Opaque pixels are the same either way.
    let alpha = has_alpha.then_some(Alpha { premultiplied, premultiply: options.premultiply });
    if (out_width, out_height) != (decoded.width, decoded.height) {
        decoded = resample(decoded, out_width, out_height, options.quality, alpha)?;
    } else if let Some(alpha) = alpha.filter(|alpha| alpha.premultiplied != alpha.premultiply) {
        let mut image = rgba(decoded)?;
        let mul_div = resize::MulDiv::default();
        if alpha.premultiply {
            mul_div.multiply_alpha_inplace(&mut image).map_err(internal)?;
        } else {
            mul_div.divide_alpha_inplace(&mut image).map_err(internal)?;
        }
        decoded = Decoded { width: image.width(), height: image.height(), pixels: image.into_vec() };
    }
    if options.orientation == Orient::FlipY {
        flip_rows(&mut decoded);
    }
    Ok(decoded)
}

fn rgba(decoded: Decoded) -> Result<resize::images::Image<'static>, Failure> {
    resize::images::Image::from_vec_u8(decoded.width, decoded.height, decoded.pixels, resize::PixelType::U8x4)
        .map_err(internal)
}

/// The alpha of an image that has some: whether its colour is multiplied
/// by alpha now, and whether it is to be.
#[derive(Clone, Copy)]
struct Alpha {
    premultiplied: bool,
    premultiply: bool,
}

/// `decoded` resampled to `width` x `height`, with colour multiplied by
/// alpha while it is (when the image has any `alpha`), and left so with
/// `premultiply`.
fn resample(
    decoded: Decoded,
    width: u32,
    height: u32,
    quality: Quality,
    alpha: Option<Alpha>,
) -> Result<Decoded, Failure> {
    use resize::{FilterType, ResizeAlg};
    let mul_div = resize::MulDiv::default();
    let mut source = rgba(decoded)?;
    if alpha.is_some_and(|alpha| !alpha.premultiplied) {
        mul_div.multiply_alpha_inplace(&mut source).map_err(internal)?;
    }
    let algorithm = match quality {
        Quality::Pixelated => ResizeAlg::Nearest,
        Quality::Low => ResizeAlg::Convolution(FilterType::Bilinear),
        Quality::Medium => ResizeAlg::Convolution(FilterType::CatmullRom),
        Quality::High => ResizeAlg::Convolution(FilterType::Lanczos3),
    };
    let mut target = resize::images::Image::new(width, height, resize::PixelType::U8x4);
    // The alpha is already taken care of.
    let options = resize::ResizeOptions::new().resize_alg(algorithm).use_alpha(false);
    resize::Resizer::new().resize(&source, &mut target, &options).map_err(internal)?;
    drop(source);
    if alpha.is_some_and(|alpha| !alpha.premultiply) {
        mul_div.divide_alpha_inplace(&mut target).map_err(internal)?;
    }
    Ok(Decoded { width, height, pixels: target.into_vec() })
}

fn cut(image: &Decoded, crop: &Crop) -> Decoded {
    let mut pixels = vec![0u8; crop.width as usize * crop.height as usize * 4];
    // The columns and rows of the rectangle that lie inside the image.
    let left = crop.x.clamp(0, image.width as i64);
    let right = (crop.x + crop.width as i64).clamp(0, image.width as i64);
    let top = crop.y.clamp(0, image.height as i64);
    let bottom = (crop.y + crop.height as i64).clamp(0, image.height as i64);
    let run = (right - left).max(0) as usize * 4;
    for y in top..bottom {
        if run == 0 {
            break;
        }
        let from = (y as usize * image.width as usize + left as usize) * 4;
        let to = ((y - crop.y) as usize * crop.width as usize + (left - crop.x) as usize) * 4;
        pixels[to..to + run].copy_from_slice(&image.pixels[from..from + run]);
    }
    Decoded { width: crop.width, height: crop.height, pixels }
}

fn flip_rows(image: &mut Decoded) {
    let row = image.width as usize * 4;
    let height = image.height as usize;
    for y in 0..height / 2 {
        let (top, bottom) = image.pixels.split_at_mut((height - 1 - y) * row);
        top[y * row..(y + 1) * row].swap_with_slice(&mut bottom[..row]);
    }
}

/// Decodes not yet handed to JavaScript, by id: the flag that cancels one,
/// and its callback. A cancelled decode is no longer here. With the last id
/// given.
type Jobs = (u32, HashMap<u32, (Arc<AtomicBool>, napi_ref)>);

thread_local! {
    /// The `close` method every decoded image shares.
    static CLOSE: Cell<napi_ref> = const { Cell::new(ptr::null_mut()) };
    static JOBS: RefCell<Jobs> = RefCell::new((0, HashMap::new()));
}

/// Decoded pixels, empty once freed. The `ArrayBuffer` JavaScript reads them
/// through holds one share and the image another, until its `close()`; the
/// last share to go lets go of what is left. Only the JavaScript thread has
/// these shares. The pixels themselves are also held by a decode that
/// takes the image as its source, on its worker, until it has copied them:
/// so a `close()` meanwhile frees them only after that.
type Pixels = Rc<Cell<Option<Arc<Vec<u8>>>>>;

unsafe fn share(pixels: &Pixels) -> *mut c_void {
    Box::into_raw(Box::new(pixels.clone())).cast()
}

/// The finalizer of either share: `hint` is a `Box<Pixels>`.
unsafe extern "C" fn release(_env: napi_env, _data: *mut c_void, hint: *mut c_void) {
    drop(Box::from_raw(hint.cast::<Pixels>()));
}

/// `image.close()`: frees the pixels. The image is empty afterwards, an
/// upload of it throws, and closing it again does nothing.
unsafe extern "C" fn close(env: napi_env, info: napi_callback_info) -> napi_value {
    let mut this = ptr::null_mut();
    let mut argc = 0usize;
    napi_get_cb_info(env, info, &mut argc, ptr::null_mut(), &mut this, ptr::null_mut());
    let mut decoded = false;
    if napi_check_object_type_tag(env, this, &BITMAP_TAG, &mut decoded) != NAPI_OK || !decoded {
        return throw(env, "close: not a decoded image");
    }
    // The first close takes the image's share; a second finds none.
    let mut pixels = ptr::null_mut();
    if napi_remove_wrap(env, this, &mut pixels) != NAPI_OK || pixels.is_null() {
        return undefined(env);
    }
    let pixels = Box::from_raw(pixels.cast::<Pixels>());
    // `data` is read-only, so its buffer is the one over the pixels.
    let (mut data, mut buffer) = (ptr::null_mut(), ptr::null_mut());
    napi_get_named_property(env, this, c"data".as_ptr(), &mut data);
    let detached = napi_get_typedarray_info(
        env,
        data,
        ptr::null_mut(),
        ptr::null_mut(),
        ptr::null_mut(),
        &mut buffer,
        ptr::null_mut(),
    ) == NAPI_OK
        && napi_detach_arraybuffer(env, buffer) == NAPI_OK;
    if detached {
        drop(pixels.take());
    }
    undefined(env)
}

unsafe fn bitmap(env: napi_env, decoded: Decoded) -> napi_value {
    let mut pixels = decoded.pixels;
    let (address, length) = (pixels.as_mut_ptr(), pixels.len());
    let pixels: Pixels = Rc::new(Cell::new(Some(Arc::new(pixels))));
    let mut buffer = ptr::null_mut();
    napi_create_external_arraybuffer(env, address.cast(), length, Some(release), share(&pixels), &mut buffer);
    let mut data = ptr::null_mut();
    napi_create_typedarray(env, NAPI_UINT8_ARRAY, length, buffer, 0, &mut data);
    let mut object = ptr::null_mut();
    napi_create_object(env, &mut object);
    // Read-only, as an `ImageBitmap`'s are: `close()` relies on `data`.
    let property = |name: &CStr, value: napi_value| napi_property_descriptor {
        utf8name: name.as_ptr(),
        name: ptr::null_mut(),
        method: None,
        getter: None,
        setter: None,
        value,
        attributes: NAPI_ENUMERABLE,
        data: ptr::null_mut(),
    };
    let properties = [
        property(c"width", number(env, decoded.width as f64)),
        property(c"height", number(env, decoded.height as f64)),
        property(c"data", data),
        property(c"close", dereference(env, CLOSE.get())),
    ];
    napi_define_properties(env, object, properties.len(), properties.as_ptr());
    napi_type_tag_object(env, object, &BITMAP_TAG);
    // The image's share: `close()` takes it back, or the collector does.
    let image_share = share(&pixels);
    napi_wrap(env, object, image_share, Some(release), image_share, ptr::null_mut());
    object
}

/// `options[name]`, or `None` when it is absent or `undefined`.
unsafe fn field(env: napi_env, options: napi_value, name: &CStr) -> Option<napi_value> {
    let mut value = ptr::null_mut();
    if napi_get_named_property(env, options, name.as_ptr(), &mut value) != NAPI_OK {
        let mut ignored = ptr::null_mut();
        napi_get_and_clear_last_exception(env, &mut ignored);
        return None;
    }
    let mut kind = NAPI_UNDEFINED;
    napi_typeof(env, value, &mut kind);
    (kind != NAPI_UNDEFINED).then_some(value)
}

/// A whole number from 1 to `u32::MAX`, as a size.
unsafe fn side(env: napi_env, value: napi_value) -> Option<u32> {
    let mut kind = NAPI_UNDEFINED;
    napi_typeof(env, value, &mut kind);
    let number = number_or(env, value, f64::NAN);
    (kind == NAPI_NUMBER && number >= 1.0 && number <= u32::MAX as f64).then_some(number as u32)
}

/// The options of `decodeImage`, checked; the message of what is wrong
/// otherwise.
unsafe fn options(env: napi_env, given: napi_value) -> Result<Options, &'static str> {
    let mut kind = NAPI_UNDEFINED;
    napi_typeof(env, given, &mut kind);
    let given = if kind == NAPI_UNDEFINED || kind == NAPI_NULL {
        let mut empty = ptr::null_mut();
        napi_create_object(env, &mut empty);
        empty
    } else {
        given
    };
    let crop = match field(env, given, c"width") {
        None => None,
        Some(width) => {
            let height = field(env, given, c"height");
            let (Some(width), Some(height)) = (side(env, width), height.and_then(|height| side(env, height))) else {
                return Err("decodeImage: the rectangle must have a positive size");
            };
            if width as u64 * height as u64 > MAX_PIXELS {
                return Err("decodeImage: the rectangle is larger than 2^28 pixels");
            }
            let at = |name| field(env, given, name).map_or(0.0, |value| number_or(env, value, 0.0));
            Some(Crop { x: at(c"x") as i64, y: at(c"y") as i64, width, height })
        }
    };
    let resize = |name| match field(env, given, name) {
        None => Ok(None),
        Some(value) => side(env, value).map(Some).ok_or("decodeImage: a resize side must be a whole number above 0"),
    };
    let (resize_width, resize_height) = (resize(c"resizeWidth")?, resize(c"resizeHeight")?);
    let text = |name| field(env, given, name).and_then(|value| string_argument(env, value));
    let quality = match text(c"resizeQuality").as_deref() {
        None | Some("low") => Quality::Low,
        Some("pixelated") => Quality::Pixelated,
        Some("medium") => Quality::Medium,
        Some("high") => Quality::High,
        Some(_) => return Err("decodeImage: resizeQuality must be pixelated, low, medium or high"),
    };
    let orientation = match text(c"imageOrientation").as_deref() {
        None | Some("from-image") => Orient::FromImage,
        Some("none") => Orient::AsStored,
        Some("flipY") => Orient::FlipY,
        Some(_) => return Err("decodeImage: imageOrientation must be from-image, none or flipY"),
    };
    let flag = |object, name| {
        let mut value = false;
        if let Some(given) = field(env, object, name) {
            napi_get_value_bool(env, given, &mut value);
        }
        value
    };
    let premultiply = flag(given, c"premultiply");
    let pixels = match field(env, given, c"pixels") {
        None => None,
        Some(raw) => {
            let size = |name| field(env, raw, name).and_then(|value| side(env, value));
            let (Some(width), Some(height)) = (size(c"width"), size(c"height")) else {
                return Err("decodeImage: pixels must have a positive width and height");
            };
            Some(Raw { width, height, premultiplied: flag(raw, c"premultiplied") })
        }
    };
    Ok(Options { crop, resize_width, resize_height, quality, orientation, premultiply, pixels })
}

/// An `Error` with the scene contract's `reason`.
unsafe fn failure(env: napi_env, reason: &str, message: &str) -> napi_value {
    let error = error(env, message);
    napi_set_named_property(env, error, c"reason".as_ptr(), string(env, reason));
    error
}

/// The pixels of `image`, a decoded image not yet closed.
unsafe fn shared_pixels(env: napi_env, image: napi_value) -> Option<Arc<Vec<u8>>> {
    let mut decoded = false;
    if napi_check_object_type_tag(env, image, &BITMAP_TAG, &mut decoded) != NAPI_OK || !decoded {
        return None;
    }
    let mut share = ptr::null_mut();
    if napi_unwrap(env, image, &mut share) != NAPI_OK || share.is_null() {
        return None;
    }
    let slot = &*share.cast::<Pixels>();
    let pixels = slot.take();
    slot.set(pixels.clone());
    pixels
}

/// What JavaScript gets for decode `id`: `done` with the image or the
/// error, unless the decode was cancelled, when the pixels are freed here.
fn deliver(id: u32, result: Result<Decoded, Failure>) -> Completion {
    Box::new(move |env| unsafe {
        let Some((_, done)) = JOBS.with(|jobs| jobs.borrow_mut().1.remove(&id)) else {
            return;
        };
        let function = dereference(env, done);
        match result {
            Ok(decoded) => invoke(env, function, &[null(env), bitmap(env, decoded)]),
            Err(Failure::Error(reason, message)) => invoke(env, function, &[failure(env, reason, &message)]),
            // Cancelled only through `cancelDecode`, which took the job.
            Err(Failure::Cancelled) => {}
        }
        napi_delete_reference(env, done);
    })
}

/// `__solid.decodeImage(bytes, options, done)`: decodes an encoded image on
/// a worker, then calls `done(null, image)` or `done(error)`, the error
/// with a `reason` (`decode`, `unsupported`). Returns the decode's id for
/// `cancelDecode`. `options`: the source rectangle (`x`, `y`, `width`,
/// `height` in the oriented image's pixels), `resizeWidth`,
/// `resizeHeight`, `resizeQuality` and `imageOrientation` as
/// `createImageBitmap` takes them, `premultiply`, which multiplies colour
/// by alpha, and `pixels` (`{ width, height, premultiplied }`) when `bytes`
/// are a decoded image's RGBA pixels rather than an encoded image.
unsafe extern "C" fn decode_image(env: napi_env, info: napi_callback_info) -> napi_value {
    let [source, given, done] = arguments::<3>(env, info);
    let options = match options(env, given) {
        Ok(options) => options,
        Err(message) => return throw(env, message),
    };
    let bytes = match options.pixels {
        // A decoded image: its pixels, shared with it, not copied here.
        Some(raw) => match shared_pixels(env, source) {
            None => return throw(env, "decodeImage: with pixels, the source must be an open decoded image"),
            Some(pixels) if pixels.len() as u64 != raw.width as u64 * raw.height as u64 * 4 => {
                return throw(env, "decodeImage: pixels must be 4 bytes for each of width x height");
            }
            Some(pixels) => pixels,
        },
        // The one copy on this path: the worker cannot read memory the
        // collector owns. A null pointer (a closed image's `data`) comes
        // only with a length of 0.
        None => match bytes_of(env, source) {
            None => return throw(env, "decodeImage: the image must be an ArrayBuffer or a typed array"),
            Some((_, 0)) => Arc::new(Vec::new()),
            Some((data, length)) => Arc::new(std::slice::from_raw_parts(data, length).to_vec()),
        },
    };
    let mut kind = NAPI_UNDEFINED;
    napi_typeof(env, done, &mut kind);
    if kind != NAPI_FUNCTION {
        return throw(env, "decodeImage: the last argument must be a callback");
    }
    let cancelled = Arc::new(AtomicBool::new(false));
    let id = JOBS.with(|jobs| {
        let mut jobs = jobs.borrow_mut();
        jobs.0 = jobs.0.wrapping_add(1).max(1);
        let id = jobs.0;
        jobs.1.insert(id, (cancelled.clone(), reference(env, done)));
        id
    });
    worker::submit(move || match decode(bytes, &options, &cancelled) {
        // Cancelled: nobody waits, nothing wakes the loop.
        Err(Failure::Cancelled) => None,
        result => Some(deliver(id, result)),
    });
    number(env, id as f64)
}

/// `__solid.cancelDecode(id)`: its `done` is never called, and its pixels
/// are freed as soon as the worker gets to it: before it starts, between
/// its steps, or as its image reaches the JavaScript thread. A decode that
/// has called `done` already, or an unknown id, is left alone.
unsafe extern "C" fn cancel_decode(env: napi_env, info: napi_callback_info) -> napi_value {
    let [id] = arguments::<1>(env, info);
    let id = number_or(env, id, 0.0) as u32;
    if let Some((cancelled, done)) = JOBS.with(|jobs| jobs.borrow_mut().1.remove(&id)) {
        cancelled.store(true, Ordering::Relaxed);
        napi_delete_reference(env, done);
    }
    undefined(env)
}

/// Has the C library map a buffer of 1 MB or more on its own and unmap it
/// when it is freed. By default glibc raises that size to the largest
/// buffer it has seen freed (up to 32 MB), so after one image the next ones
/// come from its heaps, which keep a freed image's pages resident.
#[cfg(all(target_os = "linux", target_env = "gnu"))]
fn unmap_freed_pixels() {
    unsafe { libc::mallopt(libc::M_MMAP_THRESHOLD, 1 << 20) };
}

pub unsafe fn install(env: napi_env, host: napi_value) {
    #[cfg(all(target_os = "linux", target_env = "gnu"))]
    unmap_freed_pixels();
    let mut function = ptr::null_mut();
    napi_create_function(env, c"close".as_ptr(), NAPI_AUTO_LENGTH, close, ptr::null_mut(), &mut function);
    CLOSE.set(reference(env, function));
    define_function(env, host, c"decodeImage", decode_image);
    define_function(env, host, c"cancelDecode", cancel_decode);
}

#[cfg(test)]
mod tests {
    use super::*;

    fn plain() -> Options {
        Options {
            crop: None,
            resize_width: None,
            resize_height: None,
            quality: Quality::Low,
            orientation: Orient::FromImage,
            premultiply: false,
            pixels: None,
        }
    }

    #[test]
    fn one_side_keeps_the_proportions_rounded_up() {
        assert_eq!(output_size(3000, 2000, Some(300), None), (300, 200));
        assert_eq!(output_size(3000, 2000, None, Some(200)), (300, 200));
        assert_eq!(output_size(3000, 2000, Some(7), Some(9)), (7, 9));
        assert_eq!(output_size(1000, 1500, Some(201), None), (201, 302));
        assert_eq!(output_size(3, 1, None, Some(1)), (3, 1));
        assert_eq!(output_size(1000, 1, Some(1), None), (1, 1));
        assert_eq!(output_size(5, 4, None, None), (5, 4));
    }

    #[test]
    fn rows_flip() {
        let mut image = Decoded { width: 1, height: 3, pixels: (0..12).collect() };
        flip_rows(&mut image);
        assert_eq!(image.pixels, [8, 9, 10, 11, 4, 5, 6, 7, 0, 1, 2, 3]);
    }

    #[test]
    fn a_cancelled_decode_stops_before_it_starts() {
        let cancelled = AtomicBool::new(true);
        assert!(matches!(decode(Arc::new(vec![0; 8]), &plain(), &cancelled), Err(Failure::Cancelled)));
    }

    #[test]
    fn failures_name_their_reason() {
        let never = AtomicBool::new(false);
        // No format it knows: not an image.
        let Err(Failure::Error(reason, _)) = decode(Arc::new(vec![1, 2, 3, 4, 5, 6, 7, 8]), &plain(), &never) else {
            panic!("decoded")
        };
        assert_eq!(reason, "decode");
        // AVIF's signature: a format it knows and does not decode.
        let avif = b"\0\0\0\x1cftypavif\0\0\0\0avifmif1miaf";
        let Err(Failure::Error(reason, _)) = decode(Arc::new(avif.to_vec()), &plain(), &never) else { panic!("decoded") };
        assert_eq!(reason, "unsupported");
    }

    /// 4 x 1 pixels: opaque red, half-transparent red as given, transparent
    /// white as given, opaque blue.
    fn raw(premultiplied: bool) -> (Vec<u8>, Options) {
        let half = if premultiplied { [128, 0, 0, 128] } else { [255, 0, 0, 128] };
        let clear = if premultiplied { [0, 0, 0, 0] } else { [255, 255, 255, 0] };
        let pixels = [[255, 0, 0, 255], half, clear, [0, 0, 255, 255]].concat();
        (pixels, Options { pixels: Some(Raw { width: 4, height: 1, premultiplied }), ..plain() })
    }

    #[test]
    fn decoded_pixels_keep_or_change_their_alpha() {
        let never = AtomicBool::new(false);
        for (given, wanted) in [(true, true), (true, false), (false, true), (false, false)] {
            let (pixels, options) = raw(given);
            let decoded = decode(Arc::new(pixels), &Options { premultiply: wanted, ..options }, &never).ok().unwrap();
            let half = &decoded.pixels[4..8];
            assert_eq!(half, if wanted { [128, 0, 0, 128] } else { [255, 0, 0, 128] }, "{given} to {wanted}");
            assert_eq!(&decoded.pixels[..4], [255, 0, 0, 255]);
        }
    }

    #[test]
    fn decoded_pixels_resample_without_bleeding() {
        let never = AtomicBool::new(false);
        for (given, wanted) in [(true, true), (false, true), (true, false), (false, false)] {
            // Half as wide: the transparent white is averaged with its
            // neighbours, and only it has any green, which must not show.
            let (pixels, options) = raw(given);
            let options = Options { resize_width: Some(2), premultiply: wanted, ..options };
            let decoded = decode(Arc::new(pixels), &options, &never).ok().unwrap();
            assert_eq!((decoded.width, decoded.height), (2, 1));
            for pixel in decoded.pixels.chunks_exact(4) {
                assert!(pixel[1] <= 1, "{pixel:?}, {given} to {wanted}");
                if wanted {
                    assert!(pixel[0] <= pixel[3] && pixel[2] <= pixel[3], "{pixel:?}, {given} to {wanted}");
                }
            }
        }
    }

    #[test]
    fn decoded_pixels_resample_once_multiplied() {
        let never = AtomicBool::new(false);
        for (given, wanted) in [(true, true), (false, true), (true, false), (false, false)] {
            // Half-transparent red throughout stays that red, whatever the
            // alpha in and out: multiplied by alpha once, divided once.
            let half = |premultiplied| if premultiplied { [128u8, 0, 0, 128] } else { [255, 0, 0, 128] };
            let raw = Raw { width: 4, height: 2, premultiplied: given };
            let options = Options { pixels: Some(raw), resize_width: Some(2), premultiply: wanted, ..plain() };
            let decoded = decode(Arc::new(half(given).repeat(8)), &options, &never).ok().unwrap();
            for pixel in decoded.pixels.chunks_exact(4) {
                let close = pixel.iter().zip(half(wanted)).all(|(&a, b)| a.abs_diff(b) <= 1);
                assert!(close, "{pixel:?}, {given} to {wanted}");
            }
        }
    }

    #[test]
    fn decoded_pixels_crop() {
        let never = AtomicBool::new(false);
        let (pixels, options) = raw(true);
        let crop = Some(Crop { x: 3, y: 0, width: 2, height: 1 });
        let decoded = decode(Arc::new(pixels), &Options { crop, premultiply: true, ..options }, &never).ok().unwrap();
        assert_eq!(decoded.pixels, [0, 0, 255, 255, 0, 0, 0, 0]);
    }

    #[test]
    fn an_image_with_no_pixels_is_refused() {
        // A GIF whose logical screen is 0 pixels wide: resampling would
        // divide by it, and a panic ends the app (panic = "abort").
        let mut gif = include_bytes!("../tests/fixtures/two-frames.gif").to_vec();
        gif[6..8].fill(0);
        for resize_width in [None, Some(7)] {
            let options = Options { resize_width, ..plain() };
            let Err(Failure::Error(reason, _)) = decode(Arc::new(gif.clone()), &options, &AtomicBool::new(false)) else {
                panic!("decoded")
            };
            assert_eq!(reason, "decode");
        }
    }
}
