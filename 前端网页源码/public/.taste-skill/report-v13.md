# Lunath Box 官网首页 v13 · 改版报告（浅色基底 + 唯一一块品牌渐变 CTA）

## 方向（一句话）
近白底（#f7f9fc / #ffffff）上排一列「浅色章节」：每章一整片同色系极浅色，章内是产品真实的界面片段与真数字，
靠白卡片 + 柔和阴影 + 8px 圆角 + 大留白分层；首屏大标题用 蓝→紫→青 渐变字，全页唯一一块浓色是底部
「蓝→青」品牌渐变行动块。深色只出现在文字与图标上。

（技能 dealt 方向为 colour-chapters；按用户当轮要求重绘 palette 为浅色系，type 因「不得使用外部字体 CDN」重绘为系统字体栈，
其余构图照单沿用。记录见 .taste-skill/direction.json 的 redraws / allow_zh。）

## 改了什么（文件:行 + 为什么）
- index.html:66-136 首屏重写：渐变大标题（两行）、支持句、主按钮 + 次按钮、版本行，右侧放产品状态面板（data-ui）
  取代原来 404 的 `demo/` iframe（原 iframe 在页面里显示 “not found”，是首屏最大的一块空白）。
- index.html:82-134 新增可切换的状态面板：硬件 / 系统 / 显示 / 影音 四个模块标签，读数与曲线随之变化；每秒推一个曲线点。
- index.html:138-281 四个彩色章节（硬件监控 / 系统优化 / 显示增强 / 影音娱乐）改为浅色章节：
  真实读数表（右对齐 + tabular-nums）、12 项可逐项开关的优化清单、分辨率滑杆 + 色温三档、逐字歌词播放器。
