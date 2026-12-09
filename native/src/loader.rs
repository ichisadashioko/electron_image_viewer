//! Image decoding on worker threads with a byte-bounded LRU cache.
//!
//! The UI thread never touches the disk: `request` queues the images being shown (urgent),
//! `prefetch` queues read-ahead (background, replaced on every call so stale work is dropped),
//! and `get` only looks at what has finished. Workers also scale what they decode to the sizes the
//! window shows (`set_targets`), so showing a prefetched image costs a copy and not a resize.

use std::collections::{HashMap, HashSet, VecDeque};
use std::path::{Path, PathBuf};
use std::sync::{Arc, Condvar, Mutex};
use std::thread;

use crate::render::{fit, Scaled};

/// A decoded image, straight RGBA8.
pub struct Decoded {
    pub width: u32,
    pub height: u32,
    pub rgba: Vec<u8>,
}

#[derive(Clone)]
pub enum Status {
    /// Not requested, or still queued/decoding.
    Loading,
    Ready(Arc<Decoded>),
    Failed(String),
}

enum Slot {
    Queued,
    Decoding,
    Ready(Arc<Decoded>),
    Failed(String),
}

/// Scaled copies kept (each is about one screenful of pixels).
const SCALED_KEEP: usize = 16;

#[derive(Default)]
struct Inner {
    /// Scaled copies, least recently used first.
    scaled: VecDeque<((PathBuf, usize, usize), Arc<Scaled>)>,
    /// The slot sizes the window currently shows images in.
    targets: Vec<(usize, usize)>,
    /// Decoded images that still need scaling to new targets.
    rescale: VecDeque<PathBuf>,
    slots: HashMap<PathBuf, Slot>,
    /// Ready entries, least recently used first.
    lru: VecDeque<PathBuf>,
    bytes: usize,
    urgent: VecDeque<PathBuf>,
    background: VecDeque<PathBuf>,
    /// Never evicted: what is on screen.
    pinned: HashSet<PathBuf>,
}

struct Shared {
    inner: Mutex<Inner>,
    wakeup: Condvar,
    budget: usize,
    /// Called (from a worker) whenever an image finished, so the UI can redraw.
    on_ready: Box<dyn Fn() + Send + Sync>,
}

#[derive(Clone)]
pub struct Loader {
    shared: Arc<Shared>,
}

impl Loader {
    pub fn new(workers: usize, budget_bytes: usize, on_ready: impl Fn() + Send + Sync + 'static) -> Loader {
        let shared = Arc::new(Shared {
            inner: Mutex::new(Inner::default()),
            wakeup: Condvar::new(),
            budget: budget_bytes,
            on_ready: Box::new(on_ready),
        });

        for n in 0..workers.max(1) {
            let shared = shared.clone();
            thread::Builder::new()
                .name(format!("decode-{n}"))
                .spawn(move || worker(shared))
                .expect("failed to spawn decode thread");
        }

        Loader { shared }
    }

    /// Queue the images being shown, ahead of everything else, and pin them in the cache.
    pub fn request(&self, paths: &[PathBuf]) {
        let mut inner = self.shared.inner.lock().unwrap();
        inner.pinned = paths.iter().cloned().collect();

        for path in paths.iter().rev() {
            match inner.slots.get(path) {
                Some(Slot::Ready(_)) | Some(Slot::Decoding) => continue,
                Some(Slot::Failed(_)) => {} // retry: the file may have been fixed
                Some(Slot::Queued) => inner.background.retain(|p| p != path),
                None => {}
            }
            inner.slots.insert(path.clone(), Slot::Queued);
            inner.urgent.retain(|p| p != path);
            inner.urgent.push_front(path.clone());
        }
        drop(inner);
        self.shared.wakeup.notify_all();
    }

    /// Replace the read-ahead queue. Work that has not started is dropped.
    pub fn prefetch(&self, paths: &[PathBuf]) {
        let mut inner = self.shared.inner.lock().unwrap();

        let stale: Vec<PathBuf> = inner.background.drain(..).collect();
        for path in stale {
            if matches!(inner.slots.get(&path), Some(Slot::Queued)) {
                inner.slots.remove(&path);
            }
        }

        for path in paths {
            if !inner.slots.contains_key(path) {
                inner.slots.insert(path.clone(), Slot::Queued);
                inner.background.push_back(path.clone());
            }
        }
        drop(inner);
        self.shared.wakeup.notify_all();
    }

    /// Tell the workers which slot sizes are shown. A change queues the cached images for scaling.
    pub fn set_targets(&self, targets: Vec<(usize, usize)>) {
        let mut inner = self.shared.inner.lock().unwrap();
        if inner.targets == targets {
            return;
        }
        inner.targets = targets;
        let recent: Vec<PathBuf> = inner.lru.iter().rev().take(SCALED_KEEP / 2).cloned().collect();
        inner.rescale = recent.into_iter().collect();
        drop(inner);
        self.shared.wakeup.notify_all();
    }

