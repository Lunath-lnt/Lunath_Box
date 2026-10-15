use serde::{Deserialize, Serialize};
use std::time::Duration;

#[derive(Debug, Clone, Deserialize, Serialize)]
pub struct Contributor {
    pub name: String,
    pub avatar: String,
    pub role: String,
    #[serde(default)]
    pub bilibili: String,
    #[serde(default)]
    pub douyin: String,
}

async fn fetch_contributors() -> Result<Vec<Contributor>, String> {
    const CONTRIBUTORS_PATH: &str = "/config/contributors.json";

    let (text, _host) = crate::site::fetch_text("contributors", CONTRIBUTORS_PATH).await?;
    let data: Vec<Contributor> = serde_json::from_str(&text).map_err(|e| e.to_string())?;
    Ok(data)
}

#[tauri::command]
pub async fn get_contributors() -> Result<Vec<Contributor>, String> {
    fetch_contributors().await.map_err(|e| e.to_string())
}
