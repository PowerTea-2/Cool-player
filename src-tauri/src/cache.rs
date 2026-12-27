//! What the app keeps between runs to be quicker the next time. All of it
//! can be deleted at any moment.

use std::path::PathBuf;

/// The folder for one kind of thing; it may not exist yet.
pub fn dir(name: &str) -> Option<PathBuf> {
    #[cfg(target_os = "android")]
    let cache = crate::android::cache_dir()?;
    #[cfg(not(target_os = "android"))]
    let cache = dirs::cache_dir()?.join("ethereal-player");
    Some(cache.join(name))
}

/// A file name for `input`. FNV-1a: stable across runs and platforms, unlike
/// the std hasher.
pub fn key(input: &str) -> String {
    let mut h: u64 = 0xcbf2_9ce4_8422_2325;
    for b in input.bytes() {
        h ^= b as u64;
        h = h.wrapping_mul(0x0000_0100_0000_01b3);
    }
    format!("{h:016x}")
}