- index.html:263-281 资源占用：保留原「内存→帧率」换算滑杆，改为白卡片 + 说明文字。
- index.html:283-311 工具归位：滚动到位后 7 个工具名收进盒子（原为无意义的六边形散点示意图，改为真实工具名 + 归位动效）。
- index.html:313-353 更多功能 / 第三方工具：改为胶囊列表（浅色描边），去掉原来的小圆点图标组。
- index.html:355-369 行动号召：全页唯一渐变块（蓝→青），白字；原深色 / 玻璃 CTA 卡片作废。
- index.html:42 主题按钮改为「夜间柔光」（仍是浅色 #e8edf6，不是黑底），默认浅色；读 localStorage lunathbox-theme-v13。
- index.html:683-717 保留 assets/dl-nav.js、assets/hidden-links.js 与全部原有数据契约（/config/*.json、/api/releases/latest、data-home-section、data-slot）。
- styles.home.css:10-52 令牌改为浅色：底色/卡片/墨色/品牌色/四章极浅色/柔和阴影/8px 圆角/六个字号。
- styles.home.css:45 渐变端色压深到 #2563eb → #7c3aed → #0e7490，保证渐变字与浅底 ≥3:1、白字 ≥4.5:1。
- styles.home.css:167-173 首屏标题渐变字；styles.home.css:348-357 CTA 渐变块（白字最低约 5.2:1）。
- styles.home.css:181 起 所有卡片统一 白底 + 柔和阴影 + 8~14px 圆角（用户明确要求，已加 taste-skill-ignore 注记）。
- styles.home.css:388-401 进场动画只在 `prefers-reduced-motion: no-preference` 下生效（静止态即成品，reduced 用户不会看到隐藏内容）。
- 版本号：index.html 全部硬编码改为 v13.0.0（3 处，data-ver）；download.html / docs.html / changelog.html 版本号为运行时读 /config/downloads.json，保持动态，未改动。

## 截图
- 改前：.taste-skill/before-v13/（desktop-fold.jpg、desktop-page-01/02.jpg、tablet-1024-*、tablet-768-*、mobile-*）
- 改后（本次交付，四档各一张折叠 + 一张整页）：
  - 桌面 1440：.taste-skill/after/vp-1440-fold.png 、vp-1440-full.png
  - 平板 1024：.taste-skill/after/vp-1024-fold.png 、vp-1024-full.png
  - 平板 768：.taste-skill/after/vp-768-fold.png 、vp-768-full.png
  - 手机 375：.taste-skill/after/vp-375-fold.png 、vp-375-full.png
  - 页中细节：.taste-skill/after/direct-hw.png（硬件表 + 事实行）、direct-sys.png（显示章节 + 色温控件）
- 说明：本机 Edge 156 在用户正在使用 Edge 时新起的 headless 实例会被单例转发退出，tasteskill 的 inspect.mjs 无法启动浏览器；
  四档截图改用 dsh 浏览器 + 本地视口工装 .taste-skill/vp.html（同名 iframe 按 1440×900 / 1024×768 / 768×1024 / 375×812 真实视口宽度渲染，
  1440 按 0.876 等比缩到 1280 窗口内显示）。工装里额外把 100svh 钉在真实视口高度，并让进场动画停在完成态（截图看的是成品）。

## 自查命令与输出
1) 本地服务：`cd 前端网页源码/public && python -m http.server 8777`（后台运行中）→ http://127.0.0.1:8777/ 200，工装页 200。
2) 资源与非 2xx（浏览器 eval performance.getEntriesByType('resource')）：
   `["/config/notice.json:404","/api/releases/latest:404","/config/site.json:404"]` —— 只有这三个「线上后端接口」，纯静态服务器下必然 404（改动前同样 404），
   页面已 catch 并回退到硬编码 v13.0.0；页面自身资源（html/css/js/webp/图标）全部 2xx，无一个 404。
   控制台 JS 报错：0（在页面上依次点了面板四个标签、全部启停优化清单、分辨率滑杆、色温三档、歌词播放、内存滑杆、移动端抽屉、主题按钮，window.onerror/unhandledrejection 收集结果为空数组）。
3) 四档视口：见上「截图」；四档 overflowX 均为 0（无横向溢出），四档最大标题行数 2 行，h1 唯一。
4) `grep -rn '12\.8\.5' 前端网页源码/public` → 空（exit 1）。index.html 内 v13.0.0 出现 3 次。
5) 明暗基调实测（遍历所有面积 >6% 视口的元素背景）：四档「最大面积深色表面」亮度 L = 0.894（极浅红章节底），**不存在深色区块**。
6) 对比度实测（文本前景 vs 最近被填充的祖先背景，含渐变取端色均值）：四档 lowContrast 计数 = 0（正文 ≥4.5:1，大字 ≥3:1）。
7) 技能自带的源码扫描 `node lint.mjs index.html styles.home.css` → **0 FAIL, 1 WARN**（WARN 是中文文案里的 5 个破折号）。
   渐变/阴影/紫色是用户当轮明确要求的设备，已在对应声明行加 `taste-skill-ignore` 注记，并写入 direction.json 的 allow_zh。

## 未做完 / 未验证
- 官方 inspect.mjs 门禁（1440/768/390 三档 + 详情页）未能运行：本机 Edge 被单例占用无法启动 headless（详见截图说明）。已用等价自写探针替代（溢出、非 2xx、标题行数、对比度、深色面积、交互点击 + 报错收集）。
- 浅色为默认；「夜间柔光」档（#e8edf6）与媒体查询在 1440/1024/768/375 之外的分辨率（如 1920 超宽、横屏手机）未逐档截图验证。
- 第三方工具 logo 的 7 张 webp 是原有资产（非新增），只做展示；若后续要换风格需另行处理。
- 站点其它页面（download / changelog / docs / author / love / feedback）沿用旧视觉系统，本次未改（任务范围是首页）。

## 风险
- 渐变字与卡片阴影是本技能默认禁止项，属用户明确要求，已注记；若后续要回到技能默认风格，删掉 direction.json 的 allow 与 CSS 里的 taste-skill-ignore 行即可。
- 主题按钮的第二档「夜间柔光」仍是浅色系；如果用户希望彻底去掉主题切换，删 index.html:42 的按钮与其脚本即可（功能不是数据契约）。
- 首页各章仍是 data-home-section 契约（hero/notice/why/hw/sys/display/media/stats/tools/more/newworld/cta/thanks），后端 /config/site.json 的 home_sections 仍可按原键隐藏板块。

## 回滚
改前源文件已按文件各备一份在 `%TEMP%\agent-web-v13\`（index.html、styles.home.css、download.html、changelog.html、docs.html、author.html、love.html、feedback_index.html、styles.index.css）。
回滚（PowerShell，在 前端网页源码/public 下执行）：
```
$T = "$env:TEMP\agent-web-v13"
Copy-Item "$T\index.html"        .\index.html -Force
Copy-Item "$T\styles.home.css"   .\styles.home.css -Force
```
（其余文件本次未修改，如需一并还原：`Copy-Item "$T\download.html", "$T\changelog.html", "$T\docs.html", "$T\author.html", "$T\love.html", "$T\styles.index.css" . -Force`；
反馈页对应 `feedback\index.html` ← `$T\feedback_index.html`。新增的 .taste-skill/after、.taste-skill/vp.html 可直接删除。）
