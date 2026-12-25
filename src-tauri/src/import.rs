//! Copying picked files into the app's own music folder.
//!
//! A phone app can't read a folder elsewhere on the device, so music comes
//! in by the file and is sorted into one folder per album, which is how
//! the library groups it.

use crate::scan;
use anyhow::{anyhow, Result};
use std::fs;
use std::path::{Path, PathBuf};

/// Moves `file` to `root/<artist - album>/<name>` and returns where it is
/// now. A file that is already there is left alone, not duplicated.
pub fn import_file(file: &Path, root: &Path) -> Result<PathBuf> {
    let track = scan::read_track(file)?;
    let name = file.file_name().ok_or_else(|| anyhow!("{} has no file name", file.display()))?;
    let dir = root.join(album_folder(&track.artist, &track.album));
    fs::create_dir_all(&dir)?;

    let size = fs::metadata(file)?.len();
    let mut dest = dir.join(name);
    let mut n = 2;
    while let Ok(existing) = fs::metadata(&dest) {
        if existing.len() == size {
            let _ = fs::remove_file(file);
            return Ok(dest);
        }
        let stem = Path::new(name).file_stem().unwrap_or_default().to_string_lossy();
        let ext = Path::new(name).extension().unwrap_or_default().to_string_lossy();
        dest = dir.join(format!("{stem} {n}.{ext}"));
        n += 1;
    }
    // The picker hands over a temporary copy, so moving it is enough;
    // across volumes a move isn't possible and it is copied instead.
    if fs::rename(file, &dest).is_err() {
        fs::copy(file, &dest)?;
        let _ = fs::remove_file(file);
    }
    Ok(dest)
}

/// "Artist - Album", or just the part that is known.
fn album_folder(artist: &str, album: &str) -> String {
    let artist = (artist != scan::UNKNOWN_ARTIST).then_some(artist);
    let album = (album != scan::UNKNOWN_ALBUM).then_some(album);
    let name = match (artist, album) {
        (Some(ar), Some(al)) => format!("{ar} - {al}"),
        (Some(one), None) | (None, Some(one)) => one.to_string(),
        (None, None) => "Loose tracks".to_string(),
    };
    // No separators, nothing hidden, and well within a file name's limit
    // of 255 bytes.
    let clean: String = name.chars().map(|c| if matches!(c, '/' | '\\' | ':') || c.is_control() { '_' } else { c }).take(60).collect();
    let clean = clean.trim().trim_start_matches('.').trim();
    if clean.is_empty() { "Loose tracks".into() } else { clean.to_string() }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn folder_names_are_safe() {
        assert_eq!(album_folder("AC/DC", "Live: 92"), "AC_DC - Live_ 92");
        assert_eq!(album_folder("..", scan::UNKNOWN_ALBUM), "Loose tracks");
        assert_eq!(album_folder(scan::UNKNOWN_ARTIST, scan::UNKNOWN_ALBUM), "Loose tracks");
        assert_eq!(album_folder("Someone", scan::UNKNOWN_ALBUM), "Someone");
        assert!(album_folder(&"é".repeat(400), "b").len() <= 255);
    }

    /// A second of silence as a 16-bit mono WAV.
    fn wav(samples: u32) -> Vec<u8> {
        let data = samples * 2;
        let mut b = Vec::new();
        b.extend(b"RIFF");
        b.extend((36 + data).to_le_bytes());
        b.extend(b"WAVEfmt ");
        b.extend(16u32.to_le_bytes());
        b.extend(1u16.to_le_bytes());
        b.extend(1u16.to_le_bytes());
        b.extend(8000u32.to_le_bytes());
        b.extend(16000u32.to_le_bytes());
        b.extend(2u16.to_le_bytes());
        b.extend(16u16.to_le_bytes());
        b.extend(b"data");
        b.extend(data.to_le_bytes());
        b.resize(b.len() + data as usize, 0);
        b
    }

    #[test]
    fn moves_files_in_without_duplicates() {
        let tmp = std::env::temp_dir().join(format!("ethereal-import-{}", std::process::id()));
        let (inbox, root) = (tmp.join("inbox"), tmp.join("music"));
        fs::create_dir_all(&inbox).unwrap();
        let file = inbox.join("a.wav");

        fs::write(&file, wav(8000)).unwrap();
        let first = import_file(&file, &root).unwrap();
        assert_eq!(first, root.join("Loose tracks/a.wav"));
        assert!(!file.exists());

        // The same file again, then a different one of the same name.
        fs::write(&file, wav(8000)).unwrap();
        assert_eq!(import_file(&file, &root).unwrap(), first);
        fs::write(&file, wav(4000)).unwrap();
        assert_eq!(import_file(&file, &root).unwrap(), root.join("Loose tracks/a 2.wav"));

        fs::write(&file, b"not audio").unwrap();
        assert!(import_file(&file, &root).is_err());
        fs::remove_dir_all(&tmp).unwrap();
    }
}
