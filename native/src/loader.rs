//! Image decoding on worker threads with a byte-bounded LRU cache.
//!
//! The UI thread never touches the disk: `request` queues the images being shown (urgent),
//! `prefetch` queues read-ahead (background, replaced on every call so stale work is dropped),
//! and `get` only looks at what has finished.

use std::collections::{HashMap, HashSet, VecDeque};
use std::path::{Path, PathBuf};
use std::sync::{Arc, Condvar, Mutex};
use std::thread;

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

#[derive(Default)]
struct Inner {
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

fn worker(shared: Arc<Shared>) {
    loop {
        let path = {
            let mut inner = shared.inner.lock().unwrap();
            loop {
                let next = inner.urgent.pop_front().or_else(|| inner.background.pop_front());
                if let Some(path) = next {
                    inner.slots.insert(path.clone(), Slot::Decoding);
                    break path;
                }
                inner = shared.wakeup.wait(inner).unwrap();
            }
        };

        let result = decode(&path);

        let mut inner = shared.inner.lock().unwrap();
        match result {
            Ok(image) => {
                inner.bytes += image.rgba.len();
                inner.slots.insert(path.clone(), Slot::Ready(Arc::new(image)));
                inner.lru.push_back(path);
                evict(&mut inner, shared.budget);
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
    let reader = image::ImageReader::open(path)
        .and_then(|r| r.with_guessed_format())
        .map_err(|e| e.to_string())?;
    let rgba = reader.decode().map_err(|e| e.to_string())?.into_rgba8();
    Ok(Decoded { width: rgba.width(), height: rgba.height(), rgba: rgba.into_raw() })
}
