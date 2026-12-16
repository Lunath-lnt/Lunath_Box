use std::fs;
use std::io;
use std::path::{Path, PathBuf};

fn split_file_name(file_name: &str) -> (&str, &str) {
    match file_name.rfind('.') {
        Some(index) if index > 0 => (&file_name[..index], &file_name[index..]),
        _ => (file_name, ""),
    }
}

fn path_is_available(path: &Path) -> bool {
    matches!(
        fs::symlink_metadata(path),
        Err(error) if error.kind() == io::ErrorKind::NotFound
    )
}

/// 在目标目录中挑选不冲突的文件名；绝不覆盖既有文件。
pub fn unique_file_path(dir: &Path, file_name: &str) -> PathBuf {
    let name = if file_name.is_empty() {
        "file"
    } else {
        file_name
    };
    let first = dir.join(name);
    if path_is_available(&first) {
        return first;
    }
    let (stem, extension) = split_file_name(name);
    for index in 1..=9999u32 {
        let candidate = dir.join(format!("{stem} ({index}){extension}"));
        if path_is_available(&candidate) {
            return candidate;
        }
    }
    loop {
        let candidate = dir.join(format!("{stem} ({}){extension}", uuid::Uuid::new_v4()));
        if path_is_available(&candidate) {
            return candidate;
        }
    }
}

/// 同目录唯一 `.part` 临时文件；调用方必须用 create_new 打开，不能截断已有文件。
pub fn unique_part_path(dir: &Path, _file_name: &str) -> PathBuf {
    loop {
        let candidate = dir.join(format!(".download-{}.part", uuid::Uuid::new_v4()));
        if path_is_available(&candidate) {
            return candidate;
        }
    }
}

#[cfg(windows)]
fn wide(path: &Path) -> Vec<u16> {
    use std::os::windows::ffi::OsStrExt;

    path.as_os_str()
        .encode_wide()
        .chain(std::iter::once(0))
        .collect()
}

/// 原子改名且绝不覆盖既有目标；目标已存在时返回 AlreadyExists。
#[cfg(windows)]
pub fn rename_no_replace(source: &Path, target: &Path) -> io::Result<()> {
    use windows_sys::Win32::Storage::FileSystem::{MoveFileExW, MOVEFILE_WRITE_THROUGH};

    let source = wide(source);
    let target = wide(target);
    let result = unsafe {
        MoveFileExW(
            source.as_ptr(),
            target.as_ptr(),
            MOVEFILE_WRITE_THROUGH,
        )
    };
    if result != 0 {
        Ok(())
    } else {
        Err(io::Error::last_os_error())
    }
}

#[cfg(not(windows))]
pub fn rename_no_replace(source: &Path, target: &Path) -> io::Result<()> {
    if !path_is_available(target) {
        return Err(io::Error::new(
            io::ErrorKind::AlreadyExists,
            "target already exists",
        ));
    }
    match fs::hard_link(source, target) {
        Ok(()) => {
            if let Err(error) = fs::remove_file(source) {
                let _ = fs::remove_file(target);
                Err(error)
            } else {
                Ok(())
            }
        }
        Err(error) => Err(error),
    }
}

/// 把已经校验通过的临时文件改名为不冲突的最终文件；绝不覆盖已有文件。
pub fn commit_unique_temp(
    temp: &Path,
    dir: &Path,
    file_name: &str,
) -> Result<PathBuf, String> {
    if file_name.is_empty() {
        let _ = fs::remove_file(temp);
        return Err("目标文件名不能为空".to_string());
    }
    for _ in 0..32 {
        let target = unique_file_path(dir, file_name);
        match rename_no_replace(temp, &target) {
            Ok(()) => return Ok(target),
            Err(error)
                if error.kind() == io::ErrorKind::AlreadyExists || !path_is_available(&target) =>
            {
                continue;
            }
            Err(error) => {
                let _ = fs::remove_file(temp);
                return Err(error.to_string());
            }
        }
    }
    let _ = fs::remove_file(temp);
    Err("无法分配不冲突的文件名".to_string())
}

#[cfg(test)]
mod tests {
    use super::*;
    use std::sync::atomic::{AtomicUsize, Ordering};

    static DIR_SEQ: AtomicUsize = AtomicUsize::new(0);

    struct TempDir(PathBuf);

    impl TempDir {
        fn new(tag: &str) -> Self {
            let dir = std::env::temp_dir().join(format!(
                "lunathbox_fs_safe_test_{}_{}_{}",
                tag,
                std::process::id(),
                DIR_SEQ.fetch_add(1, Ordering::SeqCst)
            ));
            let _ = fs::remove_dir_all(&dir);
            fs::create_dir_all(&dir).expect("创建测试目录应成功");
            Self(dir)
        }

        fn path(&self) -> &Path {
            &self.0
        }
    }

    impl Drop for TempDir {
        fn drop(&mut self) {
            let _ = fs::remove_dir_all(&self.0);
        }
    }

    #[test]
    fn unique_names_skip_existing_files_and_preserve_extensions() {
        let dir = TempDir::new("names");
        fs::write(dir.path().join("Lunath.exe"), b"one").unwrap();
        assert_eq!(
            unique_file_path(dir.path(), "Lunath.exe")
                .file_name()
                .unwrap(),
            "Lunath (1).exe"
        );
        fs::write(dir.path().join("Lunath (1).exe"), b"two").unwrap();
        assert_eq!(
            unique_file_path(dir.path(), "Lunath.exe")
                .file_name()
                .unwrap(),
            "Lunath (2).exe"
        );
    }

    #[test]
    fn rename_no_replace_never_overwrites_existing_target() {
        let dir = TempDir::new("rename");
        let source = dir.path().join("source.tmp");
        let target = dir.path().join("target.bin");
        fs::write(&source, b"new").unwrap();
        fs::write(&target, b"old").unwrap();

        assert!(rename_no_replace(&source, &target).is_err());
        assert_eq!(fs::read(&target).unwrap(), b"old");
        assert_eq!(fs::read(&source).unwrap(), b"new");
    }

    #[test]
    fn commit_unique_temp_picks_free_name_without_touching_existing_files() {
        let dir = TempDir::new("commit");
        let existing = dir.path().join("Lunath.exe");
        let temp = dir.path().join(".download-test.part");
        fs::write(&existing, b"existing").unwrap();
        fs::write(&temp, b"new").unwrap();

        let saved = commit_unique_temp(&temp, dir.path(), "Lunath.exe")
            .expect("应保存为不冲突名称");
        assert_eq!(saved.file_name().unwrap(), "Lunath (1).exe");
        assert_eq!(fs::read(&existing).unwrap(), b"existing");
        assert_eq!(fs::read(&saved).unwrap(), b"new");
        assert!(!temp.exists());
    }
}
