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
    /// The data needs a password.
    encrypted: bool,
}

/// Why an archive could not be read.
#[derive(Clone, Debug, PartialEq, Eq)]
pub enum Error {
    /// A password is needed and none of the known passwords opens it.
    NeedsPassword,
    Other(String),
}

impl std::fmt::Display for Error {
    fn fmt(&self, f: &mut std::fmt::Formatter<'_>) -> std::fmt::Result {
        match self {
            Error::NeedsPassword => write!(f, "password required"),
            Error::Other(e) => write!(f, "{e}"),
        }
    }
}

impl From<String> for Error {
    fn from(e: String) -> Error {
        Error::Other(e)
    }
}

/// A password failure, from the crates that can tell.
enum Failure {
    Password,
    Other(String),
}

impl From<Failure> for Error {
    fn from(f: Failure) -> Error {
        match f {
            Failure::Password => Error::NeedsPassword,
            Failure::Other(e) => Error::Other(e),
        }
    }
}

fn other<E: std::fmt::Display>(e: E) -> Failure {
    Failure::Other(e.to_string())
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

// ---- passwords ----

/// Passwords the user typed: per archive, and the recent ones to try on other archives (a
/// collection often shares one password).
#[derive(Default)]
struct Passwords {
    by_archive: Vec<(String, String)>,
    recent: Vec<String>,
    /// The user's own list (`passwords.txt`), tried on every locked archive.
    listed: Vec<String>,
}

fn passwords() -> &'static Mutex<Passwords> {
    static PASSWORDS: OnceLock<Mutex<Passwords>> = OnceLock::new();
    PASSWORDS.get_or_init(|| Mutex::new(Passwords::default()))
}

/// The passwords to try for an archive, the most likely first.
fn candidates(path: &str) -> Vec<String> {
    let store = passwords().lock().unwrap();
    let mut out: Vec<String> = store.by_archive.iter().filter(|(p, _)| p == path).map(|(_, pw)| pw.clone()).collect();
    for pw in store.recent.iter().rev().chain(store.listed.iter()) {
        if !out.contains(pw) {
            out.push(pw.clone());
        }
    }
    out
}

/// Replace the user's list of passwords to try on every locked archive. Archives that were locked
/// are tried again with it.
pub fn set_listed_passwords(list: Vec<String>) {
    passwords().lock().unwrap().listed = list;
    cache().lock().unwrap().retain(|(_, c)| !c.locked);
}

fn remember(path: &str, password: &str) {
    let mut store = passwords().lock().unwrap();
    store.by_archive.retain(|(p, _)| p != path);
    store.by_archive.push((path.to_string(), password.to_string()));
    store.recent.retain(|p| p != password);
    store.recent.push(password.to_string());
    let excess = store.recent.len().saturating_sub(16);
    store.recent.drain(..excess);
}

fn forget(path: &str, password: &str) {
    let mut store = passwords().lock().unwrap();
    store.by_archive.retain(|(p, pw)| !(p == path && pw == password));
    store.recent.retain(|p| p != password);
}

// ---- reading the formats ----

/// What reading an archive's index gave.
struct Built {
    items: Vec<Item>,
    zip: Option<ZipFile>,
}

