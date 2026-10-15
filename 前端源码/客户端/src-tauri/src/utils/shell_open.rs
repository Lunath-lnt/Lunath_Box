//! 通过 Windows Shell 打开文件 / URL / 协议处理器（等价于在资源管理器里双击）。
//!
//! 为什么不再用 `cmd /c start`：std 只给"含空格"的参数补引号，`& | ^ > "` 等 cmd 元字符
//! 会原样进入命令行并被 cmd 二次解析。这里的入参有相当一部分来自服务端下发的配置
//! （社区工具文件名、更新资产名、Steam AppID、用户可填的路径），而这些命令又能被
//! WebView 直接 invoke —— 一次注入就是本机执行任意程序。
//! ShellExecuteW 收到的就是路径/URL 本身，不经过任何 shell 解析。

pub fn shell_open(target: &str) -> Result<(), String> {
    shell_open_in_dir(target, None)
}

/// 打开文件 / 目录 / URL / 协议，并可指定工作目录（等价于 start 的第二个参数）。
pub fn shell_open_in_dir(target: &str, work_dir: Option<&str>) -> Result<(), String> {
    #[cfg(target_os = "windows")]
    {
        use windows_sys::Win32::UI::Shell::ShellExecuteW;
        use windows_sys::Win32::UI::WindowsAndMessaging::SW_SHOWNORMAL;

        if target.trim().is_empty() {
            return Err("打开目标不能为空".to_string());
        }
        let item: Vec<u16> = target.encode_utf16().chain(std::iter::once(0)).collect();
        let verb: Vec<u16> = "open\0".encode_utf16().collect();
        let dir: Vec<u16> = match work_dir {
            Some(d) if !d.trim().is_empty() => d.encode_utf16().chain(std::iter::once(0)).collect(),
            _ => Vec::new(),
        };
        let dir_ptr = if dir.is_empty() {
            std::ptr::null()
        } else {
            dir.as_ptr()
        };

        let code = unsafe {
            ShellExecuteW(
                std::ptr::null_mut(),
                verb.as_ptr(),
                item.as_ptr(),
                std::ptr::null(),
                dir_ptr,
                SW_SHOWNORMAL,
            )
        };
        // ShellExecuteW 成功返回 >32 的实例句柄，<=32 是 SE_ERR_* 错误码
        if (code as isize) <= 32 {
            return Err(format!("打开失败（ShellExecute code={}）", code as isize));
        }
        Ok(())
    }
    #[cfg(not(target_os = "windows"))]
    {
        let _ = (target, work_dir);
        Err("仅支持 Windows".to_string())
    }
}

/// 打开本地文件或目录（接受 Path，非 UTF-8 路径不会 panic）。
pub fn shell_open_path(path: &std::path::Path) -> Result<(), String> {
    shell_open(&path.to_string_lossy())
}
