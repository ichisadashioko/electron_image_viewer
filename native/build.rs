// Cross compiling to Windows from another OS: unrar_sys forgets to build its isnt.cpp
// (it checks the host instead of the target), so provide the two functions it defines.
fn main() {
    let target_windows = std::env::var("CARGO_CFG_TARGET_OS").map_or(false, |os| os == "windows");
    if target_windows && !cfg!(windows) {
        cc::Build::new()
            .cpp(true)
            .cpp_link_stdlib(None)
            .cargo_metadata(false)
            .file("native_shim/unrar_isnt.cpp")
            .compile("unrar_isnt");
        // whole-archive: unrar_sys comes earlier on the link line and would not see a plain static lib
        println!("cargo:rustc-link-search=native={}", std::env::var("OUT_DIR").unwrap());
        println!("cargo:rustc-link-lib=static:+whole-archive=unrar_isnt");
    }
    println!("cargo:rerun-if-changed=native_shim/unrar_isnt.cpp");
    println!("cargo:rerun-if-changed=build.rs");
}
