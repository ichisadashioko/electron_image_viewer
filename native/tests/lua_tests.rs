//! Runs every lua/test/test_*.lua headless: the real `host` API (file system, JSON, view requests)
//! without a window.

use std::cell::RefCell;
use std::fs;
use std::path::Path;
use std::rc::Rc;

mod common;

use viewer::host::{self, Args, HostState};
use viewer::loader::Loader;

fn run_file(lua_dir: &Path, file: &Path) -> (usize, Vec<String>) {
    let state = Rc::new(RefCell::new(HostState::new(Loader::new(1, 64 * 1024 * 1024, || {}))));
    let lua = host::new_lua(state, &Args::default(), lua_dir).expect("lua");

    lua.load(format!("package.path = LUA_DIR .. '/?.lua;' .. package.path")).exec().unwrap();
    let source = fs::read_to_string(file).unwrap();
    lua.load(source).set_name(format!("@{}", file.display())).exec().expect("loading the test file");

    let (passed, failures): (usize, Vec<String>) = lua
        .load("return require('test.lib').run()")
        .eval()
        .expect("running tests");
    (passed, failures)
}

#[test]
fn lua_tests() {
    let lua_dir = Path::new(env!("CARGO_MANIFEST_DIR")).join("lua");
    let mut files: Vec<_> = fs::read_dir(lua_dir.join("test"))
        .unwrap()
        .filter_map(|e| e.ok())
        .map(|e| e.path())
        .filter(|p| p.file_name().unwrap().to_string_lossy().starts_with("test_"))
        .collect();
    files.sort();
    assert!(!files.is_empty());

    // archives for the archive tests, made here (no binary files in the repository)
    let archives = common::temp_dir("lua_archives");
    common::write_zip(&archives.join("sample.zip"));
    common::write_rar(&archives.join("sample.rar"));
    // one password per archive: a password that worked is tried on every other archive
    common::write_zip_encrypted(&archives.join("secret.zip"), "lua-secret-zip");
    common::write_rar_encrypted(&archives.join("secret.rar"), "lua-secret-rar");
    common::write_7z_encrypted(&archives.join("secret.7z"), "lua-secret-7z");
    common::write_zip_encrypted(&archives.join("declined.zip"), "lua-secret-declined");
    common::write_zip_encrypted(&archives.join("listed.zip"), "lua-secret-listed");
    common::write_zip_encrypted(&archives.join("saved.zip"), "lua-secret-saved");
    common::write_zip_encrypted(&archives.join("unsaved.zip"), "lua-secret-unsaved");
    std::env::set_var("VIEWER_TEST_ARCHIVES", &archives);

    let mut total = 0;
    let mut all_failures = Vec::new();
    for file in files {
        let (passed, failures) = run_file(&lua_dir, &file);
        println!("{}: {} passed, {} failed", file.file_name().unwrap().to_string_lossy(), passed, failures.len());
        total += passed;
        all_failures.extend(failures.into_iter().map(|f| format!("{}: {}", file.file_name().unwrap().to_string_lossy(), f)));
    }

    println!("{total} Lua tests passed");
    let _ = fs::remove_dir_all(&archives);
    assert!(all_failures.is_empty(), "failing Lua tests:\n{}", all_failures.join("\n"));
}
