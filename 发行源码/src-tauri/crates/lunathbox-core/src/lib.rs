pub mod app_paths;
pub mod display_cache;
pub mod elevation;
pub mod hardware;
pub mod jedec;
pub mod sampling;
pub mod sensor;
pub mod smart;
pub mod wmi_query;

/// 所有 WebView2 窗口共用的浏览器启动参数（单一事实来源）。
pub const WEBVIEW_BROWSER_ARGS: &str = "--disable-features=MediaSessionService,HardwareMediaKeyHandling,msWebOOUI,msPdfOOUI,msSmartScreenProtection,msEdgeAutofill,msEdgeShopping,msEdgeWallet --autoplay-policy=no-user-gesture-required --disable-background-networking --disable-client-side-phishing-detection --disable-component-update --disable-default-apps --disable-backgrounding-occluded-windows --disable-renderer-backgrounding --disable-extensions --disable-sync";
