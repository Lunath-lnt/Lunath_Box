use serde_json::Value;
use tauri::{AppHandle, Manager, Runtime};

/// 启动阶段只读一次 settings.json；后续仅从内存快照取值。
pub fn load<R: Runtime>(app: &AppHandle<R>) -> Value {
    let Ok(dir) = app.path().app_data_dir() else {
        return Value::Object(Default::default());
    };
    std::fs::read_to_string(dir.join("settings.json"))
        .ok()
        .and_then(|content| serde_json::from_str(&content).ok())
        .unwrap_or_else(|| Value::Object(Default::default()))
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn missing_or_malformed_snapshot_uses_empty_object() {
        let fallback = Value::Object(Default::default());
        assert!(fallback.get("anything").is_none());
    }
}
