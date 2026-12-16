#![cfg_attr(not(debug_assertions), windows_subsystem = "windows")]

fn main() {
    // 只有显式启用 silent-install feature 的无人值守构建才处理静默参数。
    #[cfg(feature = "silent-install")]
    {
        if let Some(code) = lunathbox_installer_lib::detect_silent_install() {
            std::process::exit(code);
        }
    }
    lunathbox_installer_lib::run()
}
