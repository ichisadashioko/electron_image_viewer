//! Software compositing: scaled images, a 1-or-2 page layout, and the Lua draw list.

use crate::loader::{Decoded, Loader, Status};
use image::imageops::{self, FilterType};
use image::{ImageBuffer, Rgba};
use std::collections::VecDeque;
use std::path::{Path, PathBuf};
use std::sync::Arc;

/// An image scaled to fit a slot, packed as 0x00RRGGBB over black.
pub struct Scaled {
    pub width: usize,
    pub height: usize,
    pub pixels: Vec<u32>,
}

#[derive(PartialEq, Clone)]
struct ScaledKey {
    path: PathBuf,
    slot_w: usize,
    slot_h: usize,
}

const SCALED_CACHE_LEN: usize = 8;

#[derive(Default)]
pub struct Renderer {
    scaled: VecDeque<(ScaledKey, Arc<Scaled>)>,
}

/// What `compose` found out about the view, for the caller to report.
#[derive(Default, Debug, PartialEq)]
pub struct ViewReport {
    pub loading: bool,
    pub failures: Vec<(PathBuf, String)>,
}

impl Renderer {
    /// Draw `view` (left to right: one or two images) into `frame` (`width * height` pixels).
    pub fn compose(
        &mut self,
        loader: &Loader,
        view: &[PathBuf],
        invert: bool,
        frame: &mut [u32],
        width: usize,
        height: usize,
    ) -> ViewReport {
        frame.fill(0);
        let mut report = ViewReport::default();
        if width == 0 || height == 0 {
            return report;
        }

        let count = view.len().min(2);
        for (i, path) in view.iter().take(2).enumerate() {
            let (slot_x, slot_w) = match count {
                1 => (0, width),
                _ => (i * (width / 2), if i == 0 { width / 2 } else { width - width / 2 }),
            };

            match loader.get(path) {
                Status::Loading => report.loading = true,
                Status::Failed(error) => report.failures.push((path.clone(), error)),
                Status::Ready(image) => {
                    let scaled = self.scaled_for(path, &image, slot_w, height);
                    // in a spread the pages hug the middle so the spine stays tight
                    let x = match (count, i) {
                        (1, _) => slot_x + (slot_w - scaled.width) / 2,
                        (_, 0) => slot_x + slot_w - scaled.width,
                        _ => slot_x,
                    };
                    let y = (height - scaled.height) / 2;
                    blit(frame, width, &scaled, x, y, invert);
                }
            }
        }
        report
    }

    fn scaled_for(&mut self, path: &Path, image: &Decoded, slot_w: usize, slot_h: usize) -> Arc<Scaled> {
        let key = ScaledKey { path: path.to_path_buf(), slot_w, slot_h };
        if let Some(pos) = self.scaled.iter().position(|(k, _)| *k == key) {
            let entry = self.scaled.remove(pos).unwrap();
            let scaled = entry.1.clone();
            self.scaled.push_back(entry);
            return scaled;
        }

        let scaled = Arc::new(fit(image, slot_w, slot_h));
        self.scaled.push_back((key, scaled.clone()));
        while self.scaled.len() > SCALED_CACHE_LEN {
            self.scaled.pop_front();
        }
        scaled
    }
}

/// Scale to fit inside `slot_w` x `slot_h`, keeping the aspect ratio (small images are enlarged too).
pub fn fit(image: &Decoded, slot_w: usize, slot_h: usize) -> Scaled {
    let (iw, ih) = (image.width as f64, image.height as f64);
    let ratio = (slot_w as f64 / iw).min(slot_h as f64 / ih);
    let new_w = ((iw * ratio).round() as u32).clamp(1, slot_w.max(1) as u32);
    let new_h = ((ih * ratio).round() as u32).clamp(1, slot_h.max(1) as u32);

    let source: ImageBuffer<Rgba<u8>, &[u8]> =
        ImageBuffer::from_raw(image.width, image.height, &image.rgba[..]).expect("decoded size matches its buffer");

    let resized;
    let rgba: &[u8] = if (new_w, new_h) == (image.width, image.height) {
        &image.rgba
    } else {
        resized = imageops::resize(&source, new_w, new_h, FilterType::Triangle);
        resized.as_raw()
    };

    let pixels = rgba
        .chunks_exact(4)
        .map(|p| {
            let a = p[3] as u32;
            let over_black = |c: u8| (c as u32 * a + 127) / 255;
            (over_black(p[0]) << 16) | (over_black(p[1]) << 8) | over_black(p[2])
        })
        .collect();

    Scaled { width: new_w as usize, height: new_h as usize, pixels }
}

