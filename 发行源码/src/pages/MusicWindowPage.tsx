/**
 * 独立音乐窗口页面（路由 /music-window）
 *
 * 定位：把整套听歌生态（搜索 / 歌单库 / 每日推荐 / 歌词 / 播放队列 / 桌面歌词入口）
 * 搬到一个可以单独摆放、单独最小化的窗口里，主窗口 /music 保持原样。
 *
 * 实现要点：
 * - 直接复用 MusicPageView：不复制播放器逻辑，两个窗口跑的是同一套 store / 组件代码；
 * - 窗口由 Rust 端 music_window_open 按需创建（label = "music-window"），关闭只 hide 以便复用；
 * - 路由 /music-window 需由 App.tsx 注册为「独立窗口路由」（与 /desktop-lyrics 同级、不套 MainLayout），
 *   这样窗口里不会出现主界面的侧边栏与顶栏。
 *
 * 已知边界：每个 WebView 有独立的 zustand store 实例，因此本窗口的播放状态与主窗口相互独立
 * （不做跨窗口播放同步）——当前窗口自己就是完整的播放器。
 */
import MusicPageView from "./music/MusicPageView";

export default function MusicWindowPage() {
  return <MusicPageView />;
}
