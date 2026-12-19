fn main() {
    // The elevated `noir-blocker` helper resolves its static DLL imports from System32 only
    // (LOAD_LIBRARY_SEARCH_SYSTEM32), so a DLL planted next to it can't be loaded at startup.
    if std::env::var("CARGO_CFG_TARGET_ENV").as_deref() == Ok("msvc") {
        println!("cargo:rustc-link-arg-bin=noir-blocker=/DEPENDENTLOADFLAG:0x800");
    }
    tauri_build::build()
}