fn blit(frame: &mut [u32], frame_w: usize, image: &Scaled, x: usize, y: usize, invert: bool) {
    let frame_h = frame.len() / frame_w;
    for row in 0..image.height {
        let fy = y + row;
        if fy >= frame_h {
            break;
        }
        let copy = image.width.min(frame_w.saturating_sub(x));
        let src = &image.pixels[row * image.width..row * image.width + copy];
        let dst = &mut frame[fy * frame_w + x..fy * frame_w + x + copy];
        if invert {
            for (d, s) in dst.iter_mut().zip(src) {
                *d = !*s & 0x00FF_FFFF;
            }
        } else {
            dst.copy_from_slice(src);
        }
    }
}

// ---- overlay drawing (the Lua draw list) ----

#[derive(Clone, Copy, Default, Debug, PartialEq)]
pub struct Clip {
    pub x: i32,
    pub y: i32,
    pub w: i32,
    pub h: i32,
}

#[derive(Debug, PartialEq)]
pub enum DrawOp {
    Rect { x: i32, y: i32, w: i32, h: i32, rgba: u32 },
    Text { x: i32, y: i32, text: String, rgba: u32, scale: i32 },
    /// `None` removes the clip.
    Clip(Option<Clip>),
}

pub fn text_width(text: &str, scale: i32) -> i32 {
    text.chars().count() as i32 * 8 * scale
}

pub fn run_draw_ops(frame: &mut [u32], width: usize, height: usize, ops: &[DrawOp]) {
    let full = Clip { x: 0, y: 0, w: width as i32, h: height as i32 };
    let mut clip = full;

    for op in ops {
        match op {
            DrawOp::Clip(c) => {
                clip = c.map_or(full, |c| intersect(c, full));
            }
            DrawOp::Rect { x, y, w, h, rgba } => fill_rect(frame, width, clip, *x, *y, *w, *h, *rgba),
            DrawOp::Text { x, y, text, rgba, scale } => {
                let mut cursor = *x;
                for ch in text.chars() {
                    draw_glyph(frame, width, clip, cursor, *y, ch, *rgba, (*scale).max(1));
                    cursor += 8 * (*scale).max(1);
                }
            }
        }
    }
}

fn intersect(a: Clip, b: Clip) -> Clip {
    let x = a.x.max(b.x);
    let y = a.y.max(b.y);
    Clip { x, y, w: (a.x + a.w).min(b.x + b.w) - x, h: (a.y + a.h).min(b.y + b.h) - y }
}

/// Blend 0xRRGGBBAA over a 0x00RRGGBB pixel.
fn blend(dst: u32, rgba: u32) -> u32 {
    let a = rgba & 0xFF;
    if a == 0xFF {
        return rgba >> 8;
    }
    let mix = |shift: u32| {
        let s = (rgba >> (shift + 8)) & 0xFF;
        let d = (dst >> shift) & 0xFF;
        (s * a + d * (255 - a) + 127) / 255
    };
    (mix(16) << 16) | (mix(8) << 8) | mix(0)
}

