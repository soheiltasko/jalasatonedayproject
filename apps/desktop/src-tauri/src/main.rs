// Prevents an extra console window on Windows in release builds.
#![cfg_attr(not(debug_assertions), windows_subsystem = "windows")]

fn main() {
    // The local store lives under %APPDATA% on Windows and ~/.local/share elsewhere.
    // MI_DATA_DIR overrides it (used by the portable build and by CI).
    let dir = std::env::var_os("MI_DATA_DIR").map(std::path::PathBuf::from);
    meeting_intel_desktop_lib::run(dir);
}
