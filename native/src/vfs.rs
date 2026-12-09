//! One view of "things with a path": real files and directories, and archives, which look like
//! directories (`/a/b.zip` lists its entries, `/a/b.zip/1.png` reads one).

use std::fs;
use std::io;
use std::time::SystemTime;

use crate::archive;

/// Metadata of a file, a directory, an archive (a directory here) or an entry inside an archive.
#[derive(Clone, Debug)]
pub struct Entry {
    pub name: String,
    pub is_dir: bool,
    pub is_file: bool,
    pub size: u64,
    pub mtime: f64,
    pub ctime: f64,
}

pub fn millis(time: io::Result<SystemTime>) -> f64 {
    time.ok()
        .and_then(|t| t.duration_since(SystemTime::UNIX_EPOCH).ok())
        .map_or(0.0, |d| d.as_secs_f64() * 1000.0)
}

#[cfg(unix)]
fn ctime_ms(meta: &fs::Metadata) -> f64 {
    use std::os::unix::fs::MetadataExt;
    meta.ctime() as f64 * 1000.0 + meta.ctime_nsec() as f64 / 1e6
}

#[cfg(not(unix))]
fn ctime_ms(meta: &fs::Metadata) -> f64 {
    millis(meta.created())
}

impl Entry {
    /// An entry of the file system; a file that is an archive counts as a directory.
    pub fn from_meta(name: &str, meta: &fs::Metadata) -> Entry {
        let is_archive = meta.is_file() && archive::kind_of(name).is_some();
        Entry {
            name: name.to_string(),
            is_dir: meta.is_dir() || is_archive,
            is_file: meta.is_file() && !is_archive,
            size: meta.len(),
            mtime: millis(meta.modified()),
            ctime: ctime_ms(meta),
        }
    }

    fn from_child(child: &archive::Child, ctime: f64) -> Entry {
        Entry { name: child.name.clone(), is_dir: child.is_dir, is_file: !child.is_dir, size: child.size, mtime: child.mtime, ctime }
    }
}

fn file_name(path: &str) -> String {
    path.trim_end_matches('/').rsplit('/').next().unwrap_or("").to_string()
}

pub fn stat(path: &str) -> Option<Entry> {
    if let Some((archive_path, inner)) = archive::split(path) {
        let meta = fs::metadata(&archive_path).ok()?;
        let whole = Entry::from_meta(&file_name(&archive_path), &meta);
        if inner.is_empty() {
            return Some(whole);
        }
        let items = archive::items(&archive_path).ok()?;
        let name = file_name(&inner);
        if let Ok(pos) = items.binary_search_by(|i| i.path.as_str().cmp(&inner)) {
            let item = &items[pos];
            let child = archive::Child { name, is_dir: false, size: item.size, mtime: if item.mtime == 0.0 { whole.mtime } else { item.mtime } };
            return Some(Entry::from_child(&child, whole.ctime));
        }
        archive::children(&items, &inner, whole.mtime)?;
        return Some(Entry { name, is_dir: true, is_file: false, size: 0, mtime: whole.mtime, ctime: whole.ctime });
    }
    let meta = fs::metadata(path).ok()?; // follows symlinks
    Some(Entry::from_meta(&file_name(path), &meta))
}

/// Why the directory of an archive could not be listed.
#[derive(Debug, PartialEq, Eq)]
pub enum ListError {
    /// The archive needs a password nobody has given yet.
    Locked,
    /// Unreadable, or no such directory.
    Failed,
}

/// Everything in a directory of an archive.
pub fn archive_children(archive_path: &str, inner: &str) -> Result<Vec<Entry>, ListError> {
    let meta = fs::metadata(archive_path).map_err(|_| ListError::Failed)?;
    let whole = Entry::from_meta(&file_name(archive_path), &meta);
    let items = archive::items(archive_path).map_err(|e| match e {
        archive::Error::NeedsPassword => ListError::Locked,
        _ => ListError::Failed,
    })?;
    let children = archive::children(&items, inner, whole.mtime).ok_or(ListError::Failed)?;
    Ok(children.iter().map(|c| Entry::from_child(c, whole.ctime)).collect())
}

/// The bytes of a file, from the disk or from inside an archive.
pub fn read(path: &str) -> Result<Vec<u8>, String> {
    match archive::split(path) {
        Some((archive_path, inner)) if !inner.is_empty() => archive::read(&archive_path, &inner).map_err(|e| e.to_string()),
        _ => fs::read(path).map_err(|e| e.to_string()),
    }
}