#[allow(clippy::too_many_arguments)]
fn fill_rect(frame: &mut [u32], width: usize, clip: Clip, x: i32, y: i32, w: i32, h: i32, rgba: u32) {
    let rect = intersect(Clip { x, y, w, h }, clip);
    for py in rect.y..rect.y + rect.h.max(0) {
        for px in rect.x..rect.x + rect.w.max(0) {
            let idx = py as usize * width + px as usize;
            if let Some(pixel) = frame.get_mut(idx) {
                *pixel = blend(*pixel, rgba);
            }
        }
    }
}

#[allow(clippy::too_many_arguments)]
fn draw_glyph(frame: &mut [u32], width: usize, clip: Clip, x: i32, y: i32, ch: char, rgba: u32, scale: i32) {
    let code = if (ch as u32) < 128 { ch as usize } else { '?' as usize };
    let glyph = font8x8::legacy::BASIC_LEGACY[code];

    for (row, bits) in glyph.iter().enumerate() {
        for col in 0..8 {
            if bits & (1 << col) != 0 {
                fill_rect(frame, width, clip, x + col * scale, y + row as i32 * scale, scale, scale, rgba);
            }
        }
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    fn solid(w: u32, h: u32, rgba: [u8; 4]) -> Decoded {
        Decoded { width: w, height: h, rgba: rgba.repeat((w * h) as usize) }
    }

    #[test]
    fn fit_keeps_aspect_ratio_and_enlarges() {
        let s = fit(&solid(100, 50, [255, 0, 0, 255]), 400, 400);
        assert_eq!((s.width, s.height), (400, 200));
        assert!(s.pixels.iter().all(|&p| p == 0xFF0000));

        let tall = fit(&solid(50, 100, [0, 255, 0, 255]), 400, 200);
        assert_eq!((tall.width, tall.height), (100, 200));
    }

    #[test]
    fn fit_composites_transparency_over_black() {
        let s = fit(&solid(2, 2, [255, 255, 255, 0]), 2, 2);
        assert!(s.pixels.iter().all(|&p| p == 0));
    }

    #[test]
    fn blit_inverts_and_clips() {
        let img = Scaled { width: 2, height: 2, pixels: vec![0x000000, 0xFF0000, 0x00FF00, 0xFFFFFF] };
        let mut frame = vec![0u32; 9];
        blit(&mut frame, 3, &img, 2, 1, true); // x=2 leaves room for one column only
        assert_eq!(frame[3 + 2], 0xFFFFFF);
        assert_eq!(frame[6 + 2], 0xFF00FF);
        assert_eq!(frame[0], 0, "outside the image stays untouched");
    }

    #[test]
    fn draw_ops_blend_and_clip() {
        let mut frame = vec![0u32; 16 * 16];
        let ops = vec![
            DrawOp::Rect { x: 0, y: 0, w: 16, h: 16, rgba: 0xFFFFFF80 },
            DrawOp::Clip(Some(Clip { x: 0, y: 0, w: 4, h: 4 })),
            DrawOp::Rect { x: 0, y: 0, w: 16, h: 16, rgba: 0xFF0000FF },
            DrawOp::Clip(None),
        ];
        run_draw_ops(&mut frame, 16, 16, &ops);
        assert_eq!(frame[8 * 16 + 8], 0x808080, "half transparent white over black");
        assert_eq!(frame[0], 0xFF0000);
        assert_eq!(frame[5 * 16 + 5], 0x808080, "red was clipped");
    }

    #[test]
    fn text_draws_pixels_and_never_panics_off_screen() {
        let mut frame = vec![0u32; 32 * 8];
        run_draw_ops(&mut frame, 32, 8, &[DrawOp::Text { x: 0, y: 0, text: "A\u{3042}".into(), rgba: 0xFFFFFFFF, scale: 1 }]);
        assert!(frame.iter().any(|&p| p == 0xFFFFFF));
        run_draw_ops(&mut frame, 32, 8, &[DrawOp::Text { x: -50, y: 100, text: "xyz".into(), rgba: 0xFFFFFFFF, scale: 3 }]);
        assert_eq!(text_width("abc", 2), 48);
    }
}