    /// A scaled copy that is already made, if any.
    pub fn scaled(&self, path: &Path, w: usize, h: usize) -> Option<Arc<Scaled>> {
        let mut inner = self.shared.inner.lock().unwrap();
        let pos = inner.scaled.iter().position(|(k, _)| k.0 == path && k.1 == w && k.2 == h)?;
        let entry = inner.scaled.remove(pos).unwrap();
        let found = entry.1.clone();
        inner.scaled.push_back(entry);
        Some(found)
    }

    /// Keep a scaled copy made on the calling thread.
    pub fn store_scaled(&self, path: &Path, w: usize, h: usize, scaled: Arc<Scaled>) {
        store_scaled(&mut self.shared.inner.lock().unwrap(), path, w, h, scaled);
    }

    pub fn get(&self, path: &Path) -> Status {
        let mut inner = self.shared.inner.lock().unwrap();
        match inner.slots.get(path) {
            Some(Slot::Ready(image)) => {
                let image = image.clone();
                if let Some(pos) = inner.lru.iter().position(|p| p == path) {
                    let entry = inner.lru.remove(pos).unwrap();
                    inner.lru.push_back(entry);
                }
                Status::Ready(image)
            }
            Some(Slot::Failed(error)) => Status::Failed(error.clone()),
            _ => Status::Loading,
        }
    }

    /// Bytes currently held by decoded images.
    pub fn cached_bytes(&self) -> usize {
        self.shared.inner.lock().unwrap().bytes
    }
}

fn store_scaled(inner: &mut Inner, path: &Path, w: usize, h: usize, scaled: Arc<Scaled>) {
    inner.scaled.retain(|(k, _)| !(k.0 == path && k.1 == w && k.2 == h));
    inner.scaled.push_back(((path.to_path_buf(), w, h), scaled));
    while inner.scaled.len() > SCALED_KEEP {
        inner.scaled.pop_front();
    }
}

/// Make the scaled copies of a decoded image that the window needs and nobody has made yet.
fn scale_for_targets(shared: &Shared, path: &Path, image: &Decoded) {
    let missing: Vec<(usize, usize)> = {
        let inner = shared.inner.lock().unwrap();
        inner
            .targets
            .iter()
            .filter(|(w, h)| !inner.scaled.iter().any(|(k, _)| k.0 == path && k.1 == *w && k.2 == *h))
            .cloned()
            .collect()
    };
    for (w, h) in missing {
        let scaled = Arc::new(fit(image, w, h));
        store_scaled(&mut shared.inner.lock().unwrap(), path, w, h, scaled);
    }
}

enum Job {
    Decode(PathBuf),
    Scale(PathBuf, Arc<Decoded>),
}

fn worker(shared: Arc<Shared>) {
    loop {
        let job = {
            let mut inner = shared.inner.lock().unwrap();
            loop {
                if let Some(path) = inner.urgent.pop_front().or_else(|| inner.background.pop_front()) {
                    inner.slots.insert(path.clone(), Slot::Decoding);
                    break Job::Decode(path);
                }
                let mut found = None;
                while let Some(path) = inner.rescale.pop_front() {
                    if let Some(Slot::Ready(image)) = inner.slots.get(&path) {
                        found = Some(Job::Scale(path.clone(), image.clone()));
                        break;
                    }
                }
                if let Some(job) = found {
                    break job;
                }
                inner = shared.wakeup.wait(inner).unwrap();
            }
        };

        let path = match job {
            Job::Scale(path, image) => {
                scale_for_targets(&shared, &path, &image);
                (shared.on_ready)();
                continue;
            }
            Job::Decode(path) => path,
        };
        let result = decode(&path);

        let mut inner = shared.inner.lock().unwrap();
        match result {
            Ok(image) => {
                let image = Arc::new(image);
                inner.bytes += image.rgba.len();
                inner.slots.insert(path.clone(), Slot::Ready(image.clone()));
                inner.lru.push_back(path.clone());
                evict(&mut inner, shared.budget);
                drop(inner);
                scale_for_targets(&shared, &path, &image);
                inner = shared.inner.lock().unwrap();
            }
            Err(error) => {
                inner.slots.insert(path, Slot::Failed(error));
            }
        }
        drop(inner);
        (shared.on_ready)();
    }
}

/// Drop least recently used images until the cache fits its budget (pinned ones stay).
fn evict(inner: &mut Inner, budget: usize) {
    let mut idx = 0;
    while inner.bytes > budget && idx < inner.lru.len() {
        let path = inner.lru[idx].clone();
        if inner.pinned.contains(&path) {
            idx += 1;
            continue;
        }

        inner.lru.remove(idx);
        if let Some(Slot::Ready(image)) = inner.slots.remove(&path) {
            inner.bytes -= image.rgba.len();
        }
    }
}

fn decode(path: &Path) -> Result<Decoded, String> {
    // from the disk or from inside an archive (nothing is extracted)
    let bytes = crate::vfs::read(&path.to_string_lossy())?;
    let reader = image::ImageReader::new(std::io::Cursor::new(bytes))
        .with_guessed_format()
        .map_err(|e| e.to_string())?;
    let rgba = reader.decode().map_err(|e| e.to_string())?.into_rgba8();
    Ok(Decoded { width: rgba.width(), height: rgba.height(), rgba: rgba.into_raw() })
}
