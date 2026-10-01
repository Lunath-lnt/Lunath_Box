// 管理端归位修复：客户端启动页背景 + 客户端全站壁纸 从「主页与作者」(官网内容)
// 拆出为独立页签「客户端壁纸」，归入「客户端内容」分组。官网主页背景留在原处。
const fs = require("fs");
const F = "admin/index.html";
let s = fs.readFileSync(F, "utf8");
let n = 0;
function rep(a, b, tag) {
  if (!s.includes(a)) { console.log("FAIL anchor: " + tag); process.exit(1); }
  s = s.split(a).join(b);
  n++;
}

/* 1) 侧栏：客户端内容组加「客户端壁纸」 */
rep(
`    <a data-t="downloads"><svg viewBox="0 0 24 24" fill="none" stroke-width="1.7" stroke-linecap="round" stroke-linejoin="round"><path d="M12 3v12"/><path d="m7 12 5 5 5-5"/><path d="M5 21h14"/></svg>下载设置</a>`,
`    <a data-t="downloads"><svg viewBox="0 0 24 24" fill="none" stroke-width="1.7" stroke-linecap="round" stroke-linejoin="round"><path d="M12 3v12"/><path d="m7 12 5 5 5-5"/><path d="M5 21h14"/></svg>下载设置</a>
    <a data-t="wallpaper"><svg viewBox="0 0 24 24" fill="none" stroke-width="1.7" stroke-linecap="round" stroke-linejoin="round"><rect x="3" y="3" width="18" height="18" rx="2"/><path d="m3 15 5-4 4 3 4-4 5 5"/><circle cx="15" cy="8" r="1.5"/></svg>客户端壁纸</a>`,
"侧栏新页签",
);

/* 2) 原「背景设置」面板只留官网主页背景 */
rep(
`      <div class="panel">
        <h3>背景设置</h3><p class="sub">上传后作为官网主页和客户端启动页背景使用。图片只保存在服务器媒体目录，不会内置进安装包。</p><div class="row"><input id="site-home-bg" placeholder="官网主页背景 URL"><input type="file" id="site-home-bg-file" accept="image/*"><button class="btn d sm" type="button" onclick="clearBg('home_background_url','site-home-bg','site-home-bg-preview')">清空</button></div><img id="site-home-bg-preview" class="up-preview" style="display:none;margin:8px 0;max-height:160px" alt="主页背景预览"><div class="row"><input id="site-start-bg" placeholder="客户端启动页背景 URL"><input type="file" id="site-start-bg-file" accept="image/*"><button class="btn d sm" type="button" onclick="clearBg('startup_background_url','site-start-bg','site-start-bg-preview')">清空</button></div><img id="site-start-bg-preview" class="up-preview" style="display:none;margin:8px 0;max-height:160px" alt="启动页背景预览">
        <h4 style="margin:14px 0 2px">客户端全站壁纸</h4>
        <p class="sub">按顺序在这些页面之间轮播（每 30 秒一张），客户端所有页面都会铺上，不只是首页。用户在「设置 - 背景」里自己选过图片/视频背景时以用户的为准。</p>
        <div id="bg-list"></div>
        <div class="row" style="margin-top:6px"><button class="btn d sm" type="button" onclick="bgAdd()">+ 添加一张</button></div>
      </div>`,
`      <div class="panel">
        <h3>官网主页背景</h3><p class="sub">作为官网首页的背景图使用。图片只保存在服务器媒体目录，不会内置进安装包。</p><div class="row"><input id="site-home-bg" placeholder="官网主页背景 URL"><input type="file" id="site-home-bg-file" accept="image/*"><button class="btn d sm" type="button" onclick="clearBg('home_background_url','site-home-bg','site-home-bg-preview')">清空</button></div><img id="site-home-bg-preview" class="up-preview" style="display:none;margin:8px 0;max-height:160px" alt="主页背景预览">
      </div>`,
"主页与作者瘦身",
);

/* 3) 新增「客户端壁纸」独立页签（放在站点设置之后） */
rep(
`      <div class="panel">
        <h3>主页板块显示</h3>
        <p class="sub">勾选的板块显示在官网首页，取消勾选即隐藏。保存后刷新官网即可看到效果。</p>
        <div id="home-sections" class="grid2" style="margin-bottom:14px"></div>
        <button class="btn" onclick="homeSecSave()">保存板块设置</button>
      </div>
    </div>`,
`      <div class="panel">
        <h3>主页板块显示</h3>
        <p class="sub">勾选的板块显示在官网首页，取消勾选即隐藏。保存后刷新官网即可看到效果。</p>
        <div id="home-sections" class="grid2" style="margin-bottom:14px"></div>
        <button class="btn" onclick="homeSecSave()">保存板块设置</button>
      </div>
    </div>

    <!-- 客户端壁纸 -->
    <div class="section" id="sec-wallpaper">
      <div class="panel">
        <h3>客户端启动页背景 <span class="badge c">客户端</span></h3>
        <p class="sub">客户端启动页的背景图。图片只保存在服务器媒体目录，不会内置进安装包。</p>
        <div class="row"><input id="site-start-bg" placeholder="客户端启动页背景 URL"><input type="file" id="site-start-bg-file" accept="image/*"><button class="btn d sm" type="button" onclick="clearBg('startup_background_url','site-start-bg','site-start-bg-preview')">清空</button></div><img id="site-start-bg-preview" class="up-preview" style="display:none;margin:8px 0;max-height:160px" alt="启动页背景预览">
      </div>
      <div class="panel">
        <h3>客户端全站壁纸 <span class="badge c">客户端</span></h3>
        <p class="sub">按顺序在这些页面之间轮播（每 30 秒一张），客户端所有页面都会铺上，不只是首页。用户在「设置 - 背景」里自己选过图片/视频背景时以用户的为准。</p>
        <div id="bg-list"></div>
        <div class="row" style="margin-top:6px"><button class="btn d sm" type="button" onclick="bgAdd()">+ 添加一张</button></div>
        <button class="btn" onclick="siteSave()">保存客户端壁纸</button>
      </div>
    </div>`,
"新增客户端壁纸页签",
);

fs.writeFileSync(F, s);
console.log("wallpaper split done, replacements =", n);
