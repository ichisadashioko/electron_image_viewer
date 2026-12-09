//! zip, rar and 7z archives read in place, through the same calls the host uses for directories.
use std::fs;

mod common;

use viewer::archive;
use viewer::vfs;

/// An archive of the given kind (`zip`, `rar`, `7z`) made for this test.
fn fixture(dir: &std::path::Path, ext: &str) -> String {
    let path = dir.join(format!("sample.{ext}"));
    match ext {
        "zip" => common::write_zip(&path),
        "rar" => common::write_rar(&path),
        _ => common::write_7z(&path),
    }
    path.to_string_lossy().into_owned()
}

fn names(entries: Vec<vfs::Entry>) -> Vec<String> {
    let mut out: Vec<String> = entries.iter().map(|e| format!("{}{}", e.name, if e.is_dir { "/" } else { "" })).collect();
    out.sort();
    out
}

fn size_of(path: &str) -> (u32, u32) {
    let bytes = vfs::read(path).unwrap_or_else(|e| panic!("{path}: {e}"));
    let img = image::load_from_memory(&bytes).unwrap();
    (img.width(), img.height())
}

fn check_archive(archive_path: &str) {
    // the archive looks like a directory
    let st = vfs::stat(archive_path).unwrap();
    assert!(st.is_dir && !st.is_file, "{archive_path} is a directory to the rest of the program");

    let root = vfs::archive_children(archive_path, "").unwrap();
    assert_eq!(names(root), vec!["album/", "cover.png", "notes.txt"], "{archive_path}");
    let album = vfs::archive_children(archive_path, "album").unwrap();
    assert_eq!(names(album), vec!["1.png", "2.png"]);
    assert!(vfs::archive_children(archive_path, "nope").is_err());

    // stat inside
    assert!(vfs::stat(&format!("{archive_path}/album")).unwrap().is_dir);
    let file = vfs::stat(&format!("{archive_path}/album/2.png")).unwrap();
    assert!(file.is_file && file.size > 0);
    assert!(vfs::stat(&format!("{archive_path}/album/9.png")).is_none());

    // the bytes decode, nothing is extracted
    assert_eq!(size_of(&format!("{archive_path}/album/1.png")), (2, 2));
    assert_eq!(size_of(&format!("{archive_path}/album/2.png")), (3, 2));
    assert_eq!(size_of(&format!("{archive_path}/cover.png")), (4, 2));
    assert!(vfs::read(&format!("{archive_path}/album/9.png")).is_err());
}

#[test]
fn zip_rar_and_7z_are_read_in_place() {
    let dir = common::temp_dir("archives");
    for ext in ["zip", "rar", "7z"] {
        check_archive(&fixture(&dir, ext));
    }
    let _ = fs::remove_dir_all(&dir);
}

#[test]
fn archive_names_and_paths() {
    assert_eq!(archive::kind_of("a.CBZ"), Some(archive::Kind::Zip));
    assert_eq!(archive::kind_of("a.cbr"), Some(archive::Kind::Rar));
    assert_eq!(archive::kind_of("a.7z"), Some(archive::Kind::SevenZ));
    assert_eq!(archive::kind_of("a.png"), None);
    assert_eq!(archive::kind_of("zip"), None);

    let dir = common::temp_dir("archive_names");
    let zip = fixture(&dir, "zip");
    assert_eq!(archive::split(&format!("{zip}/album/1.png")), Some((zip.clone(), "album/1.png".to_string())));
    assert_eq!(archive::split(&zip), Some((zip.clone(), String::new())));
    assert_eq!(archive::split("/no/such/file.zip/1.png"), None, "only existing archive files count");
    assert_eq!(archive::split(&dir.to_string_lossy()), None);
    let _ = fs::remove_dir_all(&dir);
}

#[test]
fn a_changed_archive_is_read_again() {
    let dir = common::temp_dir("archive_change");
    let path = dir.join("x.zip");
    common::write_zip(&path);
    let path = path.to_string_lossy().into_owned();
    assert_eq!(vfs::archive_children(&path, "album").unwrap().len(), 2);

    // a zip that only has cover.png: same name, new content
    let mut writer = zip::ZipWriter::new(fs::File::create(&path).unwrap());
    writer.start_file("cover.png", zip::write::SimpleFileOptions::default()).unwrap();
    std::io::Write::write_all(&mut writer, &common::png(4, 2, [0, 0, 255])).unwrap();
    writer.finish().unwrap();
    assert!(vfs::archive_children(&path, "album").is_err());
    assert_eq!(names(vfs::archive_children(&path, "").unwrap()), vec!["cover.png"]);
    let _ = fs::remove_dir_all(&dir);
}

/// Locked until the right password is given; then the password also opens the next archive made
/// with it, without asking again.
fn check_password_archive(make: impl Fn(&std::path::Path, &str), ext: &str, password: &str) {
    let dir = common::temp_dir(&format!("archive_pw_{ext}"));
    let path = dir.join(format!("secret.{ext}"));
    make(&path, password);
    let path = path.to_string_lossy().into_owned();

    assert!(archive::is_locked(&path), "{ext}: nobody gave the password yet");
    assert_eq!(vfs::archive_children(&path, "").unwrap_err(), vfs::ListError::Locked);
    assert!(vfs::stat(&format!("{path}/cover.png")).is_none());
    assert!(vfs::read(&format!("{path}/cover.png")).is_err());
    // the archive itself still shows up as a (locked) directory
    assert!(vfs::stat(&path).unwrap().is_dir);

    assert!(!archive::unlock(&path, "not the password"), "{ext}: wrong password");
    assert!(archive::is_locked(&path));

    assert!(archive::unlock(&path, password), "{ext}: right password");
    assert_eq!(names(vfs::archive_children(&path, "").unwrap()), vec!["album/", "cover.png", "notes.txt"]);
    assert_eq!(size_of(&format!("{path}/album/2.png")), (3, 2));
    assert_eq!(size_of(&format!("{path}/cover.png")), (4, 2));

    // another archive with the same password opens by itself
    let other = dir.join(format!("other.{ext}"));
    make(&other, password);
    let other = other.to_string_lossy().into_owned();
    assert!(!archive::is_locked(&other), "{ext}: a known password is tried on other archives");
    assert_eq!(size_of(&format!("{other}/cover.png")), (4, 2));
    let _ = fs::remove_dir_all(&dir);
}

#[test]
fn encrypted_zip_needs_its_password() {
    check_password_archive(common::write_zip_encrypted, "zip", "zip-secret");
}

#[test]
fn encrypted_7z_needs_its_password() {
    check_password_archive(common::write_7z_encrypted, "7z", "seven-secret");
}

#[test]
fn encrypted_rar_needs_its_password() {
    check_password_archive(common::write_rar_encrypted, "rar", "rar-secret");
}

#[test]
fn listed_passwords_are_tried_by_themselves() {
    let dir = common::temp_dir("archive_listed");
    let path = dir.join("listed.7z");
    common::write_7z_encrypted(&path, "listed-secret");
    let path = path.to_string_lossy().into_owned();
    assert!(archive::is_locked(&path));

    archive::set_listed_passwords(vec!["nope".into(), "listed-secret".into()]);
    assert!(!archive::is_locked(&path), "the locked archive is tried again with the new list");
    assert_eq!(size_of(&format!("{path}/cover.png")), (4, 2));

    let zip = dir.join("listed.zip");
    common::write_zip_encrypted(&zip, "listed-secret");
    assert!(!archive::is_locked(&zip.to_string_lossy()), "and so is a new one");
    let _ = fs::remove_dir_all(&dir);
}
