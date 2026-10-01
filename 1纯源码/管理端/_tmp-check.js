
const KEY=()=>localStorage.getItem("box_admin_key")||"";
function $(s){return document.querySelector(s)}
function toast(m,err){const t=$("#toast");t.textContent=m;t.className="toast"+(err?" err":"");t.style.display="block";clearTimeout(t._t);t._t=setTimeout(()=>t.style.display="none",2600)}
function hd(){return {"Content-Type":"application/json","x-admin-key":KEY()}}
function doLogin(){const k=$("#key").value.trim();if(!k)return toast("请输入密钥",1);localStorage.setItem("box_admin_key",k);enter()}
function logout(){localStorage.removeItem("box_admin_key");location.reload()}
function enter(){$("#login").style.display="none";$("#app").style.display="block";switchTab("changelog");loadAll()}

/* ---- 通用工具: 密钥失效处理 / 复制 / 开关 ---- */
function guard(r){
  // 统一识别 401/403(密钥失效): 弹提示条, 并把本次调用标记为失败
  if(r.status===401||r.status===403){showKeyWarn();return false}
  // 429=密钥连续输错被临时限频(后端 10 分钟 20 次), 与"密钥失效"不同, 提示要能区分
  if(r.status===429){toast("尝试次数过多，请 10 分钟后再试",1);return false}
  if(r.status===400){r.json().then(j=>toast("数据格式有误: "+(j&&j.error||""),1)).catch(()=>toast("数据格式有误",1));return false}
  return r.ok;
}
function showKeyWarn(){const w=$("#keywarn");if(w)w.classList.add("on")}
function hideKeyWarn(){const w=$("#keywarn");if(w)w.classList.remove("on")}
function rekeyPrompt(){
  const k=prompt("请粘贴新的管理密钥（服务器 /opt/box-backend/.adminkey 里的内容）:","");
  if(k===null)return;
  const v=k.trim();
  if(!v)return toast("密钥不能为空",1);
  localStorage.setItem("box_admin_key",v);
  // 就地验证: 用新密钥打一次读接口
  fetch("/api/config/notice",{headers:hd()}).then(r=>{
    if(r.status===401||r.status===403)return toast("密钥不对, 请再核对 .adminkey",1);
    hideKeyWarn();toast("密钥已更新, 现在可以保存了");loadAll();
  }).catch(()=>toast("网络异常, 请重试",1));
}
// 提示"已保存"/"保存失败"的统一出口
function saveResult(r,okMsg,fn){
  if(!guard(r))return toast("保存失败: 密钥已失效, 请点顶部按钮重新输入",1);
  if(fn)fn();
  toast(okMsg);
}
function failTip(){toast("保存失败: 密钥已失效, 请点顶部按钮重新输入",1)}
async function copyText(s){
  try{
    if(navigator.clipboard&&window.isSecureContext){await navigator.clipboard.writeText(s)}
    else{const t=document.createElement("textarea");t.value=s;t.style.position="fixed";t.style.opacity="0";document.body.appendChild(t);t.select();document.execCommand("copy");document.body.removeChild(t)}
    toast("已复制");
  }catch(e){toast("复制失败, 请手动选中",1)}
}
// 只读地址框(不可点击跳转)
// 用索引传参而非把 URL 塞进 onclick, 避免 URL 含引号时属性被截断
const COPY_POOL=[];
function copyBox(url){
  const u=String(url||"");
  const i=COPY_POOL.push(u)-1;
  return `<div class="copy"><span class="v">${esc(u||"(未设置)")}</span><button type="button" onclick="copyAt(${i})">复制</button></div>`;
}
function copyAt(i){copyText(COPY_POOL[i]||"")}
function esc(s){return String(s==null?"":s).replace(/[&<>"']/g,c=>({"&":"&amp;","<":"&lt;",">":"&gt;",'"':"&quot;","'":"&#39;"}[c]))}

/* ---- 通用: 配置表单化编辑器 (替代原裸 JSON 输入) ---- */
// 每种配置的字段定义: [key, 标签, 类型(text|textarea|select|image), 选项/占位]
const CFG_DEF={
  ads:{title:"广告（开屏 / 主页）<span class=\"badge c\">客户端</span>",sub:"客户端开屏广告与主页广告卡片，官网不使用。图片留空则该条不展示。",
    lists:[
      {key:"splash",label:"开屏广告",fields:[["image","图片","image"],["name","小字标识","text","如俱乐部名，可留空"],["link","点击跳转链接","text","留空则不可点击"]]},
      {key:"home",label:"主页广告",fields:[["image","图片","image"],["name","俱乐部名","text"],["description","简介文案","textarea"],["link","点击跳转链接","text","留空则不可点击"]]}
    ]},
  qq_groups:{title:"QQ 群<span class=\"badge c\">客户端</span><span class=\"badge w\">官网</span>",sub:"客户端 QQ 群卡片与官网反馈页共用。加群链接留空时，客户端退化为复制群号。",
    lists:[{key:"groups",label:"群列表",nameKeys:["name","number"],fields:[["name","群名","text","如 ①群"],["number","QQ 群号","text"],["link","加群链接","text","https://qm.qq.com/q/xxx"],["icon","群图标","image"]]}]},
  thanks:{title:"鸣谢<span class=\"badge w\">官网</span>",sub:"仅官网首页「特别鸣谢」区块使用；客户端不读取此配置。",
    lists:[{key:"items",label:"鸣谢条目",nameKeys:["name"],fields:[["name","名称","text"],["logo","Logo 图片","image"],["url","跳转链接","text"],["desc","说明","text","可留空"]]}]},
  contributors:{topArray:true,title:"贡献者<span class=\"badge c\">客户端</span>",sub:"客户端关于页展示的贡献者名单，官网不使用。",
    lists:[{key:"",label:"贡献者",nameKeys:["name"],fields:[["name","昵称","text"],["avatar","头像","image"],["role","身份","text","如 作者 / 测试"],["bilibili","B 站主页","text","可留空"],["douyin","抖音主页","text","可留空"]]}]},
  peripheral_drivers:{title:"外设驱动<span class=\"badge c\">客户端</span>",sub:"客户端「外设驱动」页的品牌列表。类型指该品牌提供的是在线网页驱动还是驱动下载页。",
    lists:[{key:"drivers",label:"品牌",nameKeys:["name"],fields:[["id","品牌 ID","text","英文小写，如 razer"],["name","品牌显示名","text","如 雷蛇 Razer"],["icon","图标","image"],["url","驱动地址","text"],["kind","类型","select","",["online|在线网页驱动","download|官方驱动下载页"]]]}]},
  community_tools:{topArray:true,title:"社区工具<span class=\"badge c\">客户端</span>",sub:"客户端「社区工具」页的工具目录。文件留空时条目仅作展示。",
    lists:[{key:"",label:"工具",nameKeys:["name"],fields:[["id","工具 ID","text"],["name","工具名","text"],["version","版本","text","可留空"],["description","简介","textarea"],["category","分类","text"],["tags","标签","text","多个用英文逗号分隔"],["author","作者","text","可留空"],["publisher","发布者","text","可留空"],["homepage","主页","text","可留空"],["file","文件地址","text","可留空"],["icon","图标地址","text","可留空"],["icon_url","图标直链","text","可留空"],["download_url","下载地址","text","可留空"],["download_filter","下载筛选","text","可留空"],["launch_target","启动目标","text","可留空"],["repo_path","仓库路径","text","可留空"],["install_status","安装状态","text","可留空"],["submitted_at","提交时间","text","可留空"]]}]}
};
const CFG_DATA={};
function cfgFieldHtml(cfgName,listKey,idx,f,val){
  const [k,label,type,ph,opts]=f;
  let inner;
  if(type==="select"){
    inner=`<select data-k="${k}">${(opts||[]).map(o=>{const [v,t]=o.split("|");return `<option value="${v}"${String(val||"")===v?" selected":""}>${t}</option>`}).join("")}</select>`;
  }else if(type==="textarea"){
    inner=`<textarea data-k="${k}" placeholder="${esc(ph||"")}">${esc(val||"")}</textarea>`;
  }else if(type==="image"){
    // 图片字段: 文本框可手填地址, 也可点"选择文件"直接上传后自动回填
    inner=`<div style="display:flex;gap:8px;align-items:center" data-imgwrap="1">
      <input data-k="${k}" value="${esc(val||"")}" placeholder="图片地址，可上传后自动填入" />
      <input type="file" accept="image/*" style="width:auto;max-width:120px;font-size:12px"
        data-upcfg="${cfgName}" data-uplist="${listKey}" data-upkey="${k}" onchange="cfgUpload(this)" />
      <img data-imgprev="1" src="${esc(val||"")}" style="width:38px;height:38px;object-fit:cover;border-radius:6px;border:1px solid var(--line);flex:0 0 auto;${val?"":"display:none"}" />
    </div>`;
  }else{
    inner=`<input data-k="${k}" value="${esc(val||"")}" placeholder="${esc(ph||"")}" />`;
  }
  return `<div class="fld"><label>${label}</label>${inner}</div>`;
}
function cfgRender(cfgName){
  const def=CFG_DEF[cfgName],data=CFG_DATA[cfgName];
  if(!def||data===undefined)return;
  const sec=$("#sec-"+cfgName);
  let html=`<div class="panel"><h3>${def.title}</h3><p class="sub">${def.sub}</p>`;
  def.lists.forEach(L=>{
    const arr=L.topArray||def.topArray?data:(data[L.key]||[]);
    html+=`<h3 style="margin-top:6px">${L.label} <span class="tag ghost">${arr.length} 条</span></h3><div style="height:8px"></div><div class="cards" id="cards-${cfgName}-${L.key}">`;
    if(!arr.length)html+=`<div class="empty">还没有内容，点下面的按钮添加第一条</div>`;
    arr.forEach((it,i)=>{
      const nm=(L.nameKeys||[]).map(nk=>it[nk]).filter(Boolean).join(" · ")||`第 ${i+1} 条`;
      html+=`<div class="item"><div class="hd"><span class="idx">${esc(nm)}</span>
        <button class="btn d sm" onclick="cfgDel('${cfgName}','${L.key}',${i})">删除</button></div>`;
      L.fields.forEach(f=>{html+=cfgFieldHtml(cfgName,L.key,i,f,it[f[0]])});
      html+=`</div>`;
    });
    html+=`</div><div style="height:12px"></div>
      <button class="btn g addbtn" onclick="cfgAdd('${cfgName}','${L.key}')">+ 添加一条</button>`;
  });
  html+=`<div class="savebar"><button class="btn" onclick="cfgSave('${cfgName}')">保存</button>
    <button class="btn g" onclick="cfgReload('${cfgName}')">重新载入</button>
    <span class="st">保存后 App 与官网立即生效</span></div></div>`;
  sec.innerHTML=html;
}
function cfgCollect(cfgName,listKey){
  const def=CFG_DEF[cfgName],L=def.lists.find(x=>x.key===listKey);
  const box=$("#cards-"+cfgName+"-"+listKey);
  const out=[];
  box.querySelectorAll(".item").forEach(el=>{
    const o={};
    L.fields.forEach(f=>{
      const k=f[0],n=el.querySelector(`[data-k="${k}"]`);
      let v=n?(n.value||"").trim():"";
      if(f[2]==="select"&&!v)v=(f[4]&&f[4][0]?f[4][0].split("|")[0]:"");
      // tags 字段: 逗号分隔 -> 数组
      if(k==="tags")o[k]=v?v.split(/[,，]/).map(s=>s.trim()).filter(Boolean):[];
      else o[k]=v;
    });
    out.push(o);
  });
  return out;
}
function cfgAdd(cfgName,listKey){
  const def=CFG_DEF[cfgName],L=def.lists.find(x=>x.key===listKey);
  const data=CFG_DATA[cfgName];
  const arr=(L.topArray||def.topArray)?data:(data[listKey]=data[listKey]||[]);
  const o={};L.fields.forEach(f=>{o[f[0]]=f[2]==="select"?((f[4]&&f[4][0]?f[4][0].split("|")[0]:"")):(f[0]==="tags"?[]:"")});
  arr.push(o);cfgRender(cfgName);
}
function cfgDel(cfgName,listKey,i){
  const def=CFG_DEF[cfgName],L=def.lists.find(x=>x.key===listKey),data=CFG_DATA[cfgName];
  const arr=(L.topArray||def.topArray)?data:data[listKey];
  const nm=(L.nameKeys||[]).map(nk=>arr[i][nk]).filter(Boolean).join(" · ")||`第 ${i+1} 条`;
  if(!confirm("删除「"+nm+"」？"))return;
  arr.splice(i,1);cfgRender(cfgName);
}
async function cfgUpload(inp){
  const f=inp.files&&inp.files[0];if(!f)return;
  if(f.size>8e6)return toast("图片请小于 8MB",1);
  const wrap=inp.closest('[data-imgwrap="1"]');
  const txt=wrap?wrap.querySelector("input[data-k]"):null;
  const prev=wrap?wrap.querySelector('img[data-imgprev="1"]'):null;
  const b64=await new Promise((res,rej)=>{const r=new FileReader();r.onload=()=>res(String(r.result).split(",")[1]);r.onerror=rej;r.readAsDataURL(f)});
  fetch("/api/upload",{method:"POST",headers:hd(),body:JSON.stringify({subdir:"media",filename:f.name,dataBase64:b64})})
    .then(r=>{if(!guard(r))return failTip();return r.json()}).then(j=>{
      if(!j||!j.url)return;
      if(txt)txt.value=j.url;               // 原地回填, 不重绘, 避免丢掉其他未保存的输入
      if(prev){prev.src=j.url;prev.style.display="";}
      toast("图片已上传并填入");
    }).catch(()=>toast("图片上传失败: 网络异常",1));
}
async function cfgReload(cfgName){
  const j=await fetch("/api/config/"+cfgName,{headers:hd()}).then(r=>{if(!guard(r))return null;return r.json()}).catch(()=>null);
  if(j===null)return failTip();
  CFG_DATA[cfgName]=j;cfgRender(cfgName);toast("已重新载入");
}
async function cfgLoad(cfgName){
  const j=await fetch("/api/config/"+cfgName,{headers:hd()}).then(r=>{if(!guard(r))return null;return r.json()}).catch(()=>null);
  if(j===null){CFG_DATA[cfgName]=CFG_DEF[cfgName].topArray?[]:{};cfgRender(cfgName);return failTip()}
  const def=CFG_DEF[cfgName];
  if(def.topArray&&!Array.isArray(j))j=[];
  CFG_DATA[cfgName]=j||(def.topArray?[]:{});
  cfgRender(cfgName);
}
async function cfgSave(cfgName){
  const def=CFG_DEF[cfgName];let out;
  if(def.topArray){out=cfgCollect(cfgName,"")}
  else{
    out={...CFG_DATA[cfgName],update_time:new Date().toISOString().slice(0,10)};
    def.lists.forEach(L=>{out[L.key]=cfgCollect(cfgName,L.key)});
  }
  fetch("/api/config/"+cfgName,{method:"POST",headers:hd(),body:JSON.stringify(out)})
    .then(r=>{if(!guard(r))return failTip();CFG_DATA[cfgName]=out;cfgRender(cfgName);toast("已保存")})
    .catch(()=>toast("保存失败: 网络异常",1));
}

/* ---- 更新日志 ---- */
async function cgLoad(){
  const list=await fetch("/api/config/changelog",{headers:hd()}).then(r=>{if(!guard(r))return [];return r.json()}).catch(()=>[]);
  window.__cg=Array.isArray(list)?list:[];
  cgRender();dlRender();
}
function cgRender(){
  const tb=$("#cg-table tbody");
  tb.innerHTML=window.__cg.map((e,i)=>{
    const sum=(e.groups||[]).map(g=>g.label+" "+(g.items||[]).length).join(" · ");
    const asset=e.asset?`<span class="nolink">${e.asset.name||"下载"}</span>`:"—";
    return `<tr><td><b>${e.latest?'★ ':''}${e.version}</b></td><td>${e.date}</td><td>${sum||'—'}</td><td>${asset}</td>
      <td><button class="btn d sm" onclick="cgDel(${i})">删除</button></td></tr>`;
  }).join("");
}
function cgAdd(){
  const v=$("#cg-ver").value.trim(),d=$("#cg-date").value.trim();
  if(!v){toast("请填写版本号",1);return}
  const lines=s=>s.split("\n").map(x=>x.trim()).filter(Boolean);
  const groups=[];
  const add=lines($("#cg-add").value);if(add.length)groups.push({label:"新增",items:add});
  const fix=lines($("#cg-fix").value);if(fix.length)groups.push({label:"修复",items:fix});
  const opt=lines($("#cg-opt").value);if(opt.length)groups.push({label:"优化",items:opt});
  const an=$("#cg-asset-name").value.trim(),au=$("#cg-asset-url").value.trim();
  const e={version:v,date:d||new Date().toISOString().slice(0,10),badge:"最新版",latest:true,groups};
  if(an&&au)e.asset={name:an,url:au};
  window.__cg.forEach(x=>x.latest=false);
  window.__cg.unshift(e);cgSave();
  ["cg-ver","cg-date","cg-add","cg-fix","cg-opt","cg-asset-name","cg-asset-url"].forEach(id=>$("#"+id).value="");
  toast("已添加 "+v);
}
function cgDel(i){if(!confirm("删除 "+window.__cg[i].version+" ？"))return;window.__cg.splice(i,1);if(window.__cg[0])window.__cg[0].latest=true;cgSave()}
function cgSave(){fetch("/api/config/changelog",{method:"POST",headers:hd(),body:JSON.stringify(window.__cg)}).then(r=>{if(!guard(r))return failTip();cgRender();toast("更新日志已保存")}).catch(()=>toast("保存失败: 网络异常",1))}
function dlRender(){
  const c=window.__cg&&window.__cg[0];
  const latestAsset=c&&c.asset?c.asset:null;
  const manual=(typeof DLCFG!=="undefined"&&DLCFG&&DLCFG.exe_url)||"";
  const exe=manual||(latestAsset?latestAsset.url:"");
  $("#dl-current").innerHTML=
    "当前生效: "+(exe?('<span class="nolink">'+esc(exe)+"</span>"):"（还没设置，下载页的下载按钮会隐藏）")+
    "<br>来源: "+(manual?"你填写的链接":"自动跟随更新日志"+(c?("最新版 "+c.version):"")+"的安装包");
}

/* ---- 下载管理 (downloads.json 可视化) ---- */
let DLCFG=null, DLR=[];
async function dlCfgLoad(){
  DLCFG=await fetch("/api/config/downloads",{headers:hd()}).then(r=>{if(!guard(r))return null;return r.json()}).catch(()=>null);
  if(!DLCFG) DLCFG={follow_latest:true,exe_url:"",zip_url:"",version:"",date:"",req:"",clone_cmd:"",repos:[]};
  const g=(id,v)=>{const e=$("#"+id);if(e)e.value=v||"";};
  g("dl-version",DLCFG.version);g("dl-date",DLCFG.date);g("dl-req",DLCFG.req);
  g("dl-exe",DLCFG.exe_url);g("dl-zip",DLCFG.zip_url);g("dl-clone",DLCFG.clone_cmd);
  const fk=$("#dl-follow");if(fk)fk.checked=DLCFG.follow_latest!==false;
  DLR=(DLCFG.repos||[]).slice();
  dlRenderRows();dlRender();
}
function dlRenderRows(){ renderRowList("dl-repos",DLR); }
function renderRowList(id,arr){
  const c=$("#"+id); if(!c)return; c.innerHTML="";
  arr.forEach((m,i)=>{
    const row=document.createElement("div");row.className="row";row.style.marginBottom="6px";
    row.innerHTML='<input class="dr-n" placeholder="名称" style="max-width:140px" value="">'+
      '<input class="dr-t" placeholder="标签" style="max-width:110px" value="">'+
      '<input class="dr-u" placeholder="URL (留空=不显示)" style="flex:2" value="">'+
      '<button class="btn d sm" type="button">删</button>';
    row.querySelector(".dr-n").value=m.name||"";row.querySelector(".dr-t").value=m.tag||"";row.querySelector(".dr-u").value=m.url||"";
    row.querySelector("button").addEventListener("click",()=>{arr.splice(i,1);renderRowList(id,arr);});
    c.appendChild(row);
  });
  if(!arr.length)c.innerHTML='<div class="hint">(空)</div>';
}
function dlRepoAdd(){DLR.push({name:"",tag:"",url:""});renderRowList("dl-repos",DLR);}
function dlReadRows(){
  document.querySelectorAll("#dl-repos .row").forEach((r,i)=>{DLR[i].name=r.querySelector(".dr-n").value.trim();DLR[i].tag=r.querySelector(".dr-t").value.trim();DLR[i].url=r.querySelector(".dr-u").value.trim();});
}
function dlSave(){
  dlReadRows();
  const j={update_time:new Date().toISOString().slice(0,10),
    follow_latest:$("#dl-follow").checked,
    exe_url:$("#dl-exe").value.trim(),zip_url:$("#dl-zip").value.trim(),
    version:$("#dl-version").value.trim(),date:$("#dl-date").value.trim(),req:$("#dl-req").value.trim(),
    clone_cmd:$("#dl-clone").value,
    repos:DLR.filter(m=>m.name||m.url)};
  // 保留本页未编辑的历史字段, 避免保存时被静默丢弃
  if(DLCFG&&Object.prototype.hasOwnProperty.call(DLCFG,"mirrors"))j.mirrors=DLCFG.mirrors;
  else j.mirrors=[];
  if(DLCFG&&DLCFG.store_text!==undefined)j.store_text=DLCFG.store_text;
  DLCFG=j;
  fetch("/api/config/downloads",{method:"POST",headers:hd(),body:JSON.stringify(j)}).then(r=>{if(!guard(r))return failTip();toast("下载配置已保存");dlRender();}).catch(()=>toast("保存失败: 网络异常",1));
}
function dlTestLinks(){
  dlReadRows();
  const urls=[];
  if($("#dl-exe").value.trim())urls.push(["exe",$("#dl-exe").value.trim()]);
  if($("#dl-zip").value.trim())urls.push(["zip",$("#dl-zip").value.trim()]);
  DLR.forEach((m,i)=>{if(m.url)urls.push(["仓库"+(i+1),m.url]);});
  const box=$("#dl-test");
  if(!urls.length){box.textContent="无可测链接。";return;}
  box.textContent="测试中…";
  // 同源=真实状态码; 跨域=no-cors 可达性(opaque=可达, 拒绝=不可达), 避免 CORS 误报
  Promise.all(urls.map(([n,u])=>{
    const same=u.indexOf("https://box.lunath.top")===0;
    return fetch(u,{method:"GET",mode:same?"cors":"no-cors",cache:"no-store"})
      .then(r=>({n,u,ok:same?r.status<400:true,status:same?String(r.status):"可达(跨域)"}))
      .catch(()=>({n,u,ok:false,status:"不可达"}));
  }))
    .then(rs=>{box.textContent=rs.map(r=>(r.ok?"✓ ":"✗ ")+r.n+"  "+r.status+"  "+r.u.replace(/^https?:\/\//,"")).join("\n");});
}

/* ---- 配装 ---- */
async function loLoad(){const list=await fetch("/api/admin/loadouts",{headers:hd()}).then(r=>{if(!guard(r))return [];return r.json()}).catch(()=>[]);
  $("#lo-table tbody").innerHTML=(list||[]).map(l=>`<tr><td>${l.id}</td><td>${l.weapon_name} <span class="tag ghost">类${l.category_id}</span></td><td>${l.code}</td><td>${l.likes}</td><td>${l.status}</td>
   <td><button class="btn g sm" onclick="loLike(${l.id})">赞</button> <button class="btn d sm" onclick="loDel(${l.id})">删</button></td></tr>`).join("");
}
function loAdd(){const b={category_id:$("#lo-cat").value,weapon_name:$("#lo-wp").value.trim(),code:$("#lo-code").value.trim(),description:$("#lo-desc").value.trim(),cost:0};if(!b.weapon_name)return toast("填武器名",1);
  fetch("/api/loadouts",{method:"POST",headers:hd(),body:JSON.stringify(b)}).then(r=>{if(!guard(r))return failTip();return r.json()}).then(j=>{if(j)loLoad();toast("已新增")}).catch(()=>toast("新增失败: 网络异常",1));}
function loLike(id){fetch(`/api/loadouts/${id}/like`,{method:"POST",headers:hd()}).then(r=>{if(!guard(r))return failTip();return r.json()}).then(j=>{if(j)loLoad()}).catch(()=>{});}
function loDel(id){fetch(`/api/loadouts/${id}`,{method:"DELETE",headers:hd()}).then(r=>{if(!guard(r))return failTip();loLoad();toast("已删")}).catch(()=>toast("删除失败: 网络异常",1));}

/* ---- 文件上传: 按用途分类, 每类写清去向 ---- */
const UP_CATS=[
  {id:"media", t:"插画 / 界面图片", d:"官网首页插画位、作者头像、主页或启动背景、公告配图。", to:"存到 media/", acc:"image/*", max:8},
  {id:"icons", t:"外设驱动 / 推荐工具图标", d:"「外设驱动」品牌图标、「官方推荐」条目图标，传完把地址填进对应条目。", to:"存到 icons/", acc:"image/*", max:8},
  {id:"root",  t:"安装包 / 压缩包", d:"客户端新版本安装包（exe）或源码压缩包。传完把地址填到「下载设置」。", to:"存到根目录", acc:".exe,.zip", max:95},
  {id:"media2",t:"其他素材", d:"鸣谢 Logo、QQ 群图标、心境墙配图等零散图片。", to:"存到 media/", acc:"image/*", max:8},
];
let UP_SUB="media";
function upRenderCats(){
  const box=document.getElementById("up-cats");if(!box)return;
  box.innerHTML=UP_CATS.map((c,i)=>`<div class="up-cat${(c.id===UP_SUB&&(i===0||i===3))||(c.id===UP_SUB&&i!==0&&i!==3)?" on":""}" data-i="${i}" onclick="upPick(${i})">
    <div class="t">${c.t}</div><div class="d">${c.d}</div><div class="to">${c.to}</div></div>`).join("");
}
function upPick(i){
  const c=UP_CATS[i];if(!c)return;
  UP_SUB=c.id==="root"?"":(c.id==="icons"?"icons":"media");
  upRenderCats();
  const fi=document.getElementById("up-file");
  fi.setAttribute("accept",c.acc);
  document.getElementById("up-filehint").textContent=`已选「${c.t}」—— 文件将${c.to}，最大 ${c.max}MB`;
}
let UPLIST_DIR="media";
function upListPick(d){UPLIST_DIR=d;document.querySelectorAll("#uplist-tabs button[data-d]").forEach(b=>b.classList.toggle("on",b.dataset.d===d));upListLoad();}
function upFmtSize(n){return n>=1048576?(n/1048576).toFixed(1)+" MB":n>=1024?(n/1024).toFixed(1)+" KB":n+" B"}
async function upListLoad(){
  const box=document.getElementById("uplist-box");if(!box)return;
  box.textContent="（加载中）";
  const sub=UPLIST_DIR==="root"?"root":UPLIST_DIR;
  const r=await fetch("/api/uploads/list?subdir="+sub,{headers:hd()}).then(x=>{if(!guard(x))return null;return x.json()}).catch(()=>null);
  if(!r||!Array.isArray(r.files)){box.textContent="（加载失败：密钥或网络问题，点右上重新输入密钥后重试）";return;}
  if(!r.files.length){box.textContent="（这个目录还没有文件）";return;}
  box.innerHTML="";
  r.files.forEach(f=>{
    const row=document.createElement("div");row.className="row";row.style.marginBottom="6px";row.style.flexWrap="wrap";
    row.innerHTML='<span style="flex:2;overflow:hidden;text-overflow:ellipsis;white-space:nowrap" title="'+f.name.replace(/"/g,"&quot;")+'">'+f.name.replace(/</g,"&lt;")+'</span>'+
      '<span class="tag ghost" style="flex:0 0 auto">'+upFmtSize(f.size)+' · '+f.mtime+'</span>'+
      '<button class="btn sm" type="button">复制地址</button>'+
      '<button class="btn d sm" type="button">删除</button>';
    row.querySelectorAll("button")[0].addEventListener("click",async()=>{await copyText(f.url);toast("地址已复制");});
    row.querySelectorAll("button")[1].addEventListener("click",async()=>{
      if(!confirm("删除 "+f.name+" ？正在使用它的位置会失效。"))return;
      const d=await fetch("/api/upload?subdir="+(UPLIST_DIR==="root"?"":UPLIST_DIR)+"&file="+encodeURIComponent(f.name),{method:"DELETE",headers:hd()}).then(x=>x.ok).catch(()=>false);
      if(d){toast("已删除");upListLoad();}else toast("删除失败",1);
    });
    box.appendChild(row);
  });
}
function uploadFile(){
  const c=UP_CATS.find(x=>(x.id==="root"?"":(x.id==="icons"?"icons":"media"))===UP_SUB&&(x.id!=="media"||UP_SUB==="media"));
  const f=$("#up-file").files[0];if(!f)return toast("先选择文件",1);
  const maxMB=(document.getElementById("up-file").getAttribute("accept")||"").includes(".exe")?95:8;
  if(f.size>maxMB*1024*1024)return toast("文件超过 "+maxMB+"MB 上限",1);
  const sub=UP_SUB; // media=界面图片/素材, icons=图标, 空=安装包根目录
  const reader=new FileReader();
  reader.onload=()=>{
    const base64=reader.result.split(",")[1];
    const fname=encodeURIComponent(f.name);
    fetch("/api/upload",{method:"POST",headers:hd(),body:JSON.stringify({subdir:sub,filename:f.name,dataBase64:base64})})
      .then(r=>{if(!guard(r))return failTip();return r.json()}).then(res=>{
        if(!res||!res.url)return;
        $("#up-result").innerHTML=`<div style="margin-top:8px"><div class="hint">上传成功（${(res.size/1024).toFixed(0)} KB），已自动复制地址。去对应板块粘贴即可：</div>${copyBox(res.url)}</div>`;
        $("#up-preview").innerHTML=`<img class="up-preview" src="${esc(res.url)}"><div class="hint" style="max-width:420px">复制该 URL 填入对应配置字段。</div>`;
        toast("上传成功");
      }).catch(()=>toast("上传失败: 网络异常",1));
  };
  reader.readAsDataURL(f);
}


/* ---- 站点设置 (site config: 插画位/作者/ICP) ---- */
const SLOTS=[['hero','首页 Hero'],['hw','硬件监控'],['sys','系统优化'],['tools','内置工具'],['music','音乐播放器'],['steam','Steam库'],['author_avatar','作者头像']];
const HOME_SECTIONS=[['hero','首屏 Hero'],['notice','公告'],['why','为什么选择'],['hw','实时硬件监控'],['sys','系统深度优化'],['tools','内置工具集'],['display','显示增强与游戏辅助'],['music','音乐播放器'],['steam','Steam 库管理'],['more','推荐第三方工具 / 更多功能'],['cta','立即体验'],['thanks','特别鸣谢']];
let SITE={};
// 社交链接: 可视化条目(平台名 + 网址), 不再让用户手写 JSON
const SITE_PLATFORMS=['B站','抖音','小红书','微博','YouTube','X (Twitter)','GitHub','GitCode','其他'];
function siteLinkRow(label,url){
  const d=document.createElement('div');d.className='row';d.style.marginBottom='6px';
  const opts=SITE_PLATFORMS.map(x=>'<option value="'+x+'"'+(x===label?' selected':'')+'>'+x+'</option>').join('');
  d.innerHTML='<select class="sl-l" style="max-width:150px">'+opts+'</select>'+
    '<input class="sl-u" placeholder="网址，如 https://space.bilibili.com/xxx" style="flex:2" value="">'+
    '<button class="btn d sm" type="button">删</button>';
  d.querySelector('.sl-u').value=url||'';
  d.querySelector('button').addEventListener('click',()=>d.remove());
  return d;
}
function siteLinkRender(list){
  const box=document.getElementById('site-links-list');if(!box)return;
  box.innerHTML='';
  (list||[]).forEach(it=>box.appendChild(siteLinkRow(it.label,it.url)));
  if(!(list||[]).length)box.innerHTML='<div class="hint" id="sl-empty">（暂无，可点下面按钮添加）</div>';
}
function siteLinkAdd(){const e=document.getElementById('sl-empty');if(e)e.remove();document.getElementById('site-links-list').appendChild(siteLinkRow('B站',''));}
function siteLinkCollect(){
  const out=[];
  document.querySelectorAll('#site-links-list .row').forEach(r=>{
    const label=r.querySelector('.sl-l').value,url=r.querySelector('.sl-u').value.trim();
    if(url)out.push({label,url});
  });
  return out;
}
async function siteLoad(){
  SITE=await fetch('/api/config/site',{headers:hd()}).then(r=>{if(!guard(r))return {};return r.json()}).catch(()=>({}));
  const wrap=$('#site-slots');wrap.innerHTML='';
  SLOTS.forEach(([k,label])=>{
    const d=document.createElement('div');d.className='site-slot';
    const cur=SITE[k]||'';
    d.innerHTML='<div class="slot-head"><b>'+label+'</b><span class="tag ghost">'+k+'</span></div>'+
      '<div class="slot-body"><img class="up-preview" src="'+(cur||'')+'" '+(cur?'':'style=display:none')+' alt="">'+
      '<div style="flex:1"><input class="slot-url" data-k="'+k+'" value="'+cur+'" placeholder="https://box.lunath.top/downloads/media/xxx.webp" style="margin-bottom:8px">'+
      '<input type="file" class="slot-file" data-k="'+k+'" accept="image/*"></div></div>';
    wrap.appendChild(d);
    d.querySelector('.slot-file').addEventListener('change',async e=>{
      const f2=e.target.files[0];if(!f2)return;
      const b64=await new Promise((res,rej)=>{const r=new FileReader();r.onload=()=>res(r.result.split(',')[1]);r.onerror=rej;r.readAsDataURL(f2);});
      fetch('/api/upload',{method:'POST',headers:hd(),body:JSON.stringify({subdir:'media',filename:f2.name,dataBase64:b64})}).then(x=>{if(!guard(x))return failTip();return x.json()}).then(r=>{
        if(!r||!r.url)return;
        SITE[k]=r.url;d.querySelector('.slot-url').value=r.url;const im=d.querySelector('img');im.src=r.url;im.style.display='block';toast('已上传 '+f2.name);
      }).catch(()=>toast('上传失败: 网络异常',1));
    });
    d.querySelector('.slot-url').addEventListener('change',e=>{SITE[k]=e.target.value;const im=d.querySelector('img');if(SITE[k]){im.src=SITE[k];im.style.display='block';}else{im.style.display='none';}});
  });
  $('#site-home-bg').value=SITE.home_background_url||'';$('#site-start-bg').value=SITE.startup_background_url||''; [['site-home-bg-preview',SITE.home_background_url],['site-start-bg-preview',SITE.startup_background_url]].forEach(([id,u])=>{const im=document.getElementById(id);if(u){im.src=u;im.style.display='block';}});
  [['site-home-bg','site-home-bg-file','home_background_url'],['site-start-bg','site-start-bg-file','startup_background_url']].forEach(([inp,file,key])=>{document.getElementById(file).onchange=async e=>{const f=e.target.files[0];if(!f)return;const b64=await new Promise((res,rej)=>{const r=new FileReader();r.onload=()=>res(r.result.split(',')[1]);r.onerror=rej;r.readAsDataURL(f)});fetch('/api/upload',{method:'POST',headers:hd(),body:JSON.stringify({subdir:'media',filename:f.name,dataBase64:b64})}).then(x=>{if(!guard(x))return failTip();return x.json()}).then(r=>{if(!r||!r.url)return;SITE[key]=r.url;document.getElementById(inp).value=r.url;const pr=document.getElementById(inp+'-preview');if(pr){pr.src=r.url;pr.style.display='block';}toast('已上传 '+f.name)}).catch(()=>toast('上传失败: 网络异常',1))}});
  $('#site-an').value=SITE.author_name||'';$('#site-ar').value=SITE.author_role||'';$('#site-ad').value=SITE.author_desc||'';$('#site-icp').value=SITE.icp||'';
  bgRender();
  siteLinkRender(Array.isArray(SITE.author_links)?SITE.author_links:[]);
  // 把 home_sections 回写进 SITE, 否则「保存站点设置」会把板块勾选状态抹掉
  SITE.home_sections=Object.assign({}, SITE.home_sections||{});
  const hs=SITE.home_sections;
  const hsBox=$('#home-sections');
  if(hsBox){
    hsBox.innerHTML='';
    HOME_SECTIONS.forEach(([k,label])=>{
      const on=hs[k]!==false;
      const lab=document.createElement('label');
      lab.style.cssText='display:flex;gap:8px;align-items:center;padding:6px 2px';
      lab.innerHTML='<input type="checkbox" data-hs="'+k+'" '+(on?'checked':'')+'><span class="track"></span><span class="tx">'+label+'</span>';lab.className='sw';
      hsBox.appendChild(lab);
    });
  }
}
// ── 客户端全站壁纸：数组顺序就是轮播顺序，客户端每个页面都铺 ──────────
function bgArr(){ if(!Array.isArray(SITE.background_images)) SITE.background_images=[]; return SITE.background_images; }
function bgRender(){
  const box=$('#bg-list'); if(!box) return;
  const arr=bgArr(); box.innerHTML='';
  if(!arr.length){ box.innerHTML='<p class="sub" style="margin:4px 0">暂无壁纸，客户端会退回内置背景。</p>'; return; }
  arr.forEach((u,i)=>{
    const row=document.createElement('div'); row.className='row'; row.style.alignItems='center';
    row.innerHTML='<img class="bgt" alt="" style="width:96px;height:54px;object-fit:cover;border-radius:6px;flex:0 0 auto"><input class="bgu" placeholder="壁纸 URL"><input type="file" accept="image/*" class="bgf"><button class="btn d sm bgup" type="button">上移</button><button class="btn d sm bgdn" type="button">下移</button><button class="btn d sm bgdel" type="button">删除</button>';
    const img=row.querySelector('.bgt'), inp=row.querySelector('.bgu'), file=row.querySelector('.bgf');
    inp.value=u||''; if(u){ img.src=u; } else { img.style.display='none'; }
    inp.onchange=()=>{ arr[i]=inp.value.trim(); if(arr[i]){ img.src=arr[i]; img.style.display='block'; } else img.style.display='none'; };
    file.onchange=async e=>{const f=e.target.files[0];if(!f)return;const b64=await new Promise((res,rej)=>{const r=new FileReader();r.onload=()=>res(r.result.split(',')[1]);r.onerror=rej;r.readAsDataURL(f)});fetch('/api/upload',{method:'POST',headers:hd(),body:JSON.stringify({subdir:'media',filename:f.name,dataBase64:b64})}).then(x=>{if(!guard(x))return failTip();return x.json()}).then(r=>{if(!r||!r.url)return;arr[i]=r.url;inp.value=r.url;img.src=r.url;img.style.display='block';toast('已上传 '+f.name)}).catch(()=>toast('上传失败: 网络异常',1))};
    row.querySelector('.bgup').onclick=()=>{ if(i>0){ const t=arr[i-1]; arr[i-1]=arr[i]; arr[i]=t; bgRender(); } };
    row.querySelector('.bgdn').onclick=()=>{ if(i<arr.length-1){ const t=arr[i+1]; arr[i+1]=arr[i]; arr[i]=t; bgRender(); } };
    row.querySelector('.bgdel').onclick=()=>{ arr.splice(i,1); bgRender(); };
    box.appendChild(row);
  });
}
function bgAdd(){ bgArr().push(''); bgRender(); }
function clearBg(key,input,preview){SITE[key]='';document.getElementById(input).value='';const im=document.getElementById(preview);if(im)im.style.display='none';}
function siteSave(){
  SLOTS.forEach(function(kk){ if(SITE[kk[0]]===undefined) SITE[kk[0]]=''; });
  if(SITE.author_avatar===undefined)SITE.author_avatar='';
  SITE.home_background_url=$('#site-home-bg').value.trim();SITE.startup_background_url=$('#site-start-bg').value.trim();
  // 全站壁纸：丢掉空行并去重，避免客户端轮播到同一张
  SITE.background_images=Array.from(new Set(bgArr().map(s=>String(s||'').trim()).filter(Boolean)));
  SITE.author_name=$('#site-an').value.trim();SITE.author_role=$('#site-ar').value.trim();SITE.author_desc=$('#site-ad').value.trim();SITE.icp=$('#site-icp').value.trim();
  SITE.author_links=siteLinkCollect();
  // 板块勾选状态以界面为准一起带上, 避免只改作者信息却把板块设置清空
  const hsBox=$('#home-sections');
  if(hsBox&&hsBox.querySelector('input[data-hs]')){
    const hs={};
    hsBox.querySelectorAll('input[data-hs]').forEach(el=>{hs[el.dataset.hs]=el.checked;});
    SITE.home_sections=hs;
  }else if(SITE.home_sections===undefined){SITE.home_sections={}}
  fetch('/api/config/site',{method:'POST',headers:hd(),body:JSON.stringify(SITE)}).then(r=>{if(!guard(r))return failTip();toast('站点设置已保存');}).catch(()=>toast('保存失败: 网络异常',1));
}
function homeSecSave(){
  const hs={};
  document.querySelectorAll('#home-sections input[data-hs]').forEach(el=>{hs[el.dataset.hs]=el.checked;});
  SITE.home_sections=hs;
  fetch('/api/config/site',{method:'POST',headers:hd(),body:JSON.stringify(SITE)}).then(r=>{if(!guard(r))return failTip();toast('板块设置已保存');}).catch(()=>toast('保存失败: 网络异常',1));
}

/* ---- 赞助 (sponsors.json: 收款码 + 赞助者名单) ---- */
let SP={list:[]};
function spRow(name,amount){
  const row=document.createElement("div");row.className="row";row.style.marginBottom="6px";
  row.innerHTML='<input class="sp-n" placeholder="赞助者昵称" style="flex:2" value="">'+
    '<input class="sp-a" placeholder="金额，如 10元" style="max-width:140px" value="">'+
    '<button class="btn d sm" type="button">删</button>';
  row.querySelector(".sp-n").value=name||"";row.querySelector(".sp-a").value=amount||"";
  row.querySelector("button").addEventListener("click",()=>row.remove());
  return row;
}
async function spLoad(){
  const sec=$("#sec-sponsors");
  if(!sec.querySelector("#sp-wechat")){
    sec.innerHTML=`<div class="panel"><h3>收款码<span class=\"badge c\">客户端</span></h3>
      <p class="sub">上传后 App 赞助页自动同步显示（sponsors.json 的 wechat_qr / alipay_qr）。未上传时 App 回退到内置图。</p>
      <div class="grid2">
        <div><div class="hint">微信收款码</div><input id="sp-wechat" placeholder="图片 URL" style="margin:4px 0"><input type="file" id="sp-wechat-file" accept="image/*"><img class="up-preview" id="sp-wechat-img" style="display:none;margin-top:8px"></div>
        <div><div class="hint">支付宝收款码</div><input id="sp-alipay" placeholder="图片 URL" style="margin:4px 0"><input type="file" id="sp-alipay-file" accept="image/*"><img class="up-preview" id="sp-alipay-img" style="display:none;margin-top:8px"></div>
      </div>
      <button class="btn" style="margin-top:14px" onclick="spSave()">保存赞助配置</button></div>
      <div class="panel"><h3>赞助者名单<span class=\"badge c\">客户端</span></h3>
      <p class="sub">显示在 App 赞助页底部。金额写成「10元」「6.66元」即可，App 会自动累计总额。</p>
      <div id="sp-list"></div>
      <div class="row"><button class="btn g sm" type="button" onclick="spAdd()">添加赞助者</button></div></div>`;
    [["sp-wechat","sp-wechat-file","sp-wechat-img"],["sp-alipay","sp-alipay-file","sp-alipay-img"]].forEach(([inp,file,img])=>{
      document.getElementById(file).addEventListener("change",async e=>{
        const f=e.target.files[0];if(!f)return;
        const b64=await new Promise((res,rej)=>{const r=new FileReader();r.onload=()=>res(r.result.split(",")[1]);r.onerror=rej;r.readAsDataURL(f);});
        fetch("/api/upload",{method:"POST",headers:hd(),body:JSON.stringify({subdir:"media",filename:f.name,dataBase64:b64})}).then(x=>{if(!guard(x))return failTip();return x.json()}).then(r=>{
          if(!r||!r.url)return;
          document.getElementById(inp).value=r.url;const im=document.getElementById(img);im.src=r.url;im.style.display="block";toast("已上传 "+f.name);
        }).catch(()=>toast("上传失败: 网络异常",1));
      });
    });
  }
  const j=await fetch("/api/config/sponsors",{headers:hd()}).then(r=>{if(!guard(r))return null;return r.json()}).catch(()=>null);
  SP=j&&typeof j==="object"?j:{list:[]};
  const set=(id,v)=>{const e=document.getElementById(id);if(e)e.value=v||"";};
  set("sp-wechat",SP.wechat_qr);set("sp-alipay",SP.alipay_qr);
  [["sp-wechat-img",SP.wechat_qr],["sp-alipay-img",SP.alipay_qr]].forEach(([id,v])=>{const im=document.getElementById(id);if(im&&v){im.src=v;im.style.display="block";}});
  const box=document.getElementById("sp-list");box.innerHTML="";
  (SP.list||[]).forEach(it=>box.appendChild(spRow(it.name,it.amount)));
  if(!(SP.list||[]).length)box.innerHTML='<div class="hint" id="sp-empty">(暂无赞助者)</div>';
}
function spAdd(){const empty=document.getElementById("sp-empty");if(empty)empty.remove();document.getElementById("sp-list").appendChild(spRow("",""))}
function spSave(){
  const list=[];
  document.querySelectorAll("#sp-list .row").forEach(r=>{
    const name=r.querySelector(".sp-n").value.trim(),amount=r.querySelector(".sp-a").value.trim();
    if(name)list.push({name,amount});
  });
  const j={update_time:new Date().toISOString().slice(0,10),
    wechat_qr:document.getElementById("sp-wechat").value.trim(),
    alipay_qr:document.getElementById("sp-alipay").value.trim(),list};
  fetch("/api/config/sponsors",{method:"POST",headers:hd(),body:JSON.stringify(j)}).then(r=>{if(!guard(r))return failTip();toast("赞助配置已保存");}).catch(()=>toast("保存失败: 网络异常",1));
}

/* ---- 公告 (notice.json: App 公告弹窗/公告卡) ---- */
function ntRow(it){
  const row=document.createElement("div");row.className="panel";row.style.marginBottom="10px";
  row.innerHTML='<div class="row"><input class="nt-t" placeholder="公告标题" style="flex:2" value="">'+
    '<input class="nt-d" placeholder="时间，如 2026-09-28 12:00:00" style="max-width:220px" value="">'+
    '<label class="sw" style="white-space:nowrap"><input type="checkbox" class="nt-i"><span class="track"></span><span class="tx">重要（启动弹窗）</span></label>'+
    '<button class="btn d sm" type="button">删</button></div>'+
    '<textarea class="nt-c" style="min-height:70px" placeholder="公告内容"></textarea>';
  row.querySelector(".nt-t").value=(it&&it.title)||"";
  row.querySelector(".nt-c").value=(it&&it.content)||"";
  row.querySelector(".nt-d").value=(it&&it.create_time)||"";
  row.querySelector(".nt-i").checked=!!(it&&it.important);
  row.querySelector("button").addEventListener("click",()=>row.remove());
  return row;
}
async function ntLoad(){
  const sec=$("#sec-notice");
  if(!sec.querySelector("#nt-list")){
    sec.innerHTML=`<div class="panel"><h3>公告<span class=\"badge c\">客户端</span><span class=\"badge w\">官网</span></h3>
      <p class="sub">App 从 /config/notice.json 拉取。勾选「重要」的公告会在启动时弹窗提醒，其余显示在公告卡片中。</p>
      <div id="nt-list"></div>
      <div class="row" style="margin-top:10px"><button class="btn g sm" type="button" onclick="ntAdd()">添加公告</button>
        <button class="btn" type="button" onclick="ntSave()">保存公告</button></div></div>`;
  }
  const j=await fetch("/api/config/notice",{headers:hd()}).then(r=>{if(!guard(r))return null;return r.json()}).catch(()=>null);
  const list=(j&&j.announce_list)||[];
  const box=document.getElementById("nt-list");box.innerHTML="";
  list.forEach(it=>box.appendChild(ntRow(it)));
  if(!list.length)box.innerHTML='<div class="hint" id="nt-empty">(暂无公告)</div>';
}
function ntAdd(){const e=document.getElementById("nt-empty");if(e)e.remove();const now=new Date();const pad=n=>String(n).padStart(2,"0");
  document.getElementById("nt-list").appendChild(ntRow({title:"",content:"",important:false,create_time:now.getFullYear()+"-"+pad(now.getMonth()+1)+"-"+pad(now.getDate())+" "+pad(now.getHours())+":"+pad(now.getMinutes())+":"+pad(now.getSeconds())}));}
function ntSave(){
  const announce_list=[];
  document.querySelectorAll("#nt-list .panel").forEach(r=>{
    const title=r.querySelector(".nt-t").value.trim();
    if(!title)return;
    announce_list.push({title,content:r.querySelector(".nt-c").value.trim(),important:r.querySelector(".nt-i").checked,create_time:r.querySelector(".nt-d").value.trim()});
  });
  const j={version:1,update_time:new Date().toISOString().slice(0,10),announce_list};
  fetch("/api/config/notice",{method:"POST",headers:hd(),body:JSON.stringify(j)}).then(r=>{if(!guard(r))return failTip();toast("公告已保存");}).catch(()=>toast("保存失败: 网络异常",1));
}

/* ---- 官方推荐 (recommendations.json: App 工具页「官方推荐」板块) ---- */
function rcRow(it){
  const row=document.createElement("div");row.className="row";row.style.marginBottom="6px";
  row.innerHTML='<input class="rc-n" placeholder="名称" style="max-width:150px" value="">'+
    '<input class="rc-d" placeholder="简介" style="flex:2" value="">'+
    '<input class="rc-i" list="rc-icon-opts" placeholder="图标：点右侧选，或填图片URL" style="max-width:180px" value="">'+
    '<input class="rc-u" placeholder="跳转链接 https://" style="flex:2" value="">'+
    '<button class="btn d sm" type="button">删</button>';
  row.querySelector(".rc-n").value=(it&&it.name)||"";
  row.querySelector(".rc-d").value=(it&&it.desc)||"";
  row.querySelector(".rc-i").value=(it&&it.icon)||"";
  row.querySelector(".rc-u").value=(it&&it.url)||"";
  row.querySelector("button").addEventListener("click",()=>row.remove());
  return row;
}
const RC_BUILTIN_ICONS=["watt-toolkit","pyisland","tuba","mctier","sjmcl","axolotl","ddegame","huorong","steam","epic-games","nvidia-app","pcl2","obs","wallpaper","tiez","mr","deepseek","lingtab","lx","gamepp","sdx","mouse-idle"];
async function rcIconOpts(){
  let uploaded=[];
  try{
    const r=await fetch("/api/uploads/list?subdir=icons",{headers:hd()}).then(x=>{if(!guard(x))return null;return x.json()}).catch(()=>null);
    if(r&&Array.isArray(r.files))uploaded=r.files.map(f=>({v:f.url,l:f.name}));
  }catch(e){}
  const dat=document.createElement("datalist");dat.id="rc-icon-opts";
  dat.innerHTML=RC_BUILTIN_ICONS.map(id=>'<option value="'+id+'">内置图标</option>').join("")+
    uploaded.map(f=>'<option value="'+f.v+'">'+f.l.replace(/<[^>]*>/g,"")+'</option>').join("");
  const old=document.getElementById("rc-icon-opts");if(old)old.remove();
  document.body.appendChild(dat);
}
async function rcLoad(){
  const sec=$("#sec-recommendations");
  if(!sec.querySelector("#rc-list")){
    sec.innerHTML=`<div class="panel"><h3>官方推荐<span class=\"badge c\">客户端</span></h3>
      <p class="sub">客户端工具页「官方推荐」板块。图标一栏点击输入框即可从列表选：内置图标名或「图片与文件」传到 icons 目录的图片，也可以直接填图片 URL；留空显示默认图标。保存后 App 下次打开生效。</p>
      <div id="rc-list"></div>
      <div class="row" style="margin-top:10px"><button class="btn g sm" type="button" onclick="rcAdd()">添加推荐</button>
        <button class="btn" type="button" onclick="rcSave()">保存官方推荐</button></div></div>`;
  }
  const j=await fetch("/api/config/recommendations",{headers:hd()}).then(r=>{if(!guard(r))return null;return r.json()}).catch(()=>null);
  rcIconOpts();
  const list=(j&&j.items)||[];
  const box=document.getElementById("rc-list");box.innerHTML="";
  list.forEach(it=>box.appendChild(rcRow(it)));
  if(!list.length)box.innerHTML='<div class="hint" id="rc-empty">(暂无推荐)</div>';
}
function rcAdd(){const e=document.getElementById("rc-empty");if(e)e.remove();document.getElementById("rc-list").appendChild(rcRow({}));}
function rcSave(){
  const items=[];
  document.querySelectorAll("#rc-list .row").forEach(r=>{
    const name=r.querySelector(".rc-n").value.trim(),url=r.querySelector(".rc-u").value.trim();
    if(!name||!url)return;
    items.push({name,desc:r.querySelector(".rc-d").value.trim(),icon:r.querySelector(".rc-i").value.trim(),url});
  });
  const j={update_time:new Date().toISOString().slice(0,10),items};
  fetch("/api/config/recommendations",{method:"POST",headers:hd(),body:JSON.stringify(j)}).then(r=>{if(!guard(r))return failTip();toast("官方推荐已保存");}).catch(()=>toast("保存失败: 网络异常",1));
}

/* ---- 全站体检: 一键检查对外页面与配置里的链接是否可用 ---- */
const HC_PAGES=[
  ["/","官网首页"],["/docs.html","使用文档"],["/changelog.html","更新日志"],
  ["/download.html","下载页"],["/author.html","作者页"],["/feedback/","问题反馈"],
  ["/love","心境互动页"],["/admin","管理端"],["/favicon.ico","站点图标"]
];
const HC_CONFIGS=["site","downloads","changelog","notice","qq_groups","ads","thanks","sponsors","contributors","peripheral_drivers","community_tools","recommendations"];
let HC_BUSY=false;
async function healthCheck(){
  if(HC_BUSY){toast("体检进行中，请稍候",1);return}
  HC_BUSY=true;
  const sec=$("#sec-health");
  sec.innerHTML='<div class="panel"><h3>全站体检</h3><p class="sub">检查中…请稍候</p></div>';
  const rows=[];
  // A. 公开页面
  for(const [u,name] of HC_PAGES){
    try{
      const r=await fetch(u,{method:"GET",cache:"no-store"});
      rows.push({g:"页面",name,u,ok:r.ok,info:r.status});
    }catch(e){rows.push({g:"页面",name,u,ok:false,info:"不可达"})}
  }
  // B. App 配置接口
  for(const c of HC_CONFIGS){
    try{
      const r=await fetch("/config/"+c+".json",{cache:"no-store"});
      let note="";
      if(r.ok){const j=await r.json().catch(()=>null);note=j?(Array.isArray(j)?j.length+" 项":"正常"):"内容为空"}
      rows.push({g:"配置",name:c+".json",u:"/config/"+c+".json",ok:r.ok,info:r.ok?note:r.status});
    }catch(e){rows.push({g:"配置",name:c+".json",u:"/config/"+c+".json",ok:false,info:"不可达"})}
  }
  // C. 配置里引用的图片与链接
  const links=[];
  try{
    const dl=await fetch("/api/config/downloads",{headers:hd()}).then(r=>r.ok?r.json():null);
    if(dl){
      if(dl.exe_url)links.push(["安装包",dl.exe_url]);
      if(dl.zip_url)links.push(["源码包",dl.zip_url]);
      (dl.repos||[]).forEach((x,i)=>{if(x.url)links.push(["仓库"+(i+1),x.url])});
    }
  }catch(e){}
  try{
    const site=await fetch("/api/config/site",{headers:hd()}).then(r=>r.ok?r.json():null);
    if(site){
      Object.keys(site).forEach(k=>{
        const v=site[k];
        if(typeof v==="string"&&/^https?:\/\//.test(v))links.push(["插画位 "+k,v]);
      });
    }
  }catch(e){}
  try{
    const cl=await fetch("/config/changelog.json",{cache:"no-store"}).then(r=>r.ok?r.json():[]);
    (cl||[]).slice(0,3).forEach(e=>{if(e.asset&&e.asset.url)links.push(["更新日志 "+e.version,e.asset.url])});
  }catch(e){}
  for(const [name,u] of links){
    const same=u.indexOf("https://box.lunath.top")===0;
    try{
      const r=await fetch(u,{method:"GET",mode:same?"cors":"no-cors",cache:"no-store"});
      rows.push({g:"链接",name:u.replace(/^https?:[/][/]/,""),u,ok:same?r.status<400:true,info:same?r.status:"可达(跨域)"});
    }catch(e){rows.push({g:"链接",name,ok:false,info:"不可达",u})}
  }
  HC_BUSY=false;
  hcRender(rows);
}
function hcRender(rows){
  const bad=rows.filter(r=>!r.ok);
  const okCount=rows.length-bad.length;
  const groups=["页面","配置","链接"];
  let html='<div class="panel"><div class="hd" style="display:flex;justify-content:space-between;align-items:center;gap:10px">'+
    '<div><h3 style="margin:0">全站体检</h3><p class="sub" style="margin:4px 0 0">共检查 '+rows.length+' 项，正常 '+okCount+' 项'+(bad.length?('，异常 <b style="color:var(--bad)">'+bad.length+'</b> 项'):"，全部正常")+'</p></div>'+
    '<button class="btn" type="button" onclick="healthCheck()">重新体检</button></div><div style="height:14px"></div>';
  groups.forEach(g=>{
    const sub=rows.filter(r=>r.g===g);
    if(!sub.length)return;
    html+='<h3 style="margin-top:10px">'+g+' <span class="tag ghost">'+sub.length+'</span></h3><div style="height:6px"></div><table><thead><tr><th style="width:60px">状态</th><th>项目</th><th style="width:110px">结果</th></tr></thead><tbody>';
    sub.forEach(r=>{
      html+='<tr><td>'+(r.ok?'<span style="color:var(--acc)">正常</span>':'<span style="color:var(--bad)">异常</span>')+'</td><td class="nolink">'+esc(r.name)+'</td><td>'+esc(String(r.info))+'</td></tr>';
    });
    html+='</tbody></table>';
  });
  html+='<div class="savebar"><span class="st">异常项通常是图片没传、链接写错或对应页面还没发布。</span></div></div>';
  $("#sec-health").innerHTML=html;
}

/* ---- 心境心声墙 (mood_posts.json: 官网与客户端共用的留言墙) ---- */
const MOOD_COLORS={"平静":"#5b9ea0","喜悦":"#c9a84c","感慨":"#9b72a0","忧愁":"#6a84a8","迷茫":"#a08060","释然":"#7fa06a"};
let MOODLIST=[],MOODFILTER="all";
function mdTime(iso){
  try{const d=new Date(iso),n=new Date(),df=(n-d)/1000;
    if(df<60)return"刚刚";if(df<3600)return Math.floor(df/60)+" 分钟前";
    if(df<86400)return Math.floor(df/3600)+" 小时前";
    return d.getMonth()+1+" 月 "+d.getDate()+" 日";
  }catch(e){return"";}
}
async function mdLoad(){
  const sec=$("#sec-mood");
  if(!sec.querySelector("#md-list")){
    sec.innerHTML=`<div class="panel"><h3>心境心声墙 <span class="badge c">客户端</span><span class="badge w">官网</span></h3>
      <p class="sub">客户端「心境」窗口与官网心境页共用这面留言墙。访客可匿名投递，这里可以隐藏或删除不当内容；隐藏后前台不再显示但保留记录。</p>
      <div class="moods" id="md-filter"></div>
      <div id="md-list"></div></div>`;
    const f=document.getElementById("md-filter");
    ["all"].concat(Object.keys(MOOD_COLORS)).forEach(m=>{
      const b=document.createElement("button");b.className="moodchip"+(m==="all"?" on":"");b.textContent=m==="all"?"全部":m;
      b.addEventListener("click",()=>{MOODFILTER=m;[...f.children].forEach(x=>x.classList.remove("on"));b.classList.add("on");mdRender();});
      f.appendChild(b);
    });
  }
  const list=await fetch("/api/mood/all",{headers:hd()}).then(r=>{if(!guard(r))return null;return r.json()}).catch(()=>null);
  if(list===null)return failTip();
  MOODLIST=Array.isArray(list)?list:[];
  mdRender();
}
function mdRender(){
  const box=document.getElementById("md-list");if(!box)return;
  const filtered=MOODFILTER==="all"?MOODLIST:MOODLIST.filter(x=>x.mood===MOODFILTER);
  document.querySelectorAll("#md-filter .moodchip").forEach(x=>{});
  if(!filtered.length){box.innerHTML='<div class="empty">'+(MOODLIST.length?"这种心情下还没有留言":"还没有人投递心声")+'</div>';return;}
  box.innerHTML=filtered.map(x=>{
    const c=MOOD_COLORS[x.mood]||"#999";
    return `<div class="wm-item${x.hidden?" wm-hidden":""}">
      <div class="meta">
        <div class="l1"><b>${esc(x.name)}</b>
          <span class="wm-mood" style="color:${c};background:${c}1f">${esc(x.mood)}</span>
          <span class="wm-time">${esc(mdTime(x.time))}</span>
          ${x.hidden?'<span class="wm-time">（已隐藏）</span>':""}</div>
        <div class="txt">${esc(x.text)}</div></div>
      <div style="display:flex;flex-direction:column;gap:6px;flex:0 0 auto">
        <button class="btn g sm" onclick="mdHide(${x.id},${!x.hidden})">${x.hidden?"显示":"隐藏"}</button>
        <button class="btn d sm" onclick="mdDel(${x.id})">删除</button></div>
    </div>`;
  }).join("");
}
async function mdHide(id,toHidden){
  const r=await fetch("/api/mood/hide",{method:"POST",headers:hd(),body:JSON.stringify({id,hidden:toHidden})})
    .catch(()=>null);
  if(!r||!guard(r))return failTip();
  const hit=MOODLIST.find(x=>x.id===id);if(hit)hit.hidden=toHidden;
  mdRender();toast(toHidden?"已隐藏":"已恢复显示");
}
async function mdDel(id){
  if(!confirm("彻底删除这条心声？不可恢复。"))return;
  const r=await fetch("/api/mood/"+id,{method:"DELETE",headers:hd()}).catch(()=>null);
  if(!r||!guard(r))return failTip();
  MOODLIST=MOODLIST.filter(x=>x.id!==id);
  mdRender();toast("已删除");
}

/* ---- 用户反馈 (feedback.json: 官网反馈表单 + App 反馈入口) ---- */
let FB=[];
function fbEsc(s){return String(s==null?"":s).replace(/[&<>"]/g,ch=>({"&":"&amp;","<":"&lt;",">":"&gt;",'"':"&quot;"}[ch]));}
function fbStatText(s){return s==="done"?"已处理":s==="read"?"已读":"未读";}
async function fbLoad(){
  const sec=$("#sec-feedback");
  if(!sec.querySelector("#fb-list")){
    sec.innerHTML=`<div class="panel"><h3>用户反馈<span class=\"badge c\">客户端</span><span class=\"badge w\">官网</span></h3>
      <p class="sub">来自官网「问题反馈」页与应用内反馈入口的提交。可标记已读/已处理，或直接删除。反馈内容默认不会展示给其他用户。</p>
      <div class="row" style="margin-bottom:10px">
        <select id="fb-filter" style="max-width:180px"><option value="all">全部</option><option value="new">未读</option><option value="read">已读</option><option value="done">已处理</option></select>
        <button class="btn g sm" type="button" onclick="fbLoad()">刷新</button>
      </div>
      <div id="fb-list"></div></div>`;
      const sel=document.getElementById("fb-filter");
      if(sel)sel.addEventListener("change",fbRender);
  }
  FB=await fetch("/api/feedback",{headers:hd()}).then(r=>{if(!guard(r))return [];return r.json()}).catch(()=>[]);
  fbRender();
}
function fbRender(){
  const box=document.getElementById("fb-list");
  if(!box)return;
  const sel=document.getElementById("fb-filter");
  const want=sel?sel.value:"all";
  const list=(FB||[]).filter(f=>want==="all"||f.status===want);
  if(!list.length){box.innerHTML='<div class="hint">(暂无反馈)</div>';return;}
  box.innerHTML=list.map(f=>{
    const badge=f.status==="done"?'<span class="tag">已处理</span>':f.status==="read"?'<span class="tag ghost">已读</span>':'<span class="tag">未读</span>';
    const contact=f.contact?'<div class="hint">联系方式：'+fbEsc(f.contact)+'</div>':'';
    const ver=f.version?'<span class="hint"> · 版本 '+fbEsc(f.version)+'</span>':'';
    return `<div class="panel" style="margin-bottom:10px">
      <div class="row" style="align-items:center"><b style="flex:2">#${f.id} ${fbEsc(f.title)}</b>${badge}
        <span class="hint">${fbEsc(f.type||"其他")}${ver} · ${fbEsc(f.created_at||"")}</span></div>
      <div style="white-space:pre-line;margin:8px 0;color:var(--tx)">${fbEsc(f.content)}</div>
      ${contact}
      <div class="row" style="margin-top:10px">
        <button class="btn g sm" type="button" onclick="fbMark(${f.id},'read')">标记已读</button>
        <button class="btn g sm" type="button" onclick="fbMark(${f.id},'done')">标记已处理</button>
        <button class="btn d sm" type="button" onclick="fbDel(${f.id})">删除</button>
      </div></div>`;
  }).join("");
}
function fbMark(id,status){
  fetch("/api/feedback/"+id+"/status",{method:"POST",headers:hd(),body:JSON.stringify({status})})
    .then(r=>{if(!guard(r))return failTip();const hit=FB.find(f=>Number(f.id)===id);if(hit)hit.status=status;fbRender();toast("已更新 #"+id);})
    .catch(()=>toast("操作失败: 网络异常",1));
}
function fbDel(id){
  if(!confirm("确定删除反馈 #"+id+" ？"))return;
  fetch("/api/feedback/"+id,{method:"DELETE",headers:hd()})
    .then(r=>{if(!guard(r))return failTip();FB=FB.filter(f=>Number(f.id)!==id);fbRender();toast("已删除 #"+id);})
    .catch(()=>toast("删除失败: 网络异常",1));
}

function loadAll(){
  ["ads","qq_groups","thanks","contributors","peripheral_drivers","community_tools"].forEach(n=>cfgLoad(n));
  cgLoad();loLoad();siteLoad();dlCfgLoad();spLoad();ntLoad();rcLoad();fbLoad();
}
function switchTab(t){
  document.querySelectorAll(".section").forEach(s=>s.classList.remove("on"));
  document.querySelectorAll(".side a").forEach(a=>a.classList.toggle("on",a.dataset.t===t));
  t.split(",").forEach(name=>{
    const el=$("#sec-"+name); if(el)el.classList.add("on");
  });
  if(t.includes("health")&&!$("#sec-health").innerHTML.trim())healthCheck();
  if(t.includes("loadouts"))loLoad();if(t.includes("changelog"))cgLoad();if(t.includes("sponsors"))spLoad();if(t.includes("notice"))ntLoad();if(t.includes("recommendations"))rcLoad();if(t.includes("uploads"))upListLoad();if(t.includes("feedback"))fbLoad();if(t.includes("mood"))mdLoad();
}
document.querySelectorAll(".side a").forEach(a=>a.addEventListener("click",()=>switchTab(a.dataset.t)));
upRenderCats();upPick(0);
if(KEY())enter();
