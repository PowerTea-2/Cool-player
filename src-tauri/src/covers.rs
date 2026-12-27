//! Covers at the size a list shows them. Embedded ones are often thousands
//! of pixels and several megabytes; a library of those would pass through
//! the webview whole just to fill 44-pixel squares. The small ones are kept
//! on disk, so a library's covers are read from its music only once.

use crate::cache;
use crate::scan::{self, Art, Stamp};
use std::path::Path;

/// The cover in a file, at least `size` pixels on its short side if it has
/// them, or as stored when `size` is None.
pub fn cover(path: &str, size: Option<u32>) -> anyhow::Result<Option<Art>> {
    let Some(size) = size.filter(|s| *s > 0) else { return scan::album_art(path) };
    let kept = Stamp::of(Path::new(path)).and_then(|s| {
        Some(cache::dir("covers")?.join(cache::key(&format!("{path}\0{}\0{}\0{size}", s.modified, s.bytes))))
    });
    if let Some(data) = kept.as_ref().and_then(|k| std::fs::read(k).ok()) {
        // An empty file remembers that there is no cover.
        return Ok((!data.is_empty()).then(|| Art { mime: "image/jpeg".into(), data }));
    }
    let art = scan::album_art(path)?;
    let small = match &art {
        None => Some(Vec::new()),
        Some(a) => shrink(&a.data, size),
    };
    let Some(data) = small else { return Ok(art) }; // not a kind that can be shrunk
    if let Some(k) = kept {
        let _ = k.parent().map(std::fs::create_dir_all);
        // Whole or not at all, should two ask for it at once.
        let part = k.with_extension(format!("{:?}", std::thread::current().id()).replace(|c: char| !c.is_ascii_digit(), ""));
        if std::fs::write(&part, &data).is_ok() {
            let _ = std::fs::rename(&part, &k);
        }
    }
    Ok((!data.is_empty()).then(|| Art { mime: "image/jpeg".into(), data }))
}

#[cfg(target_os = "android")]
use crate::android::shrink;

/// About `size` pixels on its short side, as a JPEG.
#[cfg(not(target_os = "android"))]
fn shrink(data: &[u8], size: u32) -> Option<Vec<u8>> {
    let img = image::load_from_memory(data).ok()?;
    let short = img.width().min(img.height());
    if short == 0 {
        return None;
    }
    // Never enlarged. thumbnail() averages every pixel that falls into one
    // of the small ones, so fine detail doesn't sparkle.
    let k = (size as f64 / short as f64).min(1.0);
    let of = |n: u32| ((n as f64 * k).round() as u32).max(1);
    let small = if k < 1.0 { img.thumbnail_exact(of(img.width()), of(img.height())) } else { img };
    let mut out = Vec::new();
    image::codecs::jpeg::JpegEncoder::new_with_quality(&mut out, 88).encode_image(&small.to_rgb8()).ok()?;
    Some(out)
}

#[cfg(all(test, not(target_os = "android")))]
mod tests {
    use super::*;

    #[test]
    fn shrinks_to_the_short_side_and_never_enlarges() {
        let png = |w, h| {
            let mut out = std::io::Cursor::new(Vec::new());
            image::RgbaImage::from_pixel(w, h, image::Rgba([200, 40, 40, 255])).write_to(&mut out, image::ImageFormat::Png).unwrap();
            out.into_inner()
        };
        let size = |data: &[u8]| {
            let i = image::load_from_memory(data).unwrap();
            (i.width(), i.height())
        };
        assert_eq!(size(&shrink(&png(1000, 500), 128).unwrap()), (256, 128));
        assert_eq!(size(&shrink(&png(60, 90), 128).unwrap()), (60, 90));
        assert!(shrink(b"not a picture", 128).is_none());
    }
}
