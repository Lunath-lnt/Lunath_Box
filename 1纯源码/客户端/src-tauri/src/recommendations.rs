use serde::{Deserialize, Serialize};
use std::time::Duration;

/// 「官方推荐」条目（管理端 recommendations.json 下发，App 工具页官方推荐板块渲染）
#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct RecommendationItem {
    pub name: String,
    pub desc: String,
    pub icon: String,
    pub url: String,
    /// 分类 key（管理端下发，旧配置没有该字段时为空串，前端归到「其他」）
    #[serde(default)]
    pub cat: String,
}

#[derive(Debug, Deserialize)]
struct RecommendationRoot {
    #[serde(default)]
    items: Vec<RecommendationItem>,
}

const RECOMMENDATIONS_URL: &str = "https://box.lunath.top/config/recommendations.json";

/// 拉取官方推荐列表。失败返回错误，由前端回退到内置默认列表。
#[tauri::command]
pub async fn get_recommendations() -> Result<Vec<RecommendationItem>, String> {
    let client = reqwest::Client::builder()
        .timeout(Duration::from_secs(5))
        .build()
        .map_err(|e| e.to_string())?;
    let resp = client
        .get(RECOMMENDATIONS_URL)
        .send()
        .await
        .map_err(|e| e.to_string())?;
    if !resp.status().is_success() {
        return Err(format!("HTTP {}", resp.status().as_u16()));
    }
    let data = resp
        .json::<RecommendationRoot>()
        .await
        .map_err(|e| e.to_string())?;
    Ok(data
        .items
        .into_iter()
        .filter(|i| !i.name.trim().is_empty() && !i.url.trim().is_empty())
        .collect())
}