fn build(path: &str, kind: Kind, password: Option<&str>) -> Result<Built, Failure> {
    let mut items = Vec::new();
    let mut zip = None;
    match kind {
        Kind::Zip => {
            let mut archive = zip::ZipArchive::new(File::open(path).map_err(other)?).map_err(other)?;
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
                items.push(Item { path: clean, raw, index, size: file.size(), mtime, encrypted: file.encrypted() });
            }
            zip = Some(archive);
        }
        Kind::Rar => {
            let listing = match password {
                Some(pw) => unrar::Archive::with_password(&path, pw),
                None => unrar::Archive::new(&path),
            };
            let archive = listing.open_for_listing().map_err(rar_failure)?;
            for (index, header) in archive.enumerate() {
                let header = header.map_err(rar_failure)?;
                if header.is_directory() {
                    continue;
                }
                let raw = header.filename.to_string_lossy().into_owned();
                let Some(clean) = clean(&raw) else { continue };
                let encrypted = header.is_encrypted();
                items.push(Item { path: clean, raw, index, size: header.unpacked_size, mtime: dos_ms(header.file_time), encrypted });
            }
        }
        Kind::SevenZ => {
            let archive = sevenz_rust2::Archive::open_with_password(path, &seven_password(password)).map_err(seven_failure)?;
            // the password protects whole blocks (AES is one of their coders)
            const AES: [u8; 4] = [0x06, 0xF1, 0x07, 0x01];
            let encrypted = archive.blocks.iter().any(|b| b.coders.iter().any(|c| c.encoder_method_id() == AES));
            for (index, file) in archive.files.iter().enumerate() {
                if file.is_directory() || !file.has_stream() {
                    continue;
                }
                let raw = file.name().to_string();
                let Some(clean) = clean(&raw) else { continue };
                let ntfs: u64 = file.last_modified_date().into();
                let mtime = if ntfs == 0 { 0.0 } else { (ntfs / 10_000) as f64 - 11_644_473_600_000.0 };
                items.push(Item { path: clean, raw, index, size: file.size(), mtime, encrypted });
            }
        }
    }
    items.sort_by(|a, b| a.path.cmp(&b.path));
    Ok(Built { items, zip })
}

fn seven_password(password: Option<&str>) -> sevenz_rust2::Password {
    sevenz_rust2::Password::from(password.unwrap_or(""))
}

fn rar_failure(e: unrar::error::UnrarError) -> Failure {
    use unrar::error::Code;
    match e.code {
        Code::MissingPassword | Code::BadPassword => Failure::Password,
        _ => Failure::Other(e.to_string()),
    }
}

fn seven_failure(e: sevenz_rust2::Error) -> Failure {
    match e {
        sevenz_rust2::Error::PasswordRequired | sevenz_rust2::Error::MaybeBadPassword(_) => Failure::Password,
        e => Failure::Other(e.to_string()),
    }
}

/// The bytes of one entry. A wrong password is reported as such where the format can tell.
fn read_item(path: &str, kind: Kind, item: &Item, zip: Option<&Mutex<ZipFile>>, password: Option<&str>) -> Result<Vec<u8>, Failure> {
    match kind {
        Kind::Zip => {
            let mut archive = zip.ok_or_else(|| Failure::Other("zip archive not open".into()))?.lock().unwrap();
            let mut file = match (item.encrypted, password) {
                (false, _) => archive.by_index(item.index).map_err(other)?,
                (true, None) => return Err(Failure::Password),
                (true, Some(pw)) => match archive.by_index_decrypt(item.index, pw.as_bytes()) {
                    Ok(file) => file,
                    Err(zip::result::ZipError::InvalidPassword) => return Err(Failure::Password),
                    Err(e) => return Err(other(e)),
                },
            };
            let mut out = Vec::with_capacity(file.size() as usize);
            // a wrong password that got past the quick check shows as a failed checksum while reading
            std::io::Read::read_to_end(&mut file, &mut out).map_err(|e| if item.encrypted { Failure::Password } else { other(e) })?;
            Ok(out)
        }
        Kind::Rar => {
            let mut archive = match password {
                Some(pw) => unrar::Archive::with_password(&path, pw),
                None => unrar::Archive::new(&path),
            }
            .open_for_processing()
            .map_err(rar_failure)?;
            while let Some(header) = archive.read_header().map_err(rar_failure)? {
                if header.entry().filename.to_string_lossy() == item.raw.as_str() {
                    return header.read().map(|(data, _)| data).map_err(|e| {
                        use unrar::error::Code;
                        if item.encrypted && matches!(e.code, Code::MissingPassword | Code::BadPassword | Code::BadData) {
                            Failure::Password
                        } else {
                            other(e)
                        }
                    });
                }
                archive = header.skip().map_err(rar_failure)?;
            }
            Err(Failure::Other(format!("{}: not in {path}", item.path)))
        }
        Kind::SevenZ => {
            let mut reader = sevenz_rust2::ArchiveReader::open(path, seven_password(password)).map_err(seven_failure)?;
            reader.read_file(&item.raw).map_err(|e| if item.encrypted { Failure::Password } else { other(e) })
        }
    }
}

// ---- the cache ----

