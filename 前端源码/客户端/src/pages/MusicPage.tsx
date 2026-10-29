// 自 MusicPage.tsx 拆出：页面入口薄壳。
// 页面实现按模块拆分至 ./music/ 目录（MusicPageView.tsx 组装各面板子模块），
// 此处仅保持默认导出不变，供路由懒加载使用。
import MusicPageView from "./music/MusicPageView";

export default MusicPageView;
