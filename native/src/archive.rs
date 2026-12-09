//! Reading zip, rar and 7z archives in place. Nothing is extracted to disk: the entry list is read
//! once per archive (cached until the file changes) and single entries are decompressed into memory
//! when an image is wanted.
//!
//! The rest of the program sees an archive as a directory: `/a/b/c.zip/sub/1.png` is the entry
//! `sub/1.png` of the archive `/a/b/c.zip` (see `vfs`).

use std::collections::HashSet;
use std::fs::{self, File};
use std::sync::{Arc, Mutex, OnceLock};

#[derive(Clone, Copy, PartialEq, Eq, Debug)]
pub enum Kind {
    Zip,
    Rar,
    SevenZ,
}

/// The archive format a file name stands for (comic book flavours included).
pub fn kind_of(name: &str) -> Option<Kind> {
    let (_, ext) = name.rsplit_once('.')?;
    match ext.to_ascii_lowercase().as_str() {
        "zip" | "cbz" => Some(Kind::Zip),
        "rar" | "cbr" => Some(Kind::Rar),
        "7z" | "cb7" => Some(Kind::SevenZ),
        _ => None,
    }
}

/// A file inside an archive.
pub struct Item {
    /// Clean `/` separated path inside the archive.
    pub path: String,
    /// The name as the archive stores it, to find the entry again.
    raw: String,
    /// Position in a zip's central directory.
    index: usize,
    pub size: u64,
    /// Unix milliseconds, 0 when the archive has no time.
    pub mtime: f64,
}

/// Split a path at the first archive file on it: `("/a/b.zip", "sub/1.png")`. The inner part is empty
/// for the archive itself. None when no part of the path is an existing archive file.
pub fn split(path: &str) -> Option<(String, String)> {
    let bytes = path.as_bytes();
    let mut start = 0;
    while start < bytes.len() {
        let end = path[start..].find('/').map_or(path.len(), |i| start + i);
        if end > start && kind_of(&path[start..end]).is_some() && fs::metadata(&path[..end]).is_ok_and(|m| m.is_file()) {
            let inner = path[end..].trim_matches('/');
            return Some((path[..end].to_string(), inner.to_string()));
        }
        start = end + 1;
    }
    None
}

/// Slashes, no leading `./` or `/`, nothing that leaves the archive. None for names to skip.
fn clean(name: &str) -> Option<String> {
    let name = name.replace('\\', "/");
    let mut parts = Vec::new();
    for part in name.split('/') {
        match part {
            "" | "." => {}
            ".." => return None,
            p => parts.push(p),
        }
    }
    if parts.is_empty() || parts[0] == "__MACOSX" {
        return None;
    }
    Some(parts.join("/"))
}

fn days_from_civil(y: i64, m: i64, d: i64) -> i64 {
    let y = if m <= 2 { y - 1 } else { y };
    let era = y.div_euclid(400);
    let yoe = y - era * 400;
    let doy = (153 * (if m > 2 { m - 3 } else { m + 9 }) + 2) / 5 + d - 1;
    let doe = yoe * 365 + yoe / 4 - yoe / 100 + doy;
    era * 146097 + doe - 719468
}

fn civil_ms(year: i64, month: i64, day: i64, hour: i64, minute: i64, second: i64) -> f64 {
    ((days_from_civil(year, month.max(1), day.max(1)) * 86400 + hour * 3600 + minute * 60 + second) * 1000) as f64
}

/// MS-DOS date and time (what rar stores) to unix milliseconds.
fn dos_ms(t: u32) -> f64 {
    if t == 0 {
        return 0.0;
    }
    civil_ms(
        1980 + ((t >> 25) & 0x7f) as i64,
        ((t >> 21) & 0xf) as i64,
        ((t >> 16) & 0x1f) as i64,
        ((t >> 11) & 0x1f) as i64,
        ((t >> 5) & 0x3f) as i64,
        ((t & 0x1f) * 2) as i64,
    )
}

type ZipFile = zip::ZipArchive<File>;

/// What is remembered about an archive until the file changes.
struct Cached {
    stamp: (u64, i64),
    items: Arc<Vec<Item>>,
    zip: Option<Arc<Mutex<ZipFile>>>,
}

const CACHE_LIMIT: usize = 8;

fn cache() -> &'static Mutex<Vec<(String, Cached)>> {
    static CACHE: OnceLock<Mutex<Vec<(String, Cached)>>> = OnceLock::new();
    CACHE.get_or_init(|| Mutex::new(Vec::new()))
}

fn stamp_of(path: &str) -> Result<(u64, i64), String> {
    let meta = fs::metadata(path).map_err(|e| e.to_string())?;
    let mtime = meta
        .modified()
        .ok()
        .and_then(|t| t.duration_since(std::time::UNIX_EPOCH).ok())
        .map_or(0, |d| d.as_nanos() as i64);
    Ok((meta.len(), mtime))
}