/// What is remembered about an archive until the file changes.
struct Cached {
    stamp: (u64, i64),
    items: Arc<Vec<Item>>,
    zip: Option<Arc<Mutex<ZipFile>>>,
    /// The password that opens it, when it has one.
    password: Option<String>,
    /// It needs a password and none of the known ones fits.
    locked: bool,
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

/// Open an archive: read its index and, when it is encrypted, find among the known passwords the
/// one that opens it (an archive nobody has a password for is `locked`).
fn open(path: &str, kind: Kind, stamp: (u64, i64)) -> Result<Cached, Error> {
    let known = candidates(path);
    let locked = |items: Vec<Item>| Cached { stamp, items: Arc::new(items), zip: None, password: None, locked: true };

    // the index itself can be encrypted (rar and 7z can hide the names)
    let mut index_password = None;
    let built = match build(path, kind, None) {
        Ok(built) => built,
        Err(Failure::Password) => {
            let mut found = None;
            for pw in &known {
                if let Ok(built) = build(path, kind, Some(pw)) {
                    index_password = Some(pw.clone());
                    found = Some(built);
                    break;
                }
            }
            match found {
                Some(built) => built,
                None => return Ok(locked(Vec::new())),
            }
        }
        Err(Failure::Other(e)) => return Err(Error::Other(e)),
    };

    let zip = built.zip.map(Mutex::new);
    let items = built.items;
    let mut password = index_password;
    if let Some(first) = items.iter().find(|i| i.encrypted) {
        // the data is encrypted: the password has to read the first encrypted entry
        let mut order: Vec<String> = password.iter().cloned().collect();
        for k in &known {
            if !order.contains(k) {
                order.push(k.clone());
            }
        }
        password = None;
        for pw in order {
            if read_item(path, kind, first, zip.as_ref(), Some(&pw)).is_ok() {
                password = Some(pw);
                break;
            }
        }
        if password.is_none() {
            return Ok(locked(items));
        }
    }
    if let Some(pw) = &password {
        remember(path, pw);
    }
    Ok(Cached { stamp, items: Arc::new(items), zip: zip.map(Arc::new), password, locked: false })
}

fn with_cached<T>(path: &str, f: impl FnOnce(&Cached) -> Result<T, Error>) -> Result<T, Error> {
    let kind = kind_of(path).ok_or_else(|| Error::Other(format!("not an archive: {path}")))?;
    let stamp = stamp_of(path)?;
    {
        let cache = cache().lock().unwrap();
        if let Some((_, hit)) = cache.iter().find(|(p, c)| p == path && c.stamp == stamp) {
            return if hit.locked { Err(Error::NeedsPassword) } else { f(hit) };
        }
    }

    // read outside the lock: opening a big archive takes a while
    let fresh = open(path, kind, stamp)?;
    let result = if fresh.locked { Err(Error::NeedsPassword) } else { f(&fresh) };
    let mut cache = cache().lock().unwrap();
    cache.retain(|(p, _)| p != path);
    cache.push((path.to_string(), fresh));
    if cache.len() > CACHE_LIMIT {
        cache.remove(0);
    }
    result
}

/// Every file in the archive, sorted by path. `Error::NeedsPassword` for an archive that is locked.
pub fn items(path: &str) -> Result<Arc<Vec<Item>>, Error> {
    with_cached(path, |c| Ok(c.items.clone()))
}

/// True when the archive needs a password nobody has given yet.
pub fn is_locked(path: &str) -> bool {
    matches!(items(path), Err(Error::NeedsPassword))
}

/// Try a password for an archive: true (and remembered, also for other archives) when it opens it.
pub fn unlock(path: &str, password: &str) -> bool {
    remember(path, password);
    cache().lock().unwrap().retain(|(p, _)| p != path);
    if is_locked(path) {
        forget(path, password);
        return false;
    }
    true
}

/// The bytes of the file `inner` of the archive at `path`.
pub fn read(path: &str, inner: &str) -> Result<Vec<u8>, Error> {
    let kind = kind_of(path).ok_or_else(|| Error::Other(format!("not an archive: {path}")))?;
    with_cached(path, |c| {
        let pos = c.items.binary_search_by(|i| i.path.as_str().cmp(inner)).map_err(|_| Error::Other(format!("{inner}: not in {path}")))?;
        read_item(path, kind, &c.items[pos], c.zip.as_deref(), c.password.as_deref()).map_err(Error::from)
    })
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
