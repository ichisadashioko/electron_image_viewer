//! Archives for the tests, made by code so no binary files live in the repository.
//! Every archive holds `album/1.png` (2x2), `album/2.png` (3x2), `cover.png` (4x2) and `notes.txt`.
#![allow(dead_code)]

use std::fs;
use std::io::Write;
use std::path::Path;

pub fn png(width: u32, height: u32, rgb: [u8; 3]) -> Vec<u8> {
    let img = image::RgbImage::from_pixel(width, height, image::Rgb(rgb));
    let mut out = std::io::Cursor::new(Vec::new());
    img.write_to(&mut out, image::ImageFormat::Png).unwrap();
    out.into_inner()
}

pub fn files() -> Vec<(&'static str, Vec<u8>)> {
    vec![
        ("album/1.png", png(2, 2, [255, 0, 0])),
        ("album/2.png", png(3, 2, [0, 255, 0])),
        ("cover.png", png(4, 2, [0, 0, 255])),
        ("notes.txt", b"hello".to_vec()),
    ]
}

pub fn write_zip(path: &Path) {
    write_zip_with(path, None);
}

/// A zip whose entries are AES-256 encrypted.
pub fn write_zip_encrypted(path: &Path, password: &str) {
    write_zip_with(path, Some(password));
}

fn write_zip_with(path: &Path, password: Option<&str>) {
    let mut writer = zip::ZipWriter::new(fs::File::create(path).unwrap());
    for (name, data) in files() {
        let mut options = zip::write::SimpleFileOptions::default();
        if let Some(pw) = password {
            options = options.with_aes_encryption(zip::AesMode::Aes256, pw);
        }
        writer.start_file(name, options).unwrap();
        writer.write_all(&data).unwrap();
    }
    writer.finish().unwrap();
}

pub fn write_7z(path: &Path) {
    write_7z_with(path, None);
}

pub fn write_7z_encrypted(path: &Path, password: &str) {
    write_7z_with(path, Some(password));
}

fn write_7z_with(path: &Path, password: Option<&str>) {
    let src = path.with_extension("src");
    let _ = fs::remove_dir_all(&src);
    for (name, data) in files() {
        let file = src.join(name);
        fs::create_dir_all(file.parent().unwrap()).unwrap();
        fs::write(file, data).unwrap();
    }
    match password {
        Some(pw) => sevenz_rust2::compress_to_path_encrypted(&src, path, pw.into()).unwrap(),
        None => sevenz_rust2::compress_to_path(&src, path).unwrap(),
    }
    let _ = fs::remove_dir_all(&src);
}

fn vint(mut n: u64) -> Vec<u8> {
    let mut out = Vec::new();
    loop {
        let byte = (n & 0x7f) as u8;
        n >>= 7;
        if n == 0 {
            out.push(byte);
            return out;
        }
        out.push(byte | 0x80);
    }
}

fn crc32(data: &[u8]) -> u32 {
    let mut crc = 0xffff_ffffu32;
    for &byte in data {
        crc ^= byte as u32;
        for _ in 0..8 {
            crc = if crc & 1 != 0 { (crc >> 1) ^ 0xedb8_8320 } else { crc >> 1 };
        }
    }
    !crc
}

/// A RAR5 block: crc32 of what follows it, the size of the header, the header.
fn rar_block(body: &[u8]) -> Vec<u8> {
    let size = vint(body.len() as u64);
    let mut checked = size.clone();
    checked.extend_from_slice(body);
    let mut out = crc32(&checked).to_le_bytes().to_vec();
    out.extend_from_slice(&checked);
    out
}

/// Rar can only be written by the proprietary tool, so this writes the format by hand: stored
/// (uncompressed) files, which is all the reader needs to be exercised.
pub fn write_rar(path: &Path) {
    write_rar_with(path, None);
}

/// Like `write_rar`, with the file data encrypted the RAR5 way (AES-256-CBC, key from PBKDF2).
pub fn write_rar_encrypted(path: &Path, password: &str) {
    write_rar_with(path, Some(password));
}

fn pbkdf2_sha256(password: &[u8], salt: &[u8], iterations: u32) -> [u8; 32] {
    use hmac::{Hmac, KeyInit, Mac};
    type HmacSha256 = Hmac<sha2::Sha256>;
    let prf = |data: &[u8]| -> [u8; 32] {
        let mut mac = <HmacSha256 as KeyInit>::new_from_slice(password).unwrap();
        mac.update(data);
        mac.finalize().into_bytes().into()
    };
    let mut first = salt.to_vec();
    first.extend_from_slice(&1u32.to_be_bytes());
    let mut u = prf(&first);
    let mut out = u;
    for _ in 1..iterations {
        u = prf(&u);
        for (o, x) in out.iter_mut().zip(u) {
            *o ^= x;
        }
    }
    out
}

fn write_rar_with(path: &Path, password: Option<&str>) {
    use aes::cipher::{block_padding::NoPadding, BlockModeEncrypt, KeyIvInit};

    let mut out = b"Rar!\x1a\x07\x01\x00".to_vec();
    out.extend(rar_block(&[vint(1), vint(0), vint(0)].concat())); // main header
    for (index, (name, data)) in files().into_iter().enumerate() {
        let (packed, extra) = match password {
            None => (data.clone(), Vec::new()),
            Some(pw) => {
                const LG2_COUNT: u8 = 4; // 16 iterations: plenty for a test
                let salt = [index as u8 + 1; 16];
                let iv = [0x30 + index as u8; 16];
                let key = pbkdf2_sha256(pw.as_bytes(), &salt, 1 << LG2_COUNT);
                let mut padded = data.clone();
                padded.resize(data.len().div_ceil(16) * 16, 0);
                let len = padded.len();
                let mut packed = padded;
                cbc::Encryptor::<aes::Aes256>::new(&key.into(), &iv.into()).encrypt_padded::<NoPadding>(&mut packed, len).unwrap();

                // the encryption record of the extra area: version 0, no check value, kdf count, salt, iv
                let mut record = [vint(1), vint(0), vint(0)].concat(); // type 1 (encryption), version, flags
                record.push(LG2_COUNT);
                record.extend(salt);
                record.extend(iv);
                let mut extra = vint(record.len() as u64);
                extra.extend(record);
                (packed, extra)
            }
        };

        // file header: type, header flags (data area, and extra area when encrypted), sizes, ...
        let header_flags = 0x2 | if extra.is_empty() { 0 } else { 0x1 };
        let mut header = [vint(2), vint(header_flags)].concat();
        if !extra.is_empty() {
            header.extend(vint(extra.len() as u64));
        }
        header.extend(vint(packed.len() as u64));
        header.extend(vint(0x4)); // file flags: crc present
        header.extend(vint(data.len() as u64)); // unpacked size
        header.extend(vint(0x20)); // attributes
        header.extend(crc32(&data).to_le_bytes());
        header.extend(vint(0)); // compression: stored
        header.extend(vint(1)); // host os
        header.extend(vint(name.len() as u64));
        header.extend(name.as_bytes());
        header.extend(extra);
        out.extend(rar_block(&header));
        out.extend(&packed);
    }
    out.extend(rar_block(&[vint(5), vint(0), vint(0)].concat())); // end of archive
    fs::write(path, out).unwrap();
}

/// A fresh directory for one test.
pub fn temp_dir(name: &str) -> std::path::PathBuf {
    let dir = std::env::temp_dir().join(format!("viewer_{name}_{}", std::process::id()));
    let _ = fs::remove_dir_all(&dir);
    fs::create_dir_all(&dir).unwrap();
    dir
}