fn read_items(path: &str, kind: Kind) -> Result<(Vec<Item>, Option<ZipFile>), String> {
    let mut items = Vec::new();
    let mut zip = None;
    match kind {
        Kind::Zip => {
            let mut archive = zip::ZipArchive::new(File::open(path).map_err(|e| e.to_string())?).map_err(|e| e.to_string())?;
            for index in 0..archive.len() {
                let Ok(file) = archive.by_index_raw(index) else { continue };
                if file.is_dir() {
                    continue;
                }
                let raw = file.name().map(|n| n.into_owned()).unwrap_or_default();
                let Some(clean) = clean(&raw) else { continue };
                let mtime = file
                    .last_modified()
                    .map_or(0.0, |t| civil_ms(t.year() as i64, t.month() as i64, t.day() as i64, t.hour() as i64, t.minute() as i64, t.second() as i64));
                items.push(Item { path: clean, raw, index, size: file.size(), mtime });
            }
            zip = Some(archive);
        }
        Kind::Rar => {
            let archive = unrar::Archive::new(&path).open_for_listing().map_err(|e| e.to_string())?;
            for (index, header) in archive.enumerate() {
                let header = header.map_err(|e| e.to_string())?;
                if header.is_directory() {
                    continue;
                }
                let raw = header.filename.to_string_lossy().into_owned();
                let Some(clean) = clean(&raw) else { continue };
                items.push(Item { path: clean, raw, index, size: header.unpacked_size, mtime: dos_ms(header.file_time) });
            }
        }
        Kind::SevenZ => {
            let archive = sevenz_rust2::Archive::open(path).map_err(|e| e.to_string())?;
            for (index, file) in archive.files.iter().enumerate() {
                if file.is_directory() || !file.has_stream() {
                    continue;
                }
                let raw = file.name().to_string();
                let Some(clean) = clean(&raw) else { continue };
                let ntfs: u64 = file.last_modified_date().into();
                let mtime = if ntfs == 0 { 0.0 } else { (ntfs / 10_000) as f64 - 11_644_473_600_000.0 };
                items.push(Item { path: clean, raw, index, size: file.size(), mtime });
            }
        }
    }
    items.sort_by(|a, b| a.path.cmp(&b.path));
    Ok((items, zip))
}

fn with_cached<T>(path: &str, f: impl FnOnce(&Cached) -> Result<T, String>) -> Result<T, String> {
    let kind = kind_of(path).ok_or_else(|| format!("not an archive: {path}"))?;
    let stamp = stamp_of(path)?;
    {
        let cache = cache().lock().unwrap();
        if let Some((_, hit)) = cache.iter().find(|(p, c)| p == path && c.stamp == stamp) {
            return f(hit);
        }
    }

    // read outside the lock: opening a big archive takes a while
    let (items, zip) = read_items(path, kind)?;
    let fresh = Cached { stamp, items: Arc::new(items), zip: zip.map(|z| Arc::new(Mutex::new(z))) };
    let result = f(&fresh);
    let mut cache = cache().lock().unwrap();
    cache.retain(|(p, _)| p != path);
    cache.push((path.to_string(), fresh));
    if cache.len() > CACHE_LIMIT {
        cache.remove(0);
    }
    result
}

/// Every file in the archive, sorted by path.
pub fn items(path: &str) -> Result<Arc<Vec<Item>>, String> {
    with_cached(path, |c| Ok(c.items.clone()))
}

/// The bytes of the file `inner` of the archive at `path`.
pub fn read(path: &str, inner: &str) -> Result<Vec<u8>, String> {
    let kind = kind_of(path).ok_or_else(|| format!("not an archive: {path}"))?;
    let (item_index, raw, zip) = with_cached(path, |c| {
        let pos = c.items.binary_search_by(|i| i.path.as_str().cmp(inner)).map_err(|_| format!("{inner}: not in {path}"))?;
        let item = &c.items[pos];
        Ok((item.index, item.raw.clone(), c.zip.clone()))
    })?;

    match kind {
        Kind::Zip => {
            let zip = zip.ok_or("zip archive not open")?;
            let mut archive = zip.lock().unwrap();
            let mut file = archive.by_index(item_index).map_err(|e| e.to_string())?;
            let mut out = Vec::with_capacity(file.size() as usize);
            std::io::Read::read_to_end(&mut file, &mut out).map_err(|e| e.to_string())?;
            Ok(out)
        }
        Kind::Rar => {
            let mut archive = unrar::Archive::new(&path).open_for_processing().map_err(|e| e.to_string())?;
            while let Some(header) = archive.read_header().map_err(|e| e.to_string())? {
                if header.entry().filename.to_string_lossy() == raw.as_str() {
                    return header.read().map(|(data, _)| data).map_err(|e| e.to_string());
                }
                archive = header.skip().map_err(|e| e.to_string())?;
            }
            Err(format!("{inner}: not in {path}"))
        }
        Kind::SevenZ => {
            let mut reader = sevenz_rust2::ArchiveReader::open(path, sevenz_rust2::Password::empty()).map_err(|e| e.to_string())?;
            reader.read_file(&raw).map_err(|e| e.to_string())
        }
    }
}

/// One thing in a directory (real or inside an archive).
#[derive(Clone, Debug)]
pub struct Child {
    pub name: String,
    pub is_dir: bool,
    pub size: u64,
    pub mtime: f64,
}

/// What sits directly in the directory `dir` of an archive: its files and the directories that
/// the paths of deeper files imply. None when no such directory exists. `archive_mtime` stands in
/// for the time of a directory (archives do not keep one).
pub fn children(items: &[Item], dir: &str, archive_mtime: f64) -> Option<Vec<Child>> {
    let prefix = if dir.is_empty() { String::new() } else { format!("{dir}/") };
    let start = items.partition_point(|i| i.path.as_str() < prefix.as_str());
    let mut out = Vec::new();
    let mut seen_dirs = HashSet::new();
    for item in items[start..].iter().take_while(|i| i.path.starts_with(&prefix)) {
        let rest = &item.path[prefix.len()..];
        match rest.split_once('/') {
            Some((first, _)) => {
                if seen_dirs.insert(first.to_string()) {
                    out.push(Child { name: first.to_string(), is_dir: true, size: 0, mtime: archive_mtime });
                }
            }
            None => out.push(Child { name: rest.to_string(), is_dir: false, size: item.size, mtime: if item.mtime == 0.0 { archive_mtime } else { item.mtime } }),
        }
    }
    if out.is_empty() && !dir.is_empty() {
        return None;
    }
    Some(out)
}
