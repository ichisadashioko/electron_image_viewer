//! Decodes a real PNG through the loader and composes it, checking actual colours.
use std::path::PathBuf;
use std::time::{Duration, Instant};
use viewer::loader::{Loader, Status};
use viewer::render::Renderer;

fn write_png(path: &std::path::Path, w: u32, h: u32, rgb: [u8; 3]) {
    let img = image::RgbImage::from_pixel(w, h, image::Rgb(rgb));
    img.save(path).unwrap();
}

fn wait_ready(loader: &Loader, path: &PathBuf) {
    let start = Instant::now();
    loop {
        match loader.get(path) {
            Status::Ready(_) => return,
            Status::Failed(e) => panic!("decode failed: {e}"),
            Status::Loading => {}
        }
        assert!(start.elapsed() < Duration::from_secs(10), "timed out");
        std::thread::sleep(Duration::from_millis(5));
    }
}

#[test]
fn composes_real_decoded_images() {
    let dir = std::env::temp_dir().join(format!("viewer-render-{}", std::process::id()));
    std::fs::create_dir_all(&dir).unwrap();
    let (a, b) = (dir.join("a.png"), dir.join("b.png"));
    write_png(&a, 400, 600, [200, 40, 40]);
    write_png(&b, 600, 400, [40, 160, 60]);

    let loader = Loader::new(2, 64 << 20, || {});
    let mut renderer = Renderer::default();
    let (w, h) = (800usize, 600usize);
    let mut frame = vec![0u32; w * h];

    // not loaded yet: black, reported as loading
    loader.request(&[a.clone(), b.clone()]);
    wait_ready(&loader, &a);
    wait_ready(&loader, &b);

    // single page: centred, red
    let report = renderer.compose(&loader, &[a.clone()], false, &mut frame, w, h);
    assert!(!report.loading && report.failures.is_empty());
    assert_eq!(frame[300 * w + 400], 0xC82828, "centre pixel is the image colour");
    assert_eq!(frame[300 * w + 10], 0, "pillarbox stays black");
    // every row of the image area is solid (no striping)
    assert!((300..500).all(|x| frame[300 * w + x] == 0xC82828));

    // spread: first page hugs the middle on the left, second on the right
    let report = renderer.compose(&loader, &[a.clone(), b.clone()], false, &mut frame, w, h);
    assert!(report.failures.is_empty());
    assert_eq!(frame[300 * w + 399], 0xC82828, "left page ends at the spine");
    assert_eq!(frame[300 * w + 400], 0x28A03C, "right page starts at the spine");

    // invert
    renderer.compose(&loader, &[a.clone()], true, &mut frame, w, h);
    assert_eq!(frame[300 * w + 400], !0xC82828u32 & 0xFFFFFF);

    // a broken file is reported, not fatal
    let bad = dir.join("bad.png");
    std::fs::write(&bad, b"not an image").unwrap();
    loader.request(&[bad.clone()]);
    let start = Instant::now();
    while matches!(loader.get(&bad), Status::Loading) {
        assert!(start.elapsed() < Duration::from_secs(10));
        std::thread::sleep(Duration::from_millis(5));
    }
    let report = renderer.compose(&loader, &[bad.clone()], false, &mut frame, w, h);
    assert_eq!(report.failures.len(), 1);

    std::fs::remove_dir_all(&dir).unwrap();
}

#[test]
fn cache_respects_its_budget_but_keeps_pinned_images() {
    let dir = std::env::temp_dir().join(format!("viewer-budget-{}", std::process::id()));
    std::fs::create_dir_all(&dir).unwrap();
    let paths: Vec<PathBuf> = (0..4).map(|i| dir.join(format!("{i}.png"))).collect();
    for p in &paths {
        write_png(p, 100, 100, [1, 2, 3]); // 40_000 bytes decoded
    }

    let loader = Loader::new(1, 90_000, || {}); // room for two
    loader.request(&paths[..1]);
    wait_ready(&loader, &paths[0]);
    loader.prefetch(&paths[1..]);
    let start = Instant::now();
    while loader.cached_bytes() < 80_000 || !matches!(loader.get(&paths[3]), Status::Ready(_) | Status::Loading) {
        assert!(start.elapsed() < Duration::from_secs(10));
        std::thread::sleep(Duration::from_millis(5));
    }
    std::thread::sleep(Duration::from_millis(300));
    assert!(loader.cached_bytes() <= 90_000, "evicted down to the budget: {}", loader.cached_bytes());
    assert!(matches!(loader.get(&paths[0]), Status::Ready(_)), "the pinned image on screen stays cached");
    std::fs::remove_dir_all(&dir).unwrap();
}

#[test]
fn workers_scale_prefetched_images_for_the_current_window() {
    let dir = std::env::temp_dir().join(format!("viewer-prescale-{}", std::process::id()));
    std::fs::create_dir_all(&dir).unwrap();
    let (a, b) = (dir.join("a.png"), dir.join("b.png"));
    write_png(&a, 400, 600, [200, 40, 40]);
    write_png(&b, 300, 300, [10, 20, 30]);

    let loader = Loader::new(2, 64 << 20, || {});
    let mut renderer = Renderer::default();
    let (w, h) = (800usize, 600usize);
    let mut frame = vec![0u32; w * h];

    // showing a teaches the loader the slot size
    loader.request(&[a.clone()]);
    wait_ready(&loader, &a);
    renderer.compose(&loader, &[a.clone()], false, &mut frame, w, h);

    // b is only prefetched, and still gets scaled by a worker before anybody asks for it
    loader.prefetch(&[b.clone()]);
    wait_ready(&loader, &b);
    let start = Instant::now();
    let scaled = loop {
        if let Some(s) = loader.scaled(&b, w, h) {
            break s;
        }
        assert!(start.elapsed() < Duration::from_secs(10), "no pre-scaled copy appeared");
        std::thread::sleep(Duration::from_millis(5));
    };
    assert_eq!((scaled.width, scaled.height), (600, 600));

    // a window resize queues the cached images for scaling to the new size
    loader.set_targets(vec![(400, 300)]);
    let start = Instant::now();
    while loader.scaled(&a, 400, 300).is_none() {
        assert!(start.elapsed() < Duration::from_secs(10), "resize did not rescale");
        std::thread::sleep(Duration::from_millis(5));
    }
}
