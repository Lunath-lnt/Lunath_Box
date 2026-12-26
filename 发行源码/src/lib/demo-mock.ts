/**
 * 演示模式 IPC 层（官网在线体验专用构建）。
 *
 * 纯浏览器环境（无 __TAURI_INTERNALS__）下由 main.tsx 启用。
 * 原则：
 * - 只读查询返回一套固定的"顶配演示机"数据（i9-14900K / RTX 4090 / 64GB DDR5），
 *   数值带轻微随机波动，看起来是活的；
 * - 一切会改系统/发网络请求/读真实磁盘的操作一律拦截，
 *   不会执行真实修改；未显式配置的命令交由 mock 层报错，避免静默空壳；
 * - 主题、界面风格、准星预览、设置开关等纯前端能力原样可用。
 */

import { IS_DEMO_BUILD } from "@/lib/build-flags";
import { APP_VERSION } from "@/lib/app-version";
import bundledLatestChangelog from "@/lib/changelog-14.4.0";

/**
 * ─── 演示站同源数据拉取 ────────────────────────────────────────────────
 *
 * 演示站是纯静态托管（https://box.lunath.cn/demo/），没有后端进程。
 * 但公告、官方推荐、赞助码这些"随官方变"的内容，演示站应该和官网/客户端看到的一致，
 * 否则官网访客点进在线体验，看到的是一份写死的演示公告，与真实公告对不上。
 *
 * 做法：同源相对路径直接 fetch 站点根的 /config/*.json。
 *   - 用绝对路径 "/config/notice.json"：它落在站点根，与演示站的 /demo/ 前缀无关，
 *     不会被 base 改写，也不会被 nginx 的 /demo/ try_files 兜底成 index.html；
 *     实测 https://box.lunath.cn/config/notice.json 直接返回 JSON。
 *   - 不能用 "../config/notice.json"：浏览器会把 ../ 折叠掉，
 *     最终请求仍是 /demo/config/notice.json，而那条路径被 try_files 回退成 index.html，
 *     返回 200 + HTML，解析 JSON 必然失败。
 *   - 全程同源，不跨域，因此不会触发 CORS 预检，也不会在控制台刷红字。
 *
 * 拉不到（离线 / 服务器没配 / 结构不对）时一律回退内置演示数据，
 * 界面不出现任何报错，来源行说明走的是内置内容。
 */

/** 演示站里"官方配置"的同源绝对路径（站点根，不带 /demo 前缀） */
const DEMO_CONFIG_BASE = "/config";

/** 演示站同源请求超时（毫秒）：宁可回退内置，也不要把启动屏卡住 */
const DEMO_FETCH_TIMEOUT_MS = 5000;

/** 同源拉到的官方数据缓存（会话内有效，避免每个页面各拉一次） */
interface DemoRemoteCache<T> {
  at: number;
  data: T;
}

const demoRemoteCache = new Map<string, DemoRemoteCache<unknown>>();

/** 演示公告结构（与官网 /config/notice.json 一致） */
export interface DemoAnnouncement {
  title: string;
  content: string;
  important: boolean;
  create_time: string;
}

/** 演示官方推荐条目（与官网 /config/recommendations.json 一致） */
export interface DemoRecommendation {
  name: string;
  desc: string;
  icon: string;
  url: string;
  cat?: string;
}

/** 演示赞助配置（与官网 /config/sponsors.json 一致） */
export interface DemoSponsors {
  update_time: string;
  list: Array<{ name: string; amount: string }>;
  wechat_qr?: string;
  alipay_qr?: string;
}

/**
 * 同源拉一个官方配置 JSON（演示站专用）。
 *
 * 只认 200 + 可解析的 JSON；其余一律当作"拉不到"（返回 null），
 * 由调用方回退内置演示数据。错误细节只进 console.debug，界面不显示。
 *
 * 60 秒会话缓存：公告弹窗、公告卡片、工具页的官方推荐会各拉一次，
 * 不缓存就是对同一个 JSON 打三次请求。
 */
export async function fetchDemoJson<T>(file: string, init?: RequestInit): Promise<T | null> {
  const cached = demoRemoteCache.get(file) as DemoRemoteCache<T> | undefined;
  if (cached && Date.now() - cached.at < 60_000) return cached.data;

  const url = DEMO_CONFIG_BASE + "/" + file;
  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), DEMO_FETCH_TIMEOUT_MS);
  try {
    const res = await fetch(url, { ...init, signal: controller.signal, cache: "no-store" });
    if (!res.ok) {
      console.debug("[demo] 同源配置拉取失败:", url, "HTTP", res.status);
      return null;
    }
    const data = (await res.json()) as T;
    demoRemoteCache.set(file, { at: Date.now(), data });
    return data;
  } catch (e) {
    // 原始错误（DNS / 离线 / 解析失败）只进控制台，界面文案保持友好
    console.debug("[demo] 同源配置拉取失败:", url, e);
    return null;
  } finally {
    clearTimeout(timer);
  }
}

/**
 * 演示模式判定：构建期标志（VITE_DEMO_BUILD）。
 * 不能用 "__TAURI_INTERNALS__" 探测 —— @tauri-apps/api/mocks 的 mockWindows()
 * 会先注入该全局量，运行时探测在 mock 后永远为 false。
 */
export function isDemoMode(): boolean {
  return IS_DEMO_BUILD;
}

/** 顶配演示机静态数据 */
export const DEMO_MACHINE = {
  cpu: {
    name: "Intel Core i9-14900K",
    manufacturer: "Intel",
    cores: 24,
    threads: 32,
    max_clock_speed: 6000,
    l2_cache_size: 32768,
    l3_cache_size: 36864,
    architecture: "x86_64",
    socket: "LGA1700",
    processor_id: "BFEBFBFF000B0671",
    family: 190,
    stepping: "1",
    revision: "",
  },
  gpu: {
    name: "NVIDIA GeForce RTX 4090",
    vendor: "NVIDIA",
    memory_gb: 24,
    driver_version: "566.36",
    video_processor: "AD102 - Ada Lovelace",
    adapter_compatibility: "WDDM 3.1",
    driver_date: "2026-10-18",
    installed_drivers: "566.36",
    // 与上面 monitor 的 240Hz 保持一致，避免同一屏出现两个刷新率
    video_mode: "3840 x 2160 x 4K, 240Hz HDR",
    resolution_width: 3840,
    resolution_height: 2160,
    refresh_rate: 240,
    device_id: "PCI\\VEN_10DE&DEV_2684",
    pnp_device_id: "PCI\\VEN_10DE&DEV_2684&SUBSYS_40801234",
    status: "OK",
    inf_filename: "nv_dispi.inf",
    video_architecture: "Longhorn",
    video_memory_type: "GDDR6X",
  },
  motherboard: {
    product: "ROG MAXIMUS Z790 HERO",
    manufacturer: "ASUS",
    bios_vendor: "American Megatrends",
    bios_version: "1803",
    bios_release_date: "2026-08-12",
    system_manufacturer: "ASUS",
    system_model: "ROG Strix GT-AX6000 Build",
    system_type: "x64-based PC",
    chassis_type: "3",
    serial_number: "DEMO-SN-0001",
    version: "Rev 1.xx",
  },
  memory: [
    // v13.2.1：原来后两条写 16GB 却挂着 24GB 的料号（F5-6400J3239G24G），
    //   而且 24+16 混插在 DDR5 上根本跑不到 6400 —— 改为四槽同型号 4×24GB = 96GB。
    { manufacturer: "G.Skill", part_number: "F5-6400J3239G24G", capacity_gb: 24, speed_mhz: 6400, bank_label: "BANK0", memory_type: "DDR5", form_factor: "DIMM", configured_clock_speed: 6400, data_width: 64 },
    { manufacturer: "G.Skill", part_number: "F5-6400J3239G24G", capacity_gb: 24, speed_mhz: 6400, bank_label: "BANK1", memory_type: "DDR5", form_factor: "DIMM", configured_clock_speed: 6400, data_width: 64 },
    { manufacturer: "G.Skill", part_number: "F5-6400J3239G24G", capacity_gb: 24, speed_mhz: 6400, bank_label: "BANK2", memory_type: "DDR5", form_factor: "DIMM", configured_clock_speed: 6400, data_width: 64 },
    { manufacturer: "G.Skill", part_number: "F5-6400J3239G24G", capacity_gb: 24, speed_mhz: 6400, bank_label: "BANK3", memory_type: "DDR5", form_factor: "DIMM", configured_clock_speed: 6400, data_width: 64 },
  ],
  disk: [
    { model: "Samsung SSD 990 PRO 2TB", size_gb: 1863, interface_type: "NVMe PCIe 4.0 x4", serial_number: "DEMO-990PRO" },
    { model: "WDC WD_BLACK SN850X 1TB", size_gb: 932, interface_type: "NVMe PCIe 4.0 x4", serial_number: "DEMO-SN850X" },
  ],
  network_card: [
    { name: "Intel(R) Wi-Fi 7 BE200", manufacturer: "Intel", adapter_type: "Wireless", mac_address: "A8-A2-11-00-00-01", speed_mbps: 5760, connection_name: "WLAN", index: 1 },
    { name: "Realtek RTL8125 2.5G", manufacturer: "Realtek", adapter_type: "Ethernet", mac_address: "B0-B2-22-00-00-02", speed_mbps: 2500, connection_name: "以太网", index: 2 },
  ],
  monitor: {
    // v13.2.1：原来写的是 PG27AQDM + 3840×2160 + 240Hz —— 那台是 27 寸 1440p 240Hz，
    //   参数对不上；换成同为 QD-OLED 的 32 寸 4K 240Hz 型号 PG32UCDM，与下面 GPU 的显示模式一致。
    name: "ROG Swift OLED PG32UCDM", manufacturer: "ASUS",
    screen_width: 3840, screen_height: 2160, refresh_rate: 240,
    diagonal_inches: 32, is_primary: true, status: "OK",
  },
};

/** 演示体检结论：所有体检板块共用，字段与 Rust Verdict 对齐 */
const DEMO_VERDICT = {
  level: "ok",
  summary: "演示模式：各项均为演示数据。",
  advice: "完整体检请安装客户端运行。",
  actionable: false,
};

/** 演示监控采样：监控中心读 snap.sample.xxx，字段缺一个就渲染成空 */
const DEMO_MONITOR_SAMPLE = {
  t: Date.now(),
  cpu: 23,
  memPct: 42,
  cpuTemp: 48,
  gpuTemp: 45,
  gpuUsage: 12,
  cpuFan: 1180,
  gpuFan: 980,
  ssdTemp: 41,
  cpuPower: 65,
  gpuPower: 126,
  netDown: 1200,
  netUp: 340,
  diskRead: 2200,
  diskWrite: 860,
  tcpRetrans: 0,
  ipDiscards: 0,
};

/** 演示模式保留一段真实形状的 30 分钟历史，让 Aurora 健康时间线不是永久空态。 */
function demoMonitorHistory() {
  const now = Date.now();
  const count = 60;
  return Array.from({ length: count }, (_, index) => {
    const wave = Math.sin(index / 5) * 3;
    const recovering = index < 24;
    const cpu = Math.max(18, Math.min(96, recovering ? 84 + wave * 1.5 : 54 + wave));
    const cpuTemp = Math.max(46, Math.min(88, recovering ? 81 + wave * 0.5 : 63 + wave));
    const gpuUsage = Math.max(12, Math.min(94, 42 + Math.cos(index / 7) * 18));
    const gpuTemp = Math.max(42, Math.min(84, 60 + Math.cos(index / 8) * 9));
    return {
      t: now - (count - 1 - index) * 30_000,
      cpu,
      memPct: 58 + Math.sin(index / 9) * 8,
      cpuTemp,
      gpuTemp,
      gpuUsage,
      cpuFan: 1180 + cpu * 2.2,
      gpuFan: 980 + gpuUsage * 2.4,
      ssdTemp: 41,
      cpuPower: 52 + cpu * 0.42,
      gpuPower: 82 + gpuUsage * 1.1,
      netDown: 22 + Math.max(0, Math.sin(index / 3)) * 80,
      netUp: 2.4 + Math.max(0, Math.cos(index / 4)) * 6,
      diskRead: 6 + Math.max(0, Math.sin(index / 6)) * 28,
      diskWrite: 3 + Math.max(0, Math.cos(index / 5)) * 16,
      tcpRetrans: 0.1,
      ipDiscards: 0,
    };
  });
}

/** 演示进程列表：CPU 调度页 / 进程类页面都要数组，缺了就 .map 崩 */
const DEMO_PROCESS_LIST = [
  { pid: 1204, name: "LunathBox.exe", memory_mb: 186, cpu_usage: 12, exe_path: "C:\\Program Files\\Lunath Box\\LunathBox.exe" },
  { pid: 2310, name: "steam.exe", memory_mb: 942, cpu_usage: 8, exe_path: "C:\\Program Files (x86)\\Steam\\steam.exe" },
  { pid: 3388, name: "cs2.exe", memory_mb: 6144, cpu_usage: 46, exe_path: "C:\\Program Files (x86)\\Steam\\steamapps\\common\\Counter-Strike Global Offensive\\game\\bin\\win64\\cs2.exe" },
  { pid: 4520, name: "chrome.exe", memory_mb: 1536, cpu_usage: 22, exe_path: "C:\\Program Files\\Google\\Chrome\\Application\\chrome.exe" },
  { pid: 5611, name: "System", memory_mb: 128, cpu_usage: 3, exe_path: "" },
];

/** 演示监控进程排行 */
const DEMO_MONITOR_PROCS = DEMO_PROCESS_LIST.map((p) => ({
  pid: p.pid,
  name: p.name,
  exe: p.exe_path,
  cpu: p.cpu_usage,
  cpuRaw: p.cpu_usage,
  memMb: p.memory_mb,
  diskReadMbs: 0,
  diskWriteMbs: 0,
  startTime: 1794000000,
}));

/** 演示磁盘行 */
const DEMO_MONITOR_DISKS = DEMO_MACHINE.disk.map((d, i) => ({
  name: d.model,
  mount: i === 0 ? "C:" : "D:",
  totalGb: d.size_gb,
  freeGb: 708 - i * 158,
  freePct: 38 + i * 3,
  removable: false,
}));

/** 演示右键菜单条目：右键菜单管理页按 category 分组渲染 */
const DEMO_CONTEXT_MENU_ITEMS = [
  { name: "在此处打开 PowerShell 窗口", verb: "open", command: "powershell.exe -NoLogo", hive: "HKCR", category: "目录背景", reg_path: "\\shell\\PowerShell", icon: "", is_hidden: false, kind: "verb", read_only: false, read_only_reason: "" },
  { name: "Git GUI Here", verb: "open", command: "git.exe gui", hive: "HKCR", category: "目录背景", reg_path: "\\shell\\Git GUI", icon: "", is_hidden: false, kind: "verb", read_only: false, read_only_reason: "" },
  { name: "用 7-Zip 打开", verb: "open", command: "7z.exe", hive: "HKCR", category: "压缩文件", reg_path: "\\shellex\\ContextMenuHandlers\\7-Zip", icon: "", is_hidden: false, kind: "shellex", read_only: false, read_only_reason: "" },
  { name: "在桌面创建快捷方式", verb: "open", command: "explorer.exe shell:::{21AB325B-7F8C-4C3A-9F9C-5F1A0E3B4E2D}", hive: "HKCR", category: "所有文件", reg_path: "\\shell\\New", icon: "", is_hidden: false, kind: "verb", read_only: false, read_only_reason: "" },
];

/** 演示「此电脑」条目：按 CLSID 去重后展示 */
const DEMO_THIS_PC_ITEMS = [
  { name: "回收站", clsid: "{645FF040-5081-101B-9F08-00AA002F954E}", hive: "HKCR", reg_path: "\\CLSID\\{645FF040-5081-101B-9F08-00AA002F954E}", is_hidden: false },
  { name: "控制面板", clsid: "{21EC2020-3AEA-1069-A2DD-08002B30309D}", hive: "HKCR", reg_path: "\\CLSID\\{21EC2020-3AEA-1069-A2DD-08002B30309D}", is_hidden: false },
];

/** 演示监听端口：安全中心页面板要数组 */
const DEMO_PORTS = [
  { proto: "TCP", family: "IPv4", local: "0.0.0.0:135", remote: "", state: "LISTENING", pid: 1084, process: "svchost.exe", exe: "C:\\Windows\\System32\\svchost.exe", exposed: false },
  { proto: "TCP", family: "IPv4", local: "0.0.0.0:445", remote: "", state: "LISTENING", pid: 4, process: "System", exe: "", exposed: false },
  { proto: "TCP", family: "IPv4", local: "127.0.0.1:5216", remote: "", state: "LISTENING", pid: 1204, process: "LunathBox.exe", exe: "C:\\Program Files\\Lunath Box\\LunathBox.exe", exposed: false },
];

/** 带轻微波动的演示占用值（每次调用略变，看起来是实时采样） */
function jitter(base: number, spread = 6): number {
  const v = base + (Math.random() * 2 - 1) * spread;
  return Math.max(1, Math.min(99, Math.round(v)));
}

/** 构造 get_hardware 的完整返回 */
export function demoHardware() {
  const m = DEMO_MACHINE;
  return {
    cpu: {
      ...m.cpu,
      load_percentage: jitter(23, 9),
      current_clock_speed: 5700 + Math.round(Math.random() * 300),
      ext_clock: 100,
      l2_cache_speed: null,
      l3_cache_speed: null,
      voltage_caps: null,
      enabled_cores: 24,
    },
    gpu: [{
      ...m.gpu,
      temperature: 38 + Math.round(Math.random() * 4),
      usage: jitter(12, 8),
    }],
    memory: m.memory,
    motherboard: m.motherboard,
    disk: m.disk,
    sound_card: [{ name: "NVIDIA High Definition Audio", manufacturer: "NVIDIA" }],
    network_card: m.network_card,
    monitor: [m.monitor],
  };
}

function demoWallpaperSettings() {
  return {
    enabled: false,
    videoPath: "",
    sourcePath: "",
    prepared: false,
    fpsCap: 0,
    muted: true,
    volume: 0.6,
    fitMode: "cover",
    autostartWithApp: false,
    keepAfterMainExit: false,
    policyBattery: "pause",
    policyLocked: "pause",
    policyFullscreen: "pause",
    policyAudio: "keep",
    lowPower: false,
    hardwareAccel: true,
    lastExportDir: "",
  };
}

const DEMO_GAME_ENV_SPECS = [
  {
    id: "visual_effects",
    title: "关闭桌面动画与视觉特效",
    desc: "把视觉效果方案切到「最佳性能」，去掉窗口动画、淡入淡出与阴影，窗口切换更跟手。",
    category: "视觉响应",
    needsRelogin: true,
  },
  {
    id: "menu_show_delay",
    title: "菜单弹出零延迟",
    desc: "系统默认给菜单约 400ms 显示延迟，归零后右键菜单与子菜单立即弹出。",
    category: "视觉响应",
    needsRelogin: true,
  },
  {
    id: "drag_full_windows",
    title: "拖动窗口显示完整内容",
    desc: "开启后拖动窗口不再只画一个虚线框，多屏挪窗时不再出现空白残影。",
    category: "视觉响应",
    needsRelogin: true,
  },
  {
    id: "transparency",
    title: "关闭透明效果",
    desc: "关掉亚克力透明，减少 DWM 合成分支，低端显卡与高刷屏下更稳。",
    category: "视觉响应",
    needsRelogin: false,
  },
  {
    id: "gamebar_capture",
    title: "关闭游戏栏后台录制",
    desc: "关掉 GameDVR 后台录制与游戏栏捕获，避免它常驻占用 GPU 编码器与磁盘写入。",
    category: "后台干扰",
    needsRelogin: false,
  },
  {
    id: "toast_notifications",
    title: "关闭通知弹窗",
    desc: "停掉 Toast 通知，对局中不再被消息弹窗抢焦点。还原即恢复通知。",
    category: "后台干扰",
    needsRelogin: true,
  },
  {
    id: "taskbar_widgets",
    title: "隐藏任务栏小组件",
    desc: "小组件进程会在后台持续拉取资讯，关掉可去掉这个常驻开销。",
    category: "后台干扰",
    needsRelogin: false,
  },
  {
    id: "recent_docs_tracking",
    title: "不追踪最近打开的文件",
    desc: "关闭 Start_TrackDocs，不再为跳转列表维护最近文件记录，同时少一处隐私外泄。",
    category: "隐私与开销",
    needsRelogin: true,
  },
];

export function demoGameEnvTweaks() {
  return DEMO_GAME_ENV_SPECS.map((item) => ({
    ...item,
    applied: false,
    revertible: false,
  }));
}

const DEMO_MUSIC_SONGS = [
  {
    provider: "netease",
    id: "demo-song-1",
    name: "演示歌曲 · 夜航",
    artist: "Lunath Demo",
    artists: [{ id: "demo-artist-1", name: "Lunath Demo", provider: "netease" }],
    album: "演示专辑",
    cover: "",
    duration: 214000,
    fee: 0,
    playable: true,
    language: 0,
  },
  {
    provider: "netease",
    id: "demo-song-2",
    name: "演示歌曲 · 晨光",
    artist: "Lunath Demo",
    artists: [{ id: "demo-artist-1", name: "Lunath Demo", provider: "netease" }],
    album: "演示专辑",
    cover: "",
    duration: 198000,
    fee: 0,
    playable: true,
    language: 0,
  },
];

function demoMusicSongs() {
  return DEMO_MUSIC_SONGS.map((song) => ({ ...song, artists: song.artists.map((a) => ({ ...a })) }));
}

function demoMusicPlaylist() {
  return {
    provider: "netease",
    id: "demo-playlist-1",
    name: "演示歌单",
    cover: "",
    track_count: DEMO_MUSIC_SONGS.length,
    creator: "Lunath",
    subscribed: false,
  };
}

function demoMusicLogin(provider = "netease") {
  return {
    provider,
    logged_in: false,
    user_id: "",
    nickname: "",
    avatar: "",
    vip_type: 0,
    vip_level: "",
    is_vip: false,
    is_svip: false,
  };
}

function demoNvidiaSettings() {
  return [
    {
      id: 0x00a879cf,
      name: "垂直同步",
      description: "演示模式：NVIDIA 驱动设置示例。",
      current_value: 0,
      default_value: 0,
      options: [
        { value: 0, label: "关闭" },
        { value: 1, label: "开启" },
      ],
    },
    {
      id: 0x1057eb71,
      name: "电源管理模式",
      description: "演示模式：NVIDIA 驱动设置示例。",
      current_value: 0,
      default_value: 0,
      options: [
        { value: 0, label: "自动" },
        { value: 1, label: "最高性能优先" },
      ],
    },
    {
      id: 0x007ba09e,
      name: "预渲染帧数",
      description: "演示模式：NVIDIA 驱动设置示例。",
      current_value: 1,
      default_value: 1,
      options: [
        { value: 1, label: "1" },
        { value: 2, label: "2" },
      ],
    },
  ];
}

function demoNvidiaDrivers() {
  return [
    {
      version: DEMO_MACHINE.gpu.driver_version,
      branch: "GRD",
      release_date: DEMO_MACHINE.gpu.driver_date,
      name: "GeForce Game Ready Driver",
      is_latest_only: true,
      desktop: {
        id: "demo-desktop-driver",
        detail_url: "https://www.nvidia.cn/geforce/drivers/",
        download_url: "https://www.nvidia.cn/geforce/drivers/",
      },
      laptop: {
        id: "demo-laptop-driver",
        detail_url: "https://www.nvidia.cn/geforce/drivers/",
        download_url: "https://www.nvidia.cn/geforce/drivers/",
      },
    },
  ];
}

function demoRuntimeStatuses() {
  return [
    { id: "visual-cpp", installed: true, summary: "已安装（演示）", missing_components: [] },
    { id: "dotnet", installed: true, summary: "已安装（演示）", missing_components: [] },
    { id: "directx", installed: true, summary: "已安装（演示）", missing_components: [] },
  ];
}

function demoExtensionPolicyStatus() {
  return {
    extension_id: "demo-extension-id",
    policies: [
      { browser: "Edge", allowlisted: true, forcelisted: true, registered: true },
      { browser: "Chrome", allowlisted: true, forcelisted: true, registered: true },
    ],
    browsers: [
      { browser: "Edge", profile: "Default", installed: true, enabled: true, version: APP_VERSION },
      { browser: "Chrome", profile: "Default", installed: true, enabled: true, version: APP_VERSION },
    ],
  };
}

function demoGuardView() {
  return {
    settings: {
      enabled: false,
      interval_secs: 45,
      window_secs: 600,
      repeat_limit: 2,
      remove_on_first_sight: false,
      lock_roots: false,
    },
    running: false,
    baseline_count: 2,
    blocked: [],
    locked_roots: [],
    roots: [
      {
        id: "hkcr-folder-shell",
        label: "HKCR 文件夹菜单",
        category: "folder",
        exists: true,
        locked: false,
        entries: 2,
      },
    ],
    events: [],
    last_scan_at: 0,
    removed_total: 0,
    blocked_total: 0,
    elevated: false,
  };
}

function demoGuardEntries() {
  return [
    {
      id: "HKCR|\\shell\\PowerShell|open",
      root_label: "HKCR 文件夹菜单",
      root_category: "folder",
      verb: "open",
      display: "在此处打开 PowerShell 窗口",
      target: "powershell.exe",
      dll: "",
      state: "trusted",
      root_locked: false,
    },
    {
      id: "HKCR|\\shell\\Git GUI|open",
      root_label: "HKCR 文件夹菜单",
      root_category: "folder",
      verb: "open",
      display: "Git GUI Here",
      target: "git.exe",
      dll: "",
      state: "trusted",
      root_locked: false,
    },
  ];
}

function demoNtpServers() {
  return [
    { id: "ntp.aliyun.com", name: "阿里云 NTP", host: "ntp.aliyun.com" },
    { id: "time.apple.com", name: "Apple NTP", host: "time.apple.com" },
  ];
}

function demoPowerAdvancedSettings() {
  return {
    schemeGuid: "DEMO-PLAN",
    schemeName: "高性能",
    hasBattery: false,
    settings: [],
  };
}

/**
 * 演示模式下被拦截的命令前缀/清单：改系统、下载、真实 IO 一律挡下。
 * 显式配置的只读命令会先于前缀拦截返回演示数据；其余写操作不执行真实修改。
 */
const BLOCKED_EXACT = new Set([
  // 演示站不能进分体式下载器小窗。
  "is_downloader_mode",
  // 云更新在演示站彻底关闭：检查更新 / 下载 / 安装一律不执行，
  // 演示界面不该出现"发现新版本"提示或下载按钮。
  "check_update_and_show", "download_update", "install_update",
  "cancel_download", "reset_download_cancel",
  "open_system_browser", "exit_app", "minimize_to_tray", "restart_app",
  "take_screenshot", "take_long_screenshot", "capture_screen",
  "ocr_recognize", "start_disk_benchmark", "start_speedtest",
  "start_ping_monitor", "start_keyboard_probe", "start_mouse_probe",
  "df_stats_qr_gen", "df_stats_qr_poll", "df_stats_qr_wx_gen", "df_stats_qr_wx_poll",
  "qishui_qr_get", "qishui_qr_check", "music_login_qr_key", "music_login_qr_create", "music_login_qr_check",
  "import_local_music", "import_local_music_folder",
  "webview_beat", "smtc_clear", "smtc_update_state", "external_control",
  "downloader_switch_to_full", "invalidate_community_cache", "refresh_df_stats_collect",
]);

// 用户主动触发的系统修改/外部操作：演示模式明确拒绝，避免返回 null 后被界面误当成成功。
const BLOCKED_WITH_ERROR = new Set([
  "activate_power_plan",
  "agnes_generate_image",
  "autoclean_run_now",
  "autoclean_set",
  "autoclicker_update",
  "df_stats_battle_detail",
  "df_stats_battle_report_season",
  "df_stats_map_stats",
  "download_icc_tools",
  "env_apply",
  "gametimer_cancel",
  "gametimer_start",
  "gitcode_login_start",
  "gitcode_logout",
  "guide_open_folder",
  "hide_context_menu_item",
  "hide_this_pc_item",
  "logout_df_stats",
  "merge_legacy_download_dirs",
  "restart_graphics_driver",
  "temp_clear_events",
  "temp_set",
  "unlock_laptop_power_plan",
  "apply_game_env_tweaks",
  "revert_game_env_tweaks",
]);
const DEMO_WRITE_BLOCKED_MESSAGE = "在线演示模式不执行系统修改或网络操作";

/** 写操作前缀：演示模式明确拒绝，避免返回 null 被界面当成成功。 */
const BLOCKED_PREFIXES = [
  "apply_", "restore_", "set_", "save_", "delete_", "clean_", "clear_", "optimize_",
  "scan_", "enable_", "disable_", "start_", "stop_", "toggle_", "uninstall_", "repair_",
  "run_", "backup_", "evidence_", "sec_", "fix_", "batch_", "export_", "accel_",
  "inject_", "remove_", "rebuild_", "trim_", "unhide_", "script_gen_", "auto_run_",
  "add_", "submit_", "select_", "pick_", "open_", "reveal_", "check_pawnio",
  "cancel_", "reset_", "revert_", "update_", "import_", "install_", "launch_",
  "switch_", "copy_", "locate_", "find_", "cache_", "custom_", "downloader_",
  "extension_", "guard_", "wallpaper_", "macro_", "filekit_", "perf_", "boost_",
  "anticheat_", "music_", "kugou_", "qq_", "migu_", "qishui_", "syscheck_",
  "charge_guard_", "feature_flags_", "game_mode_set_", "monitor_", "auto_",
  "ai_", "brief_", "net_guard_", "push_", "remote_cmd_", "bsod_",
  "cmd_",
];

export function demoGpuList() {
  return [{
    name: DEMO_MACHINE.gpu.name,
    is_integrated: false,
    original_name: null,
    is_backed_up: false,
    key_path: "PCI\\VEN_10DE&DEV_2684&SUBSYS_40801234",
  }];
}

export function demoGpuOptions() {
  return [
    { id: "rtx-3050", name: "NVIDIA GeForce RTX 3050", category: "low-end" },
    { id: "rtx-4060", name: "NVIDIA GeForce RTX 4060", category: "low-end" },
    { id: "rtx-4080", name: "NVIDIA GeForce RTX 4080", category: "high-end" },
    { id: "rtx-4090", name: "NVIDIA GeForce RTX 4090", category: "high-end" },
  ];
}

const DEMO_AC_GROUPS = [
  {
    key: "ace",
    name: "ACE 反作弊",
    vendor: "腾讯",
    games: "英雄联盟 无畏契约 三角洲行动 CF 等",
    processes: ["SGuard64", "SGuardSvc64", "ACE-Tray", "ACE-BASE64"],
  },
  {
    key: "eac",
    name: "EasyAntiCheat",
    vendor: "Epic",
    games: "Apex 堡垒之夜 永劫无间 幻兽帕鲁 等",
    processes: ["EasyAntiCheat", "EasyAntiCheat_EOS"],
  },
  {
    key: "battleye",
    name: "BattlEye",
    vendor: "",
    games: "PUBG 彩虹六号 DayZ 逃离塔科夫 等",
    processes: ["BEService", "BEService_x64"],
  },
  {
    key: "vanguard",
    name: "Vanguard",
    vendor: "Riot",
    games: "无畏契约 英雄联盟",
    processes: ["vgc", "vgtray"],
  },
  {
    key: "gameguard",
    name: "nProtect GameGuard",
    vendor: "",
    games: "DNF 等韩系网游",
    processes: ["GameMon", "GameMon64"],
  },
  {
    key: "ea",
    name: "EA 反作弊",
    vendor: "EA",
    games: "战地 2042 战地 6 FC 等",
    processes: ["EAAntiCheat.GameService", "EAAntiCheat.GameServiceLauncher"],
  },
  {
    key: "neac",
    name: "NEAC 反作弊",
    vendor: "网易",
    games: "部分网易游戏",
    processes: ["NeacSafe64", "NeacSafe", "nac"],
  },
  {
    key: "faceit",
    name: "FACEIT 反作弊",
    vendor: "",
    games: "CS2 第三方竞技平台",
    processes: ["faceitservice", "faceitclient", "faceit"],
  },
];

function demoAntiCheatGroups() {
  return DEMO_AC_GROUPS.map((group) => ({
    ...group,
    processes: [...group.processes],
  }));
}

function demoBoostConfig() {
  return {
    suppressBackground: true,
    prioritizeGame: true,
    networkTweaks: true,
    dnsBoost: false,
    dnsPrimary: "",
    dnsSecondary: "",
    powerPlan: true,
    clearDnsCache: true,
  };
}

function demoBoostStatus() {
  return {
    active: false,
    appliedAt: null,
    steps: [],
    gameExe: null,
  };
}

function demoPerfSessions() {
  const now = Date.now();
  return [
    {
      id: "demo-session-during",
      name: "演示 · 加速中",
      game: "Counter-Strike 2",
      stage: "during",
      startedAt: now - 46 * 60_000,
      endedAt: now - 36 * 60_000,
      durationSec: 600,
      driver: "566.36",
      sampleCount: 600,
      avgFps: 238.7,
      low1: 171.2,
      low01: 136.4,
      cpuAvg: 58.4,
      memPeak: 11920,
      tempMax: 72.8,
      notes: "演示模式：加速后会话。",
    },
    {
      id: "demo-session-before",
      name: "演示 · 加速前",
      game: "Counter-Strike 2",
      stage: "before",
      startedAt: now - 92 * 60_000,
      endedAt: now - 82 * 60_000,
      durationSec: 600,
      driver: "566.36",
      sampleCount: 600,
      avgFps: 214.5,
      low1: 153.8,
      low01: 119.6,
      cpuAvg: 64.7,
      memPeak: 11280,
      tempMax: 75.1,
      notes: "演示模式：加速前基线。",
    },
    {
      id: "demo-session-old-driver",
      name: "旧驱动基线",
      game: "Dota 2",
      stage: "before",
      startedAt: now - 26 * 60 * 60_000,
      endedAt: now - 26 * 60 * 60_000 + 480_000,
      durationSec: 480,
      driver: "560.94",
      sampleCount: 480,
      avgFps: 176.2,
      low1: 121.4,
      low01: 94.8,
      cpuAvg: 49.2,
      memPeak: 9840,
      tempMax: 69.3,
      notes: "演示模式：旧驱动对照。",
    },
  ];
}

function demoDriverGroups() {
  const now = Date.now();
  return [
    {
      driver: "566.36",
      sessions: 2,
      avgFps: 226.6,
      low1: 162.5,
      low01: 128.0,
      bestAvgFps: 238.7,
      lastAt: now - 46 * 60_000,
    },
    {
      driver: "560.94",
      sessions: 1,
      avgFps: 176.2,
      low1: 121.4,
      low01: 94.8,
      bestAvgFps: 176.2,
      lastAt: now - 26 * 60 * 60_000,
    },
  ];
}

function demoHostsView() {
  return {
    path: "C:\\Windows\\System32\\drivers\\etc\\hosts",
    lines: [
      { index: 0, raw: "# Lunath Box 在线演示 hosts 示例", kind: "comment", ip: "", domain: "" },
      { index: 1, raw: "", kind: "blank", ip: "", domain: "" },
      { index: 2, raw: "127.0.0.1 localhost", kind: "entry", ip: "127.0.0.1", domain: "localhost" },
      { index: 3, raw: "127.0.0.1 lunathbox.demo", kind: "entry", ip: "127.0.0.1", domain: "lunathbox.demo" },
    ],
    duplicates: [],
    backups: [],
    writable: false,
    note: "演示模式：仅展示 hosts 检查结果，不会读取或修改本机文件。",
  };
}

function demoSensorsResponse() {
  const updatedAt = new Date().toISOString();
  return {
    updatedAt,
    sensors: [
      { hardware: "Intel Core i9-14900K", hardwareType: "CPU", name: "CPU Package", sensorType: "Temperature", value: 42 + Math.random() * 4, unit: "°C" },
      { hardware: "Intel Core i9-14900K", hardwareType: "CPU", name: "CPU Total", sensorType: "Load", value: jitter(23, 8), unit: "%" },
      { hardware: "Intel Core i9-14900K", hardwareType: "CPU", name: "P-Core #1", sensorType: "Clock", value: 5480 + Math.round(Math.random() * 180), unit: "MHz" },
      { hardware: "Intel Core i9-14900K", hardwareType: "CPU", name: "CPU Package", sensorType: "Power", value: 68 + Math.random() * 12, unit: "W" },
      { hardware: "Intel Core i9-14900K", hardwareType: "CPU", name: "CPU Fan", sensorType: "Fan", value: 1180 + Math.round(Math.random() * 40), unit: "RPM" },
      { hardware: "NVIDIA GeForce RTX 4090", hardwareType: "GpuNvidia", name: "GPU Core", sensorType: "Temperature", value: 38 + Math.random() * 4, unit: "°C" },
      { hardware: "NVIDIA GeForce RTX 4090", hardwareType: "GpuNvidia", name: "GPU Core", sensorType: "Load", value: jitter(18, 10), unit: "%" },
      { hardware: "NVIDIA GeForce RTX 4090", hardwareType: "GpuNvidia", name: "GPU Fan", sensorType: "Fan", value: 980 + Math.round(Math.random() * 30), unit: "RPM" },
      { hardware: "NVIDIA GeForce RTX 4090", hardwareType: "GpuNvidia", name: "GPU Package", sensorType: "Power", value: 112 + Math.random() * 18, unit: "W" },
      { hardware: "GSKILL 96GB DDR5", hardwareType: "Memory", name: "Memory Usage", sensorType: "Load", value: jitter(42, 4), unit: "%" },
      { hardware: "Samsung SSD 990 PRO 2TB", hardwareType: "Storage", name: "Composite Temperature", sensorType: "Temperature", value: 40 + Math.random() * 2, unit: "°C" },
      { hardware: "ROG MAXIMUS Z790 HERO", hardwareType: "Motherboard", name: "System", sensorType: "Temperature", value: 34 + Math.random() * 2, unit: "°C" },
      { hardware: "Realtek RTL8125 2.5G", hardwareType: "Network", name: "Download Rate", sensorType: "Throughput", value: 1_280_000 + Math.round(Math.random() * 120_000), unit: "B/s" },
      { hardware: "Realtek RTL8125 2.5G", hardwareType: "Network", name: "Upload Rate", sensorType: "Throughput", value: 340_000 + Math.round(Math.random() * 60_000), unit: "B/s" },
    ],
  };
}

function emptyStringList(value: unknown): string[] {
  return Array.isArray(value) ? value.map(() => "") : [];
}

/** 演示模式只读白名单：这些命令返回固定演示数据或空集合 */
const DEMO_EQ_FREQS = [31.0, 62.0, 125.0, 250.0, 500.0, 1000.0, 2000.0, 4000.0, 8000.0, 16000.0];

function eqBands(gains: number[]) {
  return DEMO_EQ_FREQS.map((freq, i) => ({ freq, gain: gains[i] }));
}

/** 内置 EQ 预设：形状与 Rust 侧 audio_eq.rs 的 builtin_eq_presets 对齐 */
function demoBuiltinEqPresets() {
  return [
    { id: "flat", name: "Flat", bands: eqBands([0, 0, 0, 0, 0, 0, 0, 0, 0, 0]), enabled: true, effects: null },
    { id: "electronic_dubstep", name: "Electronic Dubstep", bands: eqBands([6.0, 5.0, 3.0, -1.0, -1.5, 0.0, 1.5, 2.5, 3.5, 4.0]), enabled: true, effects: null },
    { id: "vocal_boost", name: "Vocal Boost", bands: eqBands([0.0, -1.0, -2.0, -1.5, 0.0, 3.0, 3.5, 2.5, 1.0, 0.5]), enabled: true, effects: null },
    { id: "bass_boost", name: "Bass Boost", bands: eqBands([5.0, 4.5, 3.0, 1.0, 0.0, 0.0, 0.0, 0.0, 0.5, 0.5]), enabled: true, effects: null },
  ];
}

export function demoReadOnlyMock(cmd: string, args?: unknown): unknown {
  switch (cmd) {
    case "anticheat_get_groups":
      return demoAntiCheatGroups();
    case "anticheat_get_auto_detect_status":
      return {
        enabled: false,
        is_running: false,
        last_check: null,
        total_optimized: 0,
        currently_optimized: [],
      };
    case "boost_get_config":
      return demoBoostConfig();
    case "boost_status":
      return demoBoostStatus();
    case "perf_list":
      return demoPerfSessions();
    case "perf_state":
      return null;
    case "perf_driver_compare":
      return demoDriverGroups();
    case "filekit_hosts":
      return demoHostsView();
    case "filekit_progress":
      return { files: 0, bytes: 0, running: false };
    case "update_overlay_settings":
      return { success: true, message: "演示模式：仅更新当前页面中的悬浮窗设置" };
    case "restore_filter_state":
      return {
        success: true,
        message: "演示模式：显示滤镜保持关闭",
        degraded: false,
        skipped_stale: false,
        settings: {
          brightness: 0,
          contrast: 0,
          saturation: 0,
          gamma: 0,
          temperature: 0,
          sharpening: 0,
          digital_vibrance: 0,
          supported: true,
        },
        preview_filter: null,
        preview_tint_color: null,
        preview_tint_opacity: null,
      };
    case "get_hardware":
    case "get_hardware_info":
      return demoHardware();
    case "get_cpu_load":
      return jitter(23, 9);
    case "get_os_version":
      return "Windows 11 Pro";
    case "get_system_username":
      return "Lunath";
    case "get_system_fonts":
      return ["Microsoft YaHei", "Segoe UI", "Arial", "MiSans"];
    case "get_resource_file":
    case "get_gitcode_avatar_data":
    case "get_gitcode_login_status":
      return null;
    case "get_ad_image":
    case "get_qq_group_icon":
    case "get_peripheral_driver_icon":
    case "get_file_icon":
    case "get_preset_crosshair_path":
    case "get_local_lyric":
      return "";
    case "get_random_image":
      return "iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mNk+A8AAQUBAScY42YAAAAASUVORK5CYII=";
    case "get_app_icons": {
      const a = args as { items?: unknown } | undefined;
      return emptyStringList(a?.items);
    }
    case "get_process_icons": {
      const a = args as { exePaths?: unknown } | undefined;
      return emptyStringList(a?.exePaths);
    }
    case "get_cursor_position":
      return { x: 1920, y: 1080 };
    case "clamp_lyrics_window_position":
      return true;
    case "center_lyrics_window":
      return null;
    case "get_overlay_hotkey_enabled":
    case "get_crosshair_hotkey_enabled":
    case "get_filter_hotkey_enabled":
    case "get_autoclicker_hotkey_enabled":
    case "get_music_prev_hotkey_enabled":
    case "get_music_next_hotkey_enabled":
    case "get_music_playpause_hotkey_enabled":
    case "get_screenshot_hotkey_enabled":
    case "get_long_shot_hotkey_enabled":
      return true;
    case "get_lunathbox_auto_start_mode":
      return "normal";
    case "get_community_download_dir":
      return "C:\\Users\\me\\Downloads\\LunathBox";
    case "get_community_download_no_folder":
      return false;
    case "get_legacy_download_dirs":
      return [];
    case "bridge_get_port":
      return 5216;
    case "extension_policy_status":
      return demoExtensionPolicyStatus();
    case "guard_get_state":
      return demoGuardView();
    case "guard_scan_entries":
      return demoGuardEntries();
    case "wallpaper_get_settings":
      return demoWallpaperSettings();
    case "wallpaper_engine_running":
      return false;
    case "wallpaper_system_state":
      return { onBattery: false, sessionLocked: false, fullscreenApp: false, audioPlaying: false };
    case "wallpaper_prepare_video":
      return { videoPath: "", converted: false, cached: false, prepared: false };
    case "wallpaper_pick_video":
      return "";
    case "wallpaper_save_settings":
    case "wallpaper_open_engine":
    case "wallpaper_close_engine":
    case "wallpaper_window_ready":
    case "wallpaper_cancel_video_preparation":
    case "wallpaper_export_abort":
      return null;
    case "get_screenshot_options":
      return {
        format: "png",
        jpeg_quality: 90,
        save_dir: "",
        default_dir: "C:\\Users\\me\\Pictures\\LunathBox截图",
        last: null,
        saved_count: 0,
      };
    case "get_screen_off_state":
      return {
        scheduled: false,
        remaining_seconds: 0,
        target_minutes: 0,
        last_off_at: null,
        last_trigger: null,
      };
    case "get_overlay_panel_status":
    case "overlay_get_drag_mode":
    case "long_screenshot_running":
    case "is_speedtest_running":
      return false;
    case "get_ping_monitor_snapshot":
      return { running: false, interval_ms: 1000, max_samples: 60, targets: [] };
    case "get_speedtest_servers":
      return [];
    case "get_screen_modes":
      return [{
        device_name: "\\\\.\\DISPLAY1",
        model: DEMO_MACHINE.monitor.name,
        is_primary: true,
        x: 0,
        y: 0,
        width: 3840,
        height: 2160,
        refresh_rate: 240,
        bits_per_pixel: 32,
        color_depth: 10,
        color_encoding: "RGB",
        output_technology: "DisplayPort",
        hdr_supported: true,
        hdr_enabled: true,
        wide_color_enabled: true,
      }];
    case "get_power_advanced_settings":
      return demoPowerAdvancedSettings();
    case "get_system_power_plans":
      return [{ guid: "DEMO-PLAN", name: "高性能", is_active: true }];
    case "get_laptop_power_lock_status":
      return { unlocked: true, value: null };
    case "get_memory_list_sizes":
      return { available: true, zeroed_mb: 0, free_mb: 24000, standby_mb: 3200, modified_mb: 420, combined_mb: 3620 };
    case "get_self_memory_usage":
      return { working_set_mb: 186, private_mb: 142, peak_working_set_mb: 240 };
    case "get_memory_trim_targets":
      return DEMO_PROCESS_LIST.map((p, index) => ({
        pid: p.pid,
        name: p.name,
        memory_mb: p.memory_mb,
        is_self: index === 0,
      }));
    case "get_game_env_tweaks":
      return demoGameEnvTweaks();
    case "scan_registry_tweaks":
    case "scan_registry_conflicts":
    case "scan_startup_directory":
      return [];
    case "scan_shader_caches":
      return {
        nvidia: { vendor: "NVIDIA", dirs: [], total_dirs: 0, total_size: 0 },
        amd: { vendor: "AMD", dirs: [], total_dirs: 0, total_size: 0 },
      };
    case "check_game_optimize_admin":
      return false;
    case "get_startup_optimize_configs":
    case "get_startup_optimize_status":
    case "get_isolation_rules":
      return [];
    case "list_running_processes":
      return DEMO_PROCESS_LIST;
    case "get_peripheral_status":
      return { mouse_value: 38, keyboard_value: 18, mouse_queue_value: 18 };
    case "get_peripheral_drivers":
      return [];
    case "get_runtime_statuses":
      return demoRuntimeStatuses();
    case "get_dotnet_environment":
      return [
        { id: "dotnet:8.0:runtime", channel: "8.0", component: "runtime", installed: true, installed_version: "8.0.34" },
        { id: "dotnet:8.0:desktop", channel: "8.0", component: "desktop", installed: true, installed_version: "8.0.34" },
        { id: "dotnet:8.0:aspnetcore", channel: "8.0", component: "aspnetcore", installed: false, installed_version: null },
        { id: "dotnet:10.0:runtime", channel: "10.0", component: "runtime", installed: true, installed_version: "10.0.16" },
        { id: "dotnet:10.0:desktop", channel: "10.0", component: "desktop", installed: false, installed_version: null },
        { id: "dotnet:10.0:aspnetcore", channel: "10.0", component: "aspnetcore", installed: false, installed_version: null },
      ];
    case "install_dotnet_component":
      return "演示模式：已模拟完成安装";
    case "get_vac_repair_status":
      return {
        steam_installed: true,
        steam_path: "C:\\Program Files (x86)\\Steam",
        steam_bin_exists: true,
        steam_running: false,
        is_admin: false,
      };
    case "check_vtx_virtualization_status":
      return {
        hvci_enabled: false,
        vbs_enabled: false,
        hypervisor_launch: "Auto",
        is_admin: false,
        hvci_key_exists: true,
        vbs_key_exists: true,
      };
    case "check_virtual_audio_driver":
      return {
        installed: false,
        service_exists: false,
        service_running: false,
        device_name: "",
        needs_reboot: false,
      };
    case "list_audio_devices":
      return [{ id: "demo-speaker", name: "演示扬声器", is_default: true }];
    case "get_default_audio_device":
      return "演示扬声器";
    case "get_eq_effects":
      return { clarity: 0, ambience: 0, width: 0, dynamics: 0, bass: 0, version: 0 };
    case "get_audio_levels":
      return [0, 0];
    case "get_spectrum":
      return Array.from({ length: 10 }, () => 0);
    case "is_nvidia_gpu":
      return true;
    case "get_nvapi_status":
      return { available: true, error: null };
    case "diagnose_nvapi":
      return {
        nvapi64_exists: true,
        nvapi64_size: 3_500_000,
        nvapi32_exists: false,
        nvapi32_size: 0,
        dll_loaded: true,
        loaded_module_path: "C:\\Windows\\System32\\nvapi64.dll",
        has_initialize: true,
        has_unload: true,
        has_drs_create: true,
        last_error: 0,
        conclusion: "演示模式：NVAPI 可用。",
        suggestion: "无需处理。",
        file_company: "NVIDIA Corporation",
        file_product: "NVIDIA API Library",
        file_version: DEMO_MACHINE.gpu.driver_version,
        exports: ["NvAPI_Initialize", "NvAPI_DRS_CreateSession"],
        export_count: 2,
        candidate_dlls: [],
      };
    case "get_nvidia_driver_version":
      return { version: 56636, branch: "GRD", gpu_name: DEMO_MACHINE.gpu.name };
    case "list_nvidia_settings":
      return demoNvidiaSettings();
    case "detect_current_nvidia_gpu":
      return {
        gpu_name: DEMO_MACHINE.gpu.name,
        series_name: "GeForce RTX 40 Series",
        is_laptop: false,
        driver_version: DEMO_MACHINE.gpu.driver_version,
      };
    case "fetch_nvidia_drivers":
      return demoNvidiaDrivers();
    case "list_nvidia_displays":
      return [{
        display_id: 0,
        device_name: "\\\\.\\DISPLAY1",
        monitor_name: DEMO_MACHINE.monitor.name,
        is_primary: true,
        current_width: 3840,
        current_height: 2160,
      }];
    case "get_nvidia_display_modes":
      return [
        { width: 3840, height: 2160, refresh_rate: 240, is_current: true },
        { width: 1920, height: 1080, refresh_rate: 240, is_current: false },
      ];
    case "get_gpu_power_limit":
      return 450;
    case "get_gpu_power_usage":
      return 126;
    case "get_ntp_servers":
      return demoNtpServers();
    case "ntp_query": {
      const now = Date.now();
      return { localTimeMs: now, serverTimeMs: now + 12, offsetMs: 12, latencyMs: 28, ok: true };
    }
    case "get_public_ip":
      return "203.0.113.10";
    case "probe_link_profile":
      return {
        ip: "203.0.113.10",
        country: "CN",
        region: "上海",
        city: "上海",
        asn: "AS4134",
        org: "演示网络",
        lineType: "telecom",
        lineTypeLabel: "电信",
        source: "demo",
      };
    case "recommend_dns_by_isp":
      return {
        isp: "中国电信",
        evidence: "演示模式",
        localized: true,
        candidates: ["223.5.5.5", "119.29.29.29"],
      };
    case "suggest_dns_candidates":
      return ["223.5.5.5", "119.29.29.29"];
    case "probe_dns_batch":
      return [{
        ip: "223.5.5.5",
        name: "阿里 DNS",
        recommended: true,
        reachable: true,
        avgMs: 18,
        minMs: 12,
        maxMs: 30,
        lossPercent: 0,
        okRounds: 4,
        totalRounds: 4,
        responder: "223.5.5.5",
        viaInterface: "演示网卡",
      }];
    case "test_dns_latency":
      return { latency_ms: 18, responder: "223.5.5.5", via_interface: "演示网卡" };
    case "is_app_admin":
      return false;
    case "list_desktop_windows":
      return [];
    case "list_installed_apps":
      return [];
    case "list_zip_entry_exes":
      return [];
    case "list_disk_bench_partitions":
      return [{
        path: "C:\\",
        letter: "C:",
        model: DEMO_MACHINE.disk[0].model,
        fileSystem: "NTFS",
        totalGb: DEMO_MACHINE.disk[0].size_gb,
        freeGb: 708,
        removable: false,
      }];
    case "get_disk_benchmark_state":
      return {
        state: "idle",
        phase: "",
        phaseIndex: 0,
        phaseCount: 0,
        progress: 0,
        speedMbps: 0,
        target: "",
        filePath: "",
        elapsedMs: 0,
        error: null,
        results: {
          seqWriteMbps: 0,
          seqReadMbps: 0,
          randReadIops: 0,
          randReadMbps: 0,
          randWriteIops: 0,
          randWriteMbps: 0,
          seqWriteP50Us: 0,
          seqWriteP99Us: 0,
          seqReadP50Us: 0,
          seqReadP99Us: 0,
          randReadP50Us: 0,
          randReadP99Us: 0,
          randWriteP50Us: 0,
          randWriteP99Us: 0,
        },
        config: { blockSize: 1_048_576, threads: 4, sweep: false, slcSeconds: 0 },
        levels: [],
        slcSamples: [],
      };
    case "get_keyboard_probe_stats":
      return { pressed: [], counts: [], recentKeys: [], maxSimultaneous: 0 };
    case "get_mouse_probe_stats":
      return {
        running: false,
        sessionEvents: 0,
        windowEvents: 0,
        estimatedHz: 0,
        peakHz: 0,
        medianIntervalMs: 0,
        jitterMs: 0,
        p95Ms: 0,
        lateIntervals: 0,
        idleMs: 0,
        recentIntervals: [],
      };
    case "autoclicker_get_status":
      return { running: false, button: "left", interval_ms: 100 };
    case "macro_list":
    case "macro_runs":
      return [];
    case "macro_record_status":
      return false;
    case "macro_status":
      return {
        running: false,
        macroId: "",
        macroName: "",
        stepIndex: 0,
        stepCount: 0,
        round: 0,
        message: "",
        lastError: "",
      };
    case "feature_flags_status":
      return {
        supported: true,
        os_build: 22631,
        is_admin: false,
        boot_pending: false,
        dictionary_count: 0,
        change_stamp: 0,
      };
    case "feature_flags_query":
      return [];
    case "remote_cmd_status":
      return {
        allowed: ["status", "perf", "brief", "netguard"],
        configured: false,
        enabled: true,
        mode: "local-readonly",
        note: "演示模式：仅本机只读诊断",
      };
    case "get_remote_monitor":
    case "cmd_get_remote_monitor":
      return { ip: null, port: 0, code: null, url: null, enabled: false, style: 0 };
    case "check_icc_tools":
      return { installed: true, path: "C:\\Program Files\\Lunath Box\\resources\\binaries\\icc-tools" };
    case "agnes_list_models":
      return [];
    case "get_gpu_info":
    case "get_gpu_status":
      return [{ ...DEMO_MACHINE.gpu, temperature: 38 + Math.round(Math.random() * 4), usage: jitter(12, 8) }];
    case "get_gpu_list":
      return demoGpuList();
    case "get_gpu_options":
      return demoGpuOptions();
    case "apply_gpu_rename":
      return { success: true, message: "演示模式：显卡名称已更改" };
    case "restore_gpu_name":
      return { success: true, message: "演示模式：当前显卡名称已恢复" };
    case "get_overlay_hardware_data": {
      // 悬窗实时传感器：带波动的顶配数据，让硬件页看起来是活的
      const wobble = (base: number, spread: number) =>
        Math.max(0, Math.round((base + (Math.random() * 2 - 1) * spread) * 10) / 10);
      return {
        cpu_usage: wobble(24, 14),
        cpu_temp: wobble(52, 8),
        motherboard_temp: wobble(41, 3),
        gpu_temp: wobble(48, 7),
        gpu_usage: wobble(18, 16),
        memory_usage: wobble(46, 9),
        active_gpu_index: 0,
        gpu_sensors: [
          {
            name: "NVIDIA GeForce RTX 4090",
            hardware_type: "GPU",
            temperature: wobble(48, 7),
            usage: wobble(18, 16),
            fan_speed: wobble(38, 12),
            power: wobble(126, 40),
            clock: wobble(2520, 180),
            memory_clock: 1320,
            vram_used: wobble(6.4, 2.2),
            vram_total: 24,
            voltage: wobble(1.05, 0.04),
          },
        ],
      };
    }
    case "scan_storage_items":
      // 磁盘清理页：items / total_size / total_items 一个都不能少（少了就 .length 崩）
      return {
        items: [
          // id 必须与 locales/zh.json 的 storageClean.items.* 键一致，否则界面会显示原始 i18n 键
          { id: "temp_system", name: "系统临时文件", path: "C:\\Windows\\Temp", exists: true, size_bytes: 3_221_225_472, requires_admin: true, description: "Windows 与软件的临时文件" },
          { id: "temp_user", name: "用户临时文件", path: "C:\\Users\\me\\AppData\\Local\\Temp", exists: true, size_bytes: 2_147_483_648, requires_admin: false, description: "当前用户的临时文件" },
          { id: "recycle_bin", name: "回收站", path: "C:\\$Recycle.Bin", exists: true, size_bytes: 1_610_612_736, requires_admin: false, description: "已删除但未清空的文件" },
          { id: "windows_logs", name: "系统日志与转储", path: "C:\\Windows\\Logs", exists: true, size_bytes: 536_870_912, requires_admin: true, description: "事件日志、崩溃转储" },
          { id: "thumbnail_cache", name: "缩略图与图标缓存", path: "C:\\Users\\me\\AppData\\Local\\Microsoft\\Windows\\Explorer", exists: true, size_bytes: 268_435_456, requires_admin: false, description: "资源管理器缓存" },
        ],
        total_size: 7_784_628_224,
        total_items: 5,
      };
    case "scan_junk_categories":
      return {
        categories: [
          {
            category: "browser",
            display_name: "浏览器缓存",
            description: "Chrome / Edge 的网页缓存与离线数据",
            risk_level: 1,
            default_select: true,
            total_size: 1_932_735_283,
            file_count: 4218,
            files: [
              { path: "C:\\Users\\me\\AppData\\Local\\Microsoft\\Edge\\User Data\\Default\\Cache", name: "Edge Cache", size: 1_073_741_824, modified_time: 1794000000, is_dir: true, category: "browser" },
              { path: "C:\\Users\\me\\AppData\\Local\\Google\\Chrome\\User Data\\Default\\Cache", name: "Chrome Cache", size: 858_993_459, modified_time: 1793900000, is_dir: true, category: "browser" },
            ],
          },
          {
            category: "system",
            display_name: "系统垃圾",
            description: "更新残留、错误报告、日志",
            risk_level: 2,
            default_select: true,
            total_size: 2_684_354_560,
            file_count: 1832,
            files: [
              { path: "C:\\Windows\\SoftwareDistribution\\Download", name: "Windows 更新缓存", size: 2_147_483_648, modified_time: 1793800000, is_dir: true, category: "system" },
              { path: "C:\\ProgramData\\Microsoft\\Windows\\WER", name: "错误报告", size: 536_870_912, modified_time: 1793700000, is_dir: true, category: "system" },
            ],
          },
        ],
        total_size: 4_617_089_843,
        total_file_count: 6050,
        scan_duration_ms: 1840,
        scan_timestamp: 1794000000,
      };
    case "scan_large_files":
      return [
        { path: "D:\\Games\\DeltaForce\\Game\\pakchunk0.pak", size: 21_474_836_480, modified: 1793000000, risk_level: 1, source_label: "游戏" },
        { path: "C:\\Users\\me\\Videos\\录制\\2026-10-01.mp4", size: 8_589_934_592, modified: 1792000000, risk_level: 1, source_label: "视频" },
      ];
    case "get_winapp2_rule_info":
      return { version: "2026.11", entry_count: 3241, file_size_bytes: 2_411_724, is_bundled: true, effective_path: "C:\\ProgramData\\LunathBox\\winapp2.ini" };
    case "get_drive_list":
      return ["C:", "D:"];
    case "get_game_start_clean_config":
      return { enabled: false };
    case "get_auto_clean_config":
      return { enabled: false, interval_seconds: 1800, threshold_mb: 512, clean_type: "standby" };
    case "get_pagefile_status":
      // 页面文件页：drives / recommendation 缺一个就在渲染时炸（读 null 的 length / map）
      return {
        physical_memory_mb: 81920,
        total_virtual_memory_mb: 97_280,
        pagefile_size_mb: 15_360,
        drives: [{ path: "C:\\pagefile.sys", drive: "C:", mode: "system", initial_mb: 0, max_mb: 0 }],
        recommendation: {
          verdict: "ok",
          suggested_initial_mb: 4096,
          suggested_max_mb: 16384,
          message: "演示模式：由系统托管即可，无需手动调整。",
        },
      };
    case "get_overlay_current_settings":
    case "get_overlay_settings":
      // 悬窗设置：display_items / custom_items 都必须是数组，
      // 否则竖排悬浮窗里 settings.display_items.filter(...) 直接抛 TypeError。
      return {
        _version: 4,
        style: "vertical_panel",
        display_items: [],
        custom_items: [],
        font: "Microsoft YaHei",
        font_color: "#ffffff",
        opacity: 200,
        font_size: 13,
        item_width: 220,
        position_x: null,
        position_y: null,
      };
    case "get_memory_status":
      // 与 Rust MemoryInfo 对齐（单位 MB）：total/available/used/usage_percent
      return { total: 81920, available: jitter(46800, 3000), used: jitter(35120, 3000), usage_percent: jitter(42, 4) };
    case "get_detailed_memory_status": {
      // 两个页面各读一套字段名（MemoryData 的 physical_* / DetailedMemory 的 *_gb），
      // 以前只给了一套，另一套就是 undefined —— 界面直接显示"已用 undefined MB"。
      const usedGb = jitter(29, 4);
      const availGb = jitter(51, 4);
      return {
        total_gb: 80,
        used_gb: usedGb,
        available_gb: availGb,
        percent: jitter(36, 4),
        process_count: 214,
        physical_total: 81920,
        physical_used: usedGb * 1024,
        physical_available: availGb * 1024,
        virtual_total: 97280,
        virtual_used: (usedGb + 8) * 1024,
        virtual_available: (availGb + 7) * 1024,
        working_set_total: 81920,
        working_set_used: usedGb * 1024,
        working_set_available: availGb * 1024,
      };
    }
    case "get_disk_status":
      // 与 Rust DiskInfo 对齐：单盘聚合（name/total_gb/available_gb/used_gb/usage_percent）
      return { name: "Samsung SSD 990 PRO 2TB + WDC WD_BLACK SN850X 1TB", total_gb: 2795, available_gb: jitter(1258, 40), used_gb: jitter(1537, 40), usage_percent: 55 };
    case "get_all_sensors":
      return demoSensorsResponse();
    case "get_thirdparty_tools":
      return [];
    case "get_community_tools":
      return [];
    // 注意：get_announcements / get_recommendations / get_sponsors 需要同源拉取，
    // 走 demoHandleIPC 里的异步分支（ASYNC_REMOTE_CMDS），不在这里同步返回。
    case "get_steam_all_data":
      return demoSteamAllData();
    case "get_steam_user_avatars":
      return [];
    case "get_steam_cover":
      // 演示环境没有本地 Steam 目录：返回 null，前端就不去转换 asset.localhost 协议
      return null;
    case "get_steam_inventory":
      return demoSteamInventory();
    case "get_ads":
      return [];
    case "get_qq_groups":
      return [];
    case "remote_sources":
      return [];
    case "get_system_locale":
      return "zh-CN";
    case "update_advisor_scan":
      // 演示站不做云更新：永远报"已是最新"，界面上不会出现"可更新到 xxx"的橙色标签。
      // 字段名与 Rust UpdateAdvice 的 serde(rename_all = "camelCase") 对齐。
      return {
        appVersion: APP_VERSION,
        appLatest: APP_VERSION,
        appHasUpdate: false,
        gpuDriver: "566.36",
        gpuLatest: "566.36",
        gpuHasUpdate: false,
        gpuUrl: null,
        services: [],
        manifestUpdatedAt: null,
        notes: ["演示模式：已是最新版本。"],
      };
    case "get_displays":
    case "get_crosshair_displays":
      // 显示滤镜页的 DisplayInfo 要 device_name，缺了标题栏会读到 undefined
      return [{
        index: 0,
        name: DEMO_MACHINE.monitor.name,
        device_name: "\\\\.\\DISPLAY1",
        width: 3840,
        height: 2160,
        refresh_rate: 240,
        is_primary: true,
      }];
    case "get_filter_settings":
    case "get_custom_filter_settings":
      return { brightness: 0, contrast: 0, saturation: 0, gamma: 0, temperature: 0, sharpening: 0, digital_vibrance: 0, supported: true };
    case "get_filter_presets":
      return [];
    case "get_icc_presets":
      return [];
    case "get_user_filter_presets":
      return [];
    case "get_eq_presets":
      return [];
    case "get_eq_engine_status":
      return { running: false, pid: null };
    case "get_builtin_eq_presets":
      return demoBuiltinEqPresets();
    // 演示站不执行真实启停自动清理 / 切换显示器，按 Ok(()) 返回 null，
    // 页面不能把空响应当成失败报错（这些命令落在写操作前缀拦截名单之前）。
    case "start_auto_clean":
    case "stop_auto_clean":
    case "set_active_display":
      return null;
    // 局域网传输：挂载时读取的状态/历史给演示空数据；其余收发/发现命令走写操作拦截
    case "cmd_transfer_status":
      return {
        enabled: false,
        protocol: "lan",
        code: null,
        receive_dir: null,
        port: 0,
        transferred_bytes: 0,
        instance_id: null,
        local_ip: null,
      };
    case "cmd_get_lan_transfer_history":
      return [];
    case "scan_startup_items":
      return [];
    case "scan_services":
      return [];
    case "get_active_power_plan":
      return { name: "高性能", guid: "DEMO-PLAN", is_ultimate: true };
    case "get_builtin_power_plans":
      return [];
    case "get_game_mode_get_status":
    case "game_mode_get_status":
      return {
        preset: "default",
        effective_preset: "default",
        manual_enabled: false,
        auto_enabled: false,
        active: false,
        suppressed_count: 0,
        game_running: false,
      };
    case "game_mode_get_config":
      return {
        preset: "default",
        manual_enabled: false,
        auto_enabled: false,
        auto_preset: "default",
      };
    case "auto_get_state":
      // 安全中心：形状必须是 AutoState（config / logs / services …），
      // 页面读 auto.config.enabled，缺 config 就整片渲染失败。
      return {
        config: {
          enabled: false,
          retryMax: 3,
          retryIntervalSec: 30,
          watchAutoclean: false,
          autocleanEveryMin: 30,
          watchServices: false,
          serviceEverySec: 60,
          serviceWatch: [],
        },
        logs: [],
        services: [],
        lastAutocleanAt: 0,
        lastServiceCheckAt: 0,
      };
    case "get_music_files":
      return [];
    case "is_autostart_mode":
      return false;
    case "check_lunathbox_auto_start":
      return false;
    case "get_hotkeys_enabled_cmd":
      return true;
    case "get_overlay_hotkey":
    case "get_crosshair_hotkey":
    case "get_filter_hotkey":
    case "get_autoclicker_hotkey":
    case "get_screenshot_hotkey":
    case "get_long_shot_hotkey":
    case "get_lyrics_btn_hotkey":
    case "get_music_prev_hotkey":
    case "get_music_next_hotkey":
    case "get_music_playpause_hotkey":
      return "";
    case "get_crosshair_status":
      // 准星设置：字段名必须与 CrosshairSettings 完全一致（dot_size / outline_enabled…），
      // 少一个字段预览就算出 NaN，SVG 报 "<line> attribute x1: Expected length, NaN"。
      return {
        enabled: false,
        style: "Cross",
        size: 20,
        thickness: 2,
        color: "#ff0000",
        gap: 0,
        dot_size: 2,
        opacity: 255,
        monitor_index: -1,
        monitor_device_name: null,
        use_custom_image: false,
        custom_image_path: null,
        offset_x: 0,
        offset_y: 0,
        screen_width: 3840,
        screen_height: 2160,
        outline_enabled: false,
        outline_color: "#000000",
        outline_thickness: 1,
      };
    case "get_crosshair_hold_enabled":
      return false;
    case "get_crosshair_hold_key":
      return "";
    case "get_crosshair_hold_delay":
      return 200;
    case "get_game_filter_status":
      // 显示滤镜页：games 必须是数组（页面 setGameFilterGames(result.games) 后 .map 渲染）
      return {
        enabled: false,
        games: [
          { id: "demo-game-1", name: "Counter-Strike 2", process_names: ["cs2.exe"], is_builtin: true },
          { id: "demo-game-2", name: "Delta Force", process_names: ["DeltaForceClient-Win64-Shipping.exe"], is_builtin: true },
        ],
      };
    case "check_gamma_support":
      return { supported: false, reason: "演示模式" };
    case "check_windows_update_state":
      // 两套字段一起给：Windows 更新页与回滚中心读取的字段全部给齐。
      return {
        state: "unknown",
        reason: "演示模式",
        all_disabled: false,
        services_disabled: false,
        policy_set: false,
        scheduler_disabled: false,
        dlls_renamed: false,
      };
    case "check_network_tweak_states":
      return {
        tcp_congestion_optimized: false,
        chimney_offload: false,
        nagle_optimized: false,
        adapter_power_saving_off: false,
        dns_primary: "",
        dns_secondary: "",
      };
    case "scan_drives":
      return [
        { letter: "C:", label: "系统", drive_type: "Fixed", is_hidden: false },
        { letter: "D:", label: "数据", drive_type: "Fixed", is_hidden: false },
      ];
    case "check_pause_update_state":
      return false;
    case "check_defender_state":
      return false;
    case "get_memory_limit_status":
      // 内存限制页：physical_memory_gb 是数字（页面直接 .toFixed(1)），
      // available_options 是数组（页面 .map 渲染预设）。
      return {
        physical_memory_gb: 80,
        physical_memory_mb: 81920,
        current_limit_mb: null,
        available_options: [
          { id: "half", label: "限制一半", limit_gb: 40, min_physical_gb: 8 },
          { id: "quarter", label: "限制四分之一", limit_gb: 20, min_physical_gb: 8 },
        ],
      };
    case "get_cpu_topology":
      // CPU 调度页：physical_cores 是数组（页面 .filter 挑 P 核 / E 核）。
      return {
        cpu_name: DEMO_MACHINE.cpu.name,
        total_physical_cores: 8,
        total_logical_processors: 32,
        has_hybrid_architecture: true,
        physical_cores: Array.from({ length: 8 }, (_, i) => ({
          core_id: i,
          core_type: i < 6 ? "P" : "E",
          logical_processors: i < 6 ? [i * 2, i * 2 + 1] : [i + 12],
          smt_threads: i < 6 ? 2 : 1,
          max_freq_mhz: i < 6 ? 6000 : 3900,
        })),
        system_affinity_mask: 0xffffffff,
      };
    case "get_process_list":
      // 进程列表：数组（页面 .map + 过滤搜索）
      return DEMO_PROCESS_LIST.map((p) => ({ ...p, cpu_usage: jitter(p.cpu_usage, 6) }));
    case "get_hardware_process_snapshot": {
      const totalMemoryBytes = 64 * 1024 * 1024 * 1024;
      return {
        sampled_at_ms: Date.now(),
        sample_window_ms: 250,
        total_memory_bytes: totalMemoryBytes,
        logical_cpu_count: 16,
        total_process_count: DEMO_PROCESS_LIST.length,
        processes: DEMO_PROCESS_LIST.map((p, index) => ({
          pid: p.pid,
          name: p.name,
          cpu_usage_percent: jitter(p.cpu_usage, 4),
          memory_bytes: p.memory_mb * 1024 * 1024,
          memory_percent: (p.memory_mb * 1024 * 1024 * 100) / totalMemoryBytes,
          disk_read_bytes_per_second: 180 * 1024 + index * 64 * 1024,
          disk_write_bytes_per_second: 42 * 1024 + index * 18 * 1024,
        })),
      };
    }
    case "get_saved_rules":
      return [];
    case "get_process_affinity":
      return {
        pid: 0,
        process_name: "",
        affinity_mask: 0xffffffff,
        system_mask: 0xffffffff,
        assigned_logical_processors: Array.from({ length: 32 }, (_, i) => i),
      };
    case "get_disk_health_info":
      // 磁盘健康页：disks 必须是数组（页面 .map 渲染每块盘）
      return {
        disks: DEMO_MACHINE.disk.map((d, i) => ({
          index: i,
          model: d.model,
          media_type: "SSD",
          size_gb: d.size_gb,
          interface_type: d.interface_type,
          health_status: "健康",
          operational_status: "正常",
          temperature_c: 34 + i,
          wear_percentage: 12 + i * 7,
          power_on_hours: 8760 + i * 120,
          power_on_count: 42 + i,
          data_read_bytes: 12_884_901_888 + i,
          data_written_bytes: 8_589_934_592 + i,
          read_errors: 0,
          write_errors: 0,
          status: "正常",
          partition_count: 2,
          serial_number: d.serial_number,
          partition_style: "GPT",
          is_boot_disk: i === 0,
          partitions: [
            {
              drive_letter: i === 0 ? "C:" : "D:",
              total_gb: d.size_gb,
              available_gb: 708 - i * 158,
              used_gb: d.size_gb - (708 - i * 158),
              usage_percent: 38 + i * 3,
              filesystem: "NTFS",
            },
          ],
          total_usage_gb: d.size_gb - (708 - i * 158),
          total_capacity_gb: d.size_gb,
          health_percent: 94 - i * 6,
          is_ssd: true,
        })),
        total_count: DEMO_MACHINE.disk.length,
        healthy_count: DEMO_MACHINE.disk.length,
        warning_count: 0,
        unhealthy_count: 0,
      };
    case "scan_context_menu_items":
      // 右键菜单管理页：数组（页面按分组 .filter / 展开渲染）
      return DEMO_CONTEXT_MENU_ITEMS;
    case "scan_this_pc_items":
      return DEMO_THIS_PC_ITEMS;
    case "sec_scan_ports":
      // 安全中心：监听端口数组
      return DEMO_PORTS;
    case "sec_tamper_state":
      return { entries: [], hostsSha256: "", hostsLines: 0, hostsPath: "", baselineAt: 0, hasBaseline: false, changes: [] };
    case "sec_scan_backdoors":
      return [];
    case "sec_scan_extensions":
      return [];
    case "sec_sensitive_state":
      return { files: [], changes: [], baselineAt: 0, hasBaseline: false };
    case "monitor_new_processes":
      return [];
    case "script_gen_templates":
      return [];
    case "evidence_list":
      return [];
    case "backup_sources":
      return [];
    case "backup_get_config":
      return { sources: [], mode: "copy", maxTotalMb: 20480, maxFileMb: 2048, excludeKeywords: [] };
    case "backup_list":
      return [];
    case "net_guard_snapshot":
      return { at: Date.now(), downKbps: 0, upKbps: 0, processes: [], notes: [] };
    case "net_guard_config":
      return { enabled: false, thresholdKbps: 10240, watchPid: null };
    case "ai_get_config":
      return { enabled: false, baseUrl: "", model: "", timeoutSec: 30 };
    case "push_get_config":
      return { enabled: false, kind: "webhook", chatId: "", webhookUrl: "", tokenFile: "", bootSummary: false };
    case "push_status":
      return { configured: false, lastAt: null, lastOk: false, note: "演示模式" };
    case "brief_config":
      return { autoEnabled: false, hour: 9, pushEnabled: false };
    case "brief_list":
      return [];
    case "brief_today":
      return null;
    case "accel_list":
    case "accel_scan_unfinished":
      // 下载加速页：任务数组（页面 .map / 展开迭代）
      return [];
    case "accel_history":
      return [];
    case "scan_nvidia_recordings":
      // 录制页：folders / videos 都不能少（页面读 .folders 再 map）
      return { folders: [], videos: [] };
    case "get_video_thumbnails":
      return {};
    case "syscheck_boot":
      return {
        verdict: DEMO_VERDICT,
        runs: [{ at: "2026-11-12 09:30", total_ms: 8420, services_ms: 3100, usershell_ms: 2400, loader_ms: 2920, slowest: "服务启动" }],
        avg_ms: 8420,
        note: "演示模式：启动耗时为演示数据。",
      };
    case "syscheck_memory":
      return {
        verdict: DEMO_VERDICT,
        sticks: DEMO_MACHINE.memory.map((m, i) => ({
          slot: `DIMM_${i}`,
          maker: m.manufacturer,
          capacity_gb: m.capacity_gb,
          rated_mts: m.speed_mhz * 2,
          running_mts: m.configured_clock_speed * 2,
          kind: m.memory_type,
        })),
        running_mts: 6400 * 2,
        rated_mts: 6400 * 2,
      };
    case "syscheck_gpu_link":
      return {
        verdict: DEMO_VERDICT,
        cards: [{ name: DEMO_MACHINE.gpu.name, driver: DEMO_MACHINE.gpu.driver_version, current_gen: "PCIe 4.0", current_width: "x16", max_gen: "PCIe 4.0", max_width: "x16" }],
        note: "演示模式：链路信息为演示数据。",
      };
    case "syscheck_hags":
      return { verdict: DEMO_VERDICT, state: "已开启" };
    case "syscheck_mpo":
      return { verdict: DEMO_VERDICT, state: "未开启" };
    case "syscheck_usb":
      return { verdict: DEMO_VERDICT, suspended_disabled: true, device_count: 12, devices: ["USB 根集线器", "USB Composite Device", "USB 大容量存储设备"] };
    case "syscheck_battery":
      return {
        verdict: DEMO_VERDICT,
        laptop: false,
        present: false,
        name: "",
        design_wh: 0,
        full_wh: 0,
        wear_pct: 0,
        charge_pct: 0,
        ac_connected: true,
      };
    case "syscheck_dns":
      return {
        verdict: DEMO_VERDICT,
        rows: [{ alias: "以太网", status: "正常", servers: ["223.5.5.5", "119.29.29.29"] }],
        presets: [
          { id: "ali", label: "阿里 DNS", servers: ["223.5.5.5", "223.6.6.6"] },
          { id: "tencent", label: "腾讯 DNS", servers: ["119.29.29.29", "182.254.116.116"] },
        ],
        note: "演示模式：DNS 信息为演示数据。",
      };
    case "syscheck_nic":
      return {
        verdict: DEMO_VERDICT,
        settings: [
          { alias: "以太网", key: "TcpWindowSize", display_name: "TCP 窗口大小", current: "自动", valid: ["自动", "65535", "131072"] },
          { alias: "WLAN", key: "TcpAckFrequency", display_name: "TCP 应答频率", current: "2", valid: ["1", "2", "4"] },
        ],
        note: "演示模式：网卡设置为演示数据。",
      };
    case "syscheck_refresh":
      return {
        verdict: DEMO_VERDICT,
        modes: [{ device: "\\\\.\\DISPLAY1", friendly: DEMO_MACHINE.monitor.name, width: 3840, height: 2160, hz: 240 }],
        current: "\\\\.\\DISPLAY1",
      };
    case "syscheck_startup":
      // 启动项：entries 必须是数组（页面 .entries.slice(...) / .find）
      return {
        verdict: DEMO_VERDICT,
        entries: [
          { source: "注册表", name: "OneDrive", command: "C:\\Program Files\\Microsoft OneDrive\\OneDrive.exe /background", target: "C:\\Program Files\\Microsoft OneDrive\\OneDrive.exe", resolved: true, target_exists: true, suspicious: false, hits: [], hive: "HKCU", reg_key_path: "Software\\Microsoft\\Windows\\CurrentVersion\\Run", reveal_path: "C:\\Program Files\\Microsoft OneDrive" },
          { source: "启动文件夹", name: "Steam", command: "steam.exe -silent", target: "C:\\Program Files (x86)\\Steam\\steam.exe", resolved: true, target_exists: true, suspicious: false, hits: [], hive: "HKCU", reg_key_path: "..\\..\\..\\..\\Start Menu\\Programs\\Startup", reveal_path: "C:\\Program Files (x86)\\Steam" },
        ],
        total: 2,
        suspicious_count: 0,
        note: "演示模式：启动项为演示数据。",
      };
    case "syscheck_brightness":
      return { verdict: DEMO_VERDICT, supported: false, current: 0, note: "演示模式：桌面端不提供亮度调节。" };
    case "syscheck_runtimes":
      // 运行库：rows 必须是数组（页面 .rows.map）
      return { verdict: DEMO_VERDICT, rows: [], mismatch_count: 0, missing_count: 0, note: "演示模式：运行库信息为演示数据。" };
    case "monitor_snapshot":
      // 监控中心：形状必须是 Snapshot（sample / procs / disks / config …），
      // 页面读 snap.sample.xxx，缺 sample 就整片渲染不出来。
      return {
        sample: DEMO_MONITOR_SAMPLE,
        procs: DEMO_MONITOR_PROCS,
        disks: DEMO_MONITOR_DISKS,
        totalMemGb: 80,
        usedMemGb: 33,
        cpuCores: 32,
        uptimeSec: 86400,
        alerts: [],
        config: {
          pollMs: 2000,
          cpuTempWarn: 85,
          gpuTempWarn: 88,
          memPctWarn: 90,
          diskTempWarn: 70,
          netDownWarnKbps: 0,
          netUpWarnKbps: 0,
          autoRestart: false,
          autoRestartThreshold: 0,
          autoRestartWhitelist: [],
        },
      };
    case "monitor_history":
      return demoMonitorHistory();
    case "monitor_get_config":
    case "monitor_set_config":
      return {
        pollMs: 2000,
        cpuTempWarn: 85,
        gpuTempWarn: 88,
        memPctWarn: 90,
        diskTempWarn: 70,
        netDownWarnKbps: 0,
        netUpWarnKbps: 0,
        autoRestart: false,
        autoRestartThreshold: 0,
        autoRestartWhitelist: [],
      };
    case "monitor_known_processes":
      return [];
    case "monitor_alerts":
      return [];
    case "monitor_top_processes":
      return DEMO_PROCESS_LIST.map((p) => ({
        pid: p.pid,
        name: p.name,
        exe: p.exe_path,
        cpu: p.cpu_usage,
        cpuRaw: p.cpu_usage,
        memMb: p.memory_mb,
        diskReadMbs: 0,
        diskWriteMbs: 0,
        startTime: 1794000000,
      }));
    case "monitor_leaks":
      return [];
    case "monitor_fan_sensors":
      return [];
    case "battery_info":
      return { present: false, name: "", chargePct: 0, isCharging: false, acConnected: true, designWh: 0, fullWh: 0, cycleCount: 0 };
    case "battery_history":
      return [];
    case "charge_guard_get":
      return { enabled: false, warnLow: 20, stopHigh: 15 };
    case "get_isolation_state":
    case "get_affinity_topology":
      // 核心隔离面板要 cores/online/isolated，回滚中心要 isolated_mask/modified_processes：
      // 缺一个就会在那边读 undefined 的属性。两套都给。
      return {
        cores: DEMO_MACHINE.cpu.threads,
        online: [],
        isolated: [],
        isolated_mask: 0,
        modified_processes: [],
      };
    case "get_game_optimize_configs":
    case "get_game_auto_optimize_status":
      return [];
    case "get_game_win_key_status":
      return { enabled: false, supported: true };
    case "get_dlss_preset_status":
    case "get_dlss_settings_status":
      return { available: false, reason: "演示模式不支持 DLSS 写入" };
    case "get_injected_resolutions":
      return [];
    case "get_delta_passwords":
      return [];
    case "get_df_stats_cached_data":
    case "check_df_stats_login":
      return { logged_in: false };
    case "cmd_get_proxy_port":
      return 0;
    case "music_get_playback_source":
      return "netease";
    case "music_get_login_statuses":
      return {};
    case "music_search":
    case "kugou_search":
    case "qq_search":
    case "migu_search":
    case "qishui_search":
    case "music_simi_song":
    case "music_recommend_songs":
      return demoMusicSongs();
    case "music_artist_search":
    case "kugou_artist_search":
    case "qq_artist_search":
    case "migu_artist_search":
    case "qishui_search_artists":
      return [{ id: "demo-artist-1", name: "Lunath Demo", pic_url: "", provider: "netease" }];
    case "music_artist_songs":
    case "kugou_artist_songs":
    case "qq_artist_songs":
    case "migu_artist_songs":
      return demoMusicSongs();
    case "music_artist_detail":
      return { id: "demo-artist-1", name: "Lunath Demo", brief_desc: "演示模式：歌手简介。" };
    case "music_artist_albums":
    case "music_artist_mvs":
    case "music_playlist_search":
    case "kugou_playlist_search":
    case "qq_playlist_search":
    case "migu_playlist_search":
    case "qishui_search_playlists":
      return [];
    case "music_album_detail":
      return [
        { id: "demo-album-1", name: "演示专辑", cover: "", publish_time: 1794000000, song_count: 2, artist_name: "Lunath Demo" },
        demoMusicSongs(),
      ];
    case "music_user_playlist":
    case "kugou_user_playlists":
    case "qq_user_playlists":
    case "migu_user_playlists":
    case "qishui_user_playlists":
    case "music_recommend_resource":
    case "migu_recommend_playlists":
    case "kugou_rank_list":
    case "qq_rank_list":
    case "migu_rank_list":
      return [demoMusicPlaylist()];
    case "music_playlist_detail":
      return demoMusicPlaylist();
    case "music_playlist_tracks":
    case "kugou_playlist_tracks":
    case "qq_playlist_tracks":
    case "migu_playlist_tracks":
    case "qishui_playlist_tracks":
      return [demoMusicPlaylist(), demoMusicSongs()];
    case "music_playlist_tracks_range":
    case "kugou_playlist_tracks_range":
    case "qq_playlist_tracks_range":
    case "migu_playlist_tracks_range":
    case "kugou_rank_songs":
    case "qq_rank_songs":
    case "migu_rank_songs":
      return demoMusicSongs();
    case "music_likelist":
    case "kugou_liked_hashes":
    case "qq_liked_hashes":
      return [];
    case "music_lyric":
    case "kugou_lyric":
    case "qq_lyric":
    case "migu_lyric":
    case "qishui_lyric":
      return { lyric: "[00:00.00]演示歌词", translation: "", roma: "", yrc: "" };
    case "music_song_url":
    case "kugou_song_url":
    case "qq_song_url":
    case "migu_song_url":
    case "qishui_song_url":
      return {
        url: null,
        playable: false,
        trial: false,
        level: "standard",
        quality: "标准",
        br: 0,
        reason: "演示模式不播放真实音频",
      };
    case "music_song_comments":
      return { comments: [], total: 0, more: false };
    case "music_mv_url":
      return "";
    case "music_window_status":
      return false;
    case "qishui_feed_modes":
      return [];
    case "qishui_deps_status":
      return {
        ready: false,
        node_ready: false,
        bdms_ready: false,
        node_source: "",
        bdms_source: "",
        downloading: false,
      };
    case "qishui_feed":
      return demoMusicSongs();
    case "music_login_status":
    case "kugou_login_status":
    case "qq_login_status":
    case "migu_login_status":
    case "qishui_status":
      return demoMusicLogin();
    case "verify_local_covers":
      return [];
    case "bsod_collect_evidence":
      return {
        system: {
          caption: "Microsoft Windows 11 Pro",
          version: "10.0.22631",
          build: "22631",
          arch: "x64",
          install_date: "2025-01-01",
          last_boot: "2026-11-12 09:00:00",
          mem_total: 85_899_345_920,
          mem_free: 48_000_000_000,
          cpu_name: DEMO_MACHINE.cpu.name,
          cpu_cores: DEMO_MACHINE.cpu.cores,
          cpu_threads: DEMO_MACHINE.cpu.threads,
          machine_vendor: DEMO_MACHINE.motherboard.system_manufacturer,
          machine_model: DEMO_MACHINE.motherboard.system_model,
        },
        config: {
          crash_dump_enabled: 1,
          dump_file: "C:\\Windows\\MEMORY.DMP",
          pagefile_alloc_mb: 0,
          pagefile_current_mb: 15_360,
          pagefile_name: "C:\\pagefile.sys",
        },
        events: [],
        dumps: [],
        crashes: [],
        findings: [],
        summary: {
          status: "ok",
          headline: "未发现蓝屏记录",
          sub: "演示模式：无真实系统日志或转储读取。",
          count_crashes: 0,
          count_whea_events: 0,
          count_suspects: 0,
          count_dumps_ok: 0,
        },
        errors: [],
        generated_at: new Date().toISOString(),
      };
    case "autoclean_view":
      return {
        config: {
          enabled: false,
          every_days: 3,
          startup_delay_secs: 120,
          item_ids: [],
          also_shader_cache: false,
          min_free_mb: 100,
        },
        options: [],
        logs: [],
        last_run: 0,
        note: "演示模式：不执行真实清理。",
      };
    case "temp_view":
      return {
        config: {
          enabled: false,
          cpu_limit: 88,
          gpu_limit: 83,
          cooldown_secs: 180,
          auto_low_priority: false,
        },
        running: false,
        events: [],
        sensor_ready: false,
        note: "演示模式：不读取真实温度。",
      };
    case "env_view":
      return { items: [], applied_count: 0, note: "演示模式" };
    case "disk_space_rows":
      return [{ mount: "C:", total: 2_000_000_000_000, free: 760_000_000_000, used_pct: 62 }];
    case "gametimer_state":
      return { running: false, ends_at: 0, action: "notify" };
    case "text_tool": {
      const a = args as { text?: unknown } | undefined;
      return typeof a?.text === "string" ? a.text : "";
    }
    case "get_startup_item_icon":
      return "";
    case "fetch_update_api": {
      const payload = {
        tag_name: `v${APP_VERSION}`,
        name: `Lunath Box ${APP_VERSION}`,
        body: "",
        assets: [],
        published_at: "2026-11-12T00:00:00Z",
        html_url: "",
      };
      return JSON.stringify(payload);
    }
    case "cmd_enable_remote_monitor":
    case "cmd_disable_remote_monitor":
      return { ip: null, port: 0, code: null, url: null, enabled: false, style: 0 };
    case "schedule_monitor_off":
    case "turn_monitor_off_now":
      return {
        scheduled: false,
        remaining_seconds: 0,
        target_minutes: 0,
        last_off_at: null,
        last_trigger: null,
      };
    case "ping_monitor_probe":
      return 24;
    case "resize_vertical_overlay":
    case "vertical_overlay_ready":
    case "show_window":
      return null;
    default:
      return undefined;
  }
}

// ─── 演示站的固定业务数据 ──────────────────────────────────────────────
// 官网在线体验是纯静态页面：既没有 Rust 后端，也不该去连真实服务器
// （跨域必然被浏览器拦下，控制台一屏红字 —— 用户截图里那堆报错就是这么来的）。
// 下面这些数据与真实接口同构，让每个页面看起来都正常，而不是一片"获取失败"。

/**
 * 演示公告响应：优先用同源拉到的官方公告，拉不到（或官方没配）才回退内置演示公告。
 *
 * 官方公告非空时完全按官方的来（源行显示"来自 box.lunath.cn"）；
 * 回退时 source 标成 "demo" 且不填 host —— 界面上的来源行会整行留空，
 * 既不谎称"来自官网"，也不把错误/URL 甩给用户。
 */
export async function demoAnnouncementsResponse() {
  const remote = await fetchDemoJson<{ version?: number; announce_list?: DemoAnnouncement[] }>("notice.json");
  void prefetchDemoChangelog();
  const list = Array.isArray(remote?.announce_list)
    ? remote!.announce_list!.filter(
        (a) => a && typeof a.title === "string" && a.title.trim() && typeof a.content === "string",
      )
    : [];
  if (list.length > 0) {
    return {
      version: 1,
      announce_list: list,
      source: "server",
      stale: false,
      host: "box.lunath.cn",
      fetched_at_ms: Date.now(),
      error: "",
    };
  }

  // 官方公告为空：公告条目改为「真同步」——同源拉官方 changelog.json，
  // 把最新版本的更新条目作为一条公告展示（版本号与更新日志页一致），
  // 再补一条演示身份说明。changelog 也拉不到时才回退纯演示说明。
  const fallback = await demoChangelogAnnouncement();
  return {
    version: 1,
    announce_list: fallback,
    source: "demo",
    stale: false,
    host: "",
    fetched_at_ms: Date.now(),
    error: "",
  };
}

/**
 * 演示公告兜底：优先用官方 changelog.json 的最新版本条目生成一条真同步公告，
 * 加一条演示身份说明；changelog 拉不到时只保留演示说明。
 */
async function demoChangelogAnnouncement(): Promise<DemoAnnouncement[]> {
  const now = Date.now();
  const day = 24 * 60 * 60 * 1000;
  const stamp = (msAgo: number) =>
    new Date(now - msAgo).toLocaleString("zh-CN", { hour12: false }).replace(/\//g, "-");
  const demoNote: DemoAnnouncement = {
    title: "在线演示说明",
    content:
      "你现在看到的是 Lunath Box 的网页演示版：数据为演示数据，涉及系统修改、驱动安装、下载一类的操作不会真正执行。\n完整功能请下载安装客户端体验。",
    important: false,
    create_time: stamp(6 * day),
  };
  try {
    const changelog = await fetchDemoJson<{
      version?: string;
      date?: string;
      groups?: { label?: string; items?: string[] }[];
    }[]>("changelog.json");
    const latest = Array.isArray(changelog) ? changelog[0] : undefined;
    if (latest && typeof latest.version === "string") {
      const items = (latest.groups ?? [])
        .flatMap((g) => g.items ?? [])
        .filter((s) => typeof s === "string" && s.trim())
        .slice(0, 6);
      const content = items.length > 0
        ? "本次更新：\n" + items.map((s) => "· " + s).join("\n")
        : "完整更新内容见官网更新日志页。";
      return [
        {
          title: `Lunath Box ${latest.version} 已发布`,
          content,
          important: true,
          create_time: stamp(day),
        },
        demoNote,
      ];
    }
  } catch {
    // changelog 拉不到 → 只留演示说明
  }
  return [demoNote];
}

/** 演示官方推荐响应：优先同源拉官方列表，拉不到回退内置列表 */
export async function demoRecommendationsResponse(): Promise<DemoRecommendation[]> {
  const remote = await fetchDemoJson<{ items?: DemoRecommendation[] }>("recommendations.json");
  const items = Array.isArray(remote?.items) ? remote!.items! : [];
  const list = items.filter((i) => i && typeof i.name === "string" && i.name.trim() && typeof i.url === "string" && i.url.trim());
  return list.length > 0 ? list : demoRecommendations();
}

/**
 * 演示赞助配置响应：优先同源拉官方 sponsors.json（收款码地址 + 赞助者列表），
 * 拉不到回退内置（空列表 + 空收款码 → 前端回退随包内置的两张收款码图）。
 */
export async function demoSponsorsResponse() {
  const remote = await fetchDemoJson<DemoSponsors>("sponsors.json");
  const list = Array.isArray(remote?.list)
    ? remote!.list!.filter((s) => s && typeof s.name === "string" && s.name.trim())
    : [];
  const total = list.reduce((sum, s) => {
    const n = Number.parseFloat(String(s.amount ?? "").replace(/[^\d.]/g, ""));
    return sum + (Number.isFinite(n) ? n : 0);
  }, 0);
  return {
    update_time: String(remote?.update_time || ""),
    list,
    total_amount: String(total),
    wechat_qr: String(remote?.wechat_qr || ""),
    alipay_qr: String(remote?.alipay_qr || ""),
  };
}

/** 演示公告：绝不能为空，否则公告弹窗只剩一行来源说明（用户看到的"只有来自没内容"） */
/** 演示官方推荐：有它才不会落到"内置列表"那种兜底文案上 */
export function demoRecommendations() {
  return [
    { name: "Watt Toolkit", desc: "Steam++ 全能网络加速工具，开源免费，支持 GitHub / Steam 等加速。", icon: "watt-toolkit", url: "https://steampp.net/", cat: "network" },
    { name: "Pyisland", desc: "Windows 灵动岛新时代，把系统状态做成现代控制中心。", icon: "pyisland", url: "https://pyisland.com/", cat: "look" },
    { name: "图吧工具箱", desc: "WinUI 3 原生、完全免费的 PC 硬件检测利器。", icon: "tuba", url: "https://tubawinui3.cn/", cat: "monitor" },
    { name: "OBS Studio", desc: "免费开源的录屏与直播推流软件。", icon: "obs", url: "https://obsproject.com/download", cat: "capture" },
    { name: "Wallpaper Engine", desc: "在 Windows 桌面上使用动态壁纸。", icon: "wallpaper", url: "https://www.wallpaperengine.io/zh-hans", cat: "look" },
    { name: "TieZ", desc: "开源美观的剪贴板工具。", icon: "tiez", url: "https://tiez.name666.top/zh/", cat: "input" },
  ];
}

/** 演示 Steam 数据：以前这条命令落到 null，Steam 页读 result.users 直接抛 TypeError */
export function demoSteamAllData() {
  return {
    install_info: { installed: true, install_path: "C:\\Program Files (x86)\\Steam", is_running: true },
    users: [
      {
        steam_id64: "76561198000000001",
        account_name: "lunath_demo",
        persona_name: "Lunath（演示账号）",
        most_recent: true,
        remember_password: true,
        timestamp: 1794000000,
        avatar_url: null,
        avatar_medium_url: null,
        avatar_full_url: null,
      },
      {
        steam_id64: "76561198000000002",
        account_name: "demo_alt",
        persona_name: "小号（演示）",
        most_recent: false,
        remember_password: false,
        timestamp: 1793000000,
        avatar_url: null,
        avatar_medium_url: null,
        avatar_full_url: null,
      },
    ],
    libraries: [
      { index: 0, path: "C:\\Program Files (x86)\\Steam", label: "Steam 主库", total_size: 2000398934016, free_size: 687194767360, apps: ["730", "570", "271590"] },
    ],
    games: [
      { app_id: 730, name: "Counter-Strike 2", install_dir: "Counter-Strike Global Offensive", library_path: "C:\\Program Files (x86)\\Steam", size_on_disk: 38654705664, state_flags: 4, last_updated: 1794000000, last_owner: "76561198000000001", build_id: 16000000, bytes_to_download: 0, bytes_downloaded: 0, playtime_minutes: 12840, last_played: 1794000000 },
      { app_id: 570, name: "Dota 2", install_dir: "dota 2 beta", library_path: "C:\\Program Files (x86)\\Steam", size_on_disk: 53687091200, state_flags: 4, last_updated: 1792000000, last_owner: "76561198000000001", build_id: 15000000, bytes_to_download: 0, bytes_downloaded: 0, playtime_minutes: 3020, last_played: 1791000000 },
      { app_id: 271590, name: "Grand Theft Auto V", install_dir: "Grand Theft Auto V", library_path: "C:\\Program Files (x86)\\Steam", size_on_disk: 107374182400, state_flags: 4, last_updated: 1789000000, last_owner: "76561198000000002", build_id: 14000000, bytes_to_download: 0, bytes_downloaded: 0, playtime_minutes: 960, last_played: 1788000000 },
    ],
  };
}

/** 演示库存：source 必须是 "online"/"cache"/"none" 之一，error 必须是 null（否则页面显示报错） */
export function demoSteamInventory() {
  return {
    source: "online" as const,
    steam_running: true,
    current_user: { steam_id64: "76561198000000001", account_name: "lunath_demo", persona_name: "Lunath（演示账号）" },
    stats: { total: 3, installed: 3, not_installed: 0, total_playtime_minutes: 16820 },
    games: [
      { app_id: 730, name: "Counter-Strike 2", installed: true, playtime_minutes: 12840, last_played: 1794000000, size_on_disk: 38654705664, install_dir: "Counter-Strike Global Offensive", library_path: "C:\\Program Files (x86)\\Steam" },
      { app_id: 570, name: "Dota 2", installed: true, playtime_minutes: 3020, last_played: 1791000000, size_on_disk: 53687091200, install_dir: "dota 2 beta", library_path: "C:\\Program Files (x86)\\Steam" },
      { app_id: 271590, name: "Grand Theft Auto V", installed: true, playtime_minutes: 960, last_played: 1788000000, size_on_disk: 107374182400, install_dir: "Grand Theft Auto V", library_path: "C:\\Program Files (x86)\\Steam" },
    ],
    error: null,
  };
}

/**
 * 演示更新日志：优先返回同源拉到的真实管理端 changelog.json 条目，
 * 拉不到时回退随客户端内置的真实 14.4.0 日志（不再使用写死日期和假条目的占位数据）。
 */
const DEMO_VERSION = APP_VERSION;
type DemoRemoteLogItem = {
  version?: string;
  date?: string;
  badge?: string;
  groups?: { label?: string; items?: string[] }[];
  body?: string;
};
let remoteDemoLogs: DemoRemoteLogItem[] | null = null;
let remoteDemoLogsInflight: Promise<void> | null = null;

function prefetchDemoChangelog(): Promise<void> {
  if (remoteDemoLogsInflight) return remoteDemoLogsInflight;
  remoteDemoLogsInflight = (async () => {
    try {
      const list = await fetchDemoJson<DemoRemoteLogItem[]>("changelog.json");
      if (Array.isArray(list)) {
        const valid = list.filter((e) => e && typeof e.version === "string" && e.version.trim());
        if (valid.length) remoteDemoLogs = valid;
      }
    } catch {
      /* 拉取失败保持内置真实兜底 */
    } finally {
      remoteDemoLogsInflight = null;
    }
  })();
  return remoteDemoLogsInflight;
}

export function demoChangelog() {
  if (remoteDemoLogs && remoteDemoLogs.length > 0) {
    return remoteDemoLogs.map((e, i) => ({
      version: String(e.version || DEMO_VERSION).replace(/^v+/i, ""),
      date: String(e.date || ""),
      badge: e.badge || (i === 0 ? "最新" : "更新"),
      latest: i === 0,
      ...(e.groups ? { groups: e.groups } : {}),
      ...(e.body ? { body: e.body } : {}),
    }));
  }
  return bundledLatestChangelog.map((e, i) => ({
    version: String(e.version || DEMO_VERSION).replace(/^v+/i, ""),
    date: e.date,
    badge: i === 0 ? "最新" : "更新",
    latest: i === 0,
    groups: e.groups,
  }));
}


/**
 * 演示模式的假 HTTP 层。
 *
 * site.ts 的 fetchBox 在演示构建里只走这里，不再发真实请求：
 * 命中已知路径返回固定 JSON，未命中返回 null 让调用方走内置兜底。
 */
export function demoHttpResponse(path: string): Response | null {
  const route = path.split("?")[0];
  // 只实现 fetchBox 调用方真正用到的部分（ok / status / json / text），
  // 不依赖全局 Response —— 纯静态演示构建与单元测试环境里都更稳。
  const json = (data: unknown) =>
    ({
      ok: true,
      status: 200,
      statusText: "OK",
      json: async () => data,
      text: async () => JSON.stringify(data),
    }) as unknown as Response;

  switch (route) {
    // 客户端只用这三个背景字段；演示站一律留空，走随包内置的默认壁纸（预设1）
    case "/config/site.json":
      return json({
        update_time: "2026-11-12",
        home_background_url: "",
        startup_background_url: "",
        background_images: [],
      });
    // 收款码留空 → 前端回退随包内置的两张（演示不该展示真实收款码）
    case "/config/sponsors.json":
      return json({ update_time: "2026-11-12", wechat_qr: "", alipay_qr: "", list: [] });
    case "/config/changelog.json":
      void prefetchDemoChangelog();
      return json(demoChangelog());
    // ── 云更新在演示站彻底关闭 ──
    // tag_name 固定 = 当前版本：compareVersions() 恒为 false，
    // 于是界面永远显示"已是最新版本"，不会出现"发现新版本"提示与下载按钮。
    case "/api/releases/latest":
      return json({
        tag_name: `v${APP_VERSION}`,
        name: `Lunath Box ${APP_VERSION}`,
        body: "",
        assets: [],
        published_at: `${(remoteDemoLogs?.[0]?.date || bundledLatestChangelog[0]?.date || "2026-12-25")}T00:00:00Z`,
        html_url: "",
      });
    case "/api/releases":
      return json([]);
    case "/api/feedback":
      return json({ ok: true, id: 1001 });
    // 改枪码：演示不连后端，但要有像样的数据（分类 / 枪械 / 改枪码三步都走通）
    case "/api/categories":
      return json([
        { id: 1, name: "突击步枪", icon: "rifle", sort_order: 1, loadout_count: 2 },
        { id: 2, name: "狙击步枪", icon: "sniper", sort_order: 2, loadout_count: 1 },
        { id: 3, name: "冲锋枪", icon: "smg", sort_order: 3, loadout_count: 1 },
      ]);
    case "/api/loadouts":
      return json({
        data: [
          { id: 101, category_id: 1, weapon_name: "M4A1", code: "M4A1-演示配装-0117-A2", description: "演示用配装：稳、好压枪，适合中距离对枪。", cost: 285000, author: "Lunath", likes: 128, status: "approved", created_at: "2026-11-10 20:15", category_name: "突击步枪" },
          { id: 102, category_id: 1, weapon_name: "AKM", code: "AKM-演示配装-0087-B7", description: "演示用配装：腰射流，压枪要求高。", cost: 246000, author: "Lunath", likes: 96, status: "approved", created_at: "2026-11-09 18:02", category_name: "突击步枪" },
          { id: 103, category_id: 2, weapon_name: "SR-25", code: "SR25-演示配装-0042-C1", description: "演示用配装：半自动点射，配件走轻量。", cost: 412000, author: "Lunath", likes: 74, status: "approved", created_at: "2026-11-08 21:40", category_name: "狙击步枪" },
        ],
        total: 3,
        page: 1,
        totalPages: 1,
      });
    case "/api/weapons/1":
      return json([{ weapon_name: "M4A1", count: 2 }, { weapon_name: "AKM", count: 1 }, { weapon_name: "SCAR-H", count: 1 }]);
    case "/api/weapons/2":
      return json([{ weapon_name: "SR-25", count: 1 }, { weapon_name: "M700", count: 1 }]);
    case "/api/weapons/3":
      return json([{ weapon_name: "Vector", count: 1 }, { weapon_name: "MP5", count: 1 }]);
    default:
      // 枪械列表按类别 id 走前缀匹配，其它 id 给空数组
      if (route.startsWith("/api/weapons/")) return json([]);
      // 未知接口返回 null，由调用方显式走内置兜底，不用万能对象吞掉缺失 mock。
      return null;
  }
}

/**
 * 需要同源拉取官方数据的命令：这些要走异步，因此不能落在同步的 demoReadOnlyMock 里。
 *
 * 只有"公告 / 官方推荐 / 赞助码"三样进这个名单 —— 它们是演示站需要与官网保持一致的内容，
 * 其余一律保持同步返回，避免给每个调用方都塞一个 Promise。
 */
const ASYNC_REMOTE_CMDS = new Set(["get_announcements", "get_recommendations", "get_sponsors"]);

/**
 * 演示模式 IPC 主入口：返回 true 表示已由演示层处理。
 *
 * value 允许是 Promise —— mockIPC 的回调可以返回 Promise，
 * 调用方 invoke() 拿到的是 resolve 后的值，行为与真实后端一致。
 */
export function demoHandleIPC(cmd: string, args?: unknown): { handled: boolean; value?: unknown } {
  if (!isDemoMode()) return { handled: false };
  // 插件通道（store / event / dialog 等）由 main.tsx 现有 mock 继续负责
  if (cmd.startsWith("plugin:")) return { handled: false };

  // 同源拉取官方数据的命令：走异步分支
  if (ASYNC_REMOTE_CMDS.has(cmd)) {
    switch (cmd) {
      case "get_announcements":
        return { handled: true, value: demoAnnouncementsResponse() };
      case "get_recommendations":
        return { handled: true, value: demoRecommendationsResponse() };
      case "get_sponsors":
        return { handled: true, value: demoSponsorsResponse() };
    }
  }

  // 显式只读/演示数据优先于前缀拦截；写命令若没有显式配置，再走拦截清单。
  const ro = demoReadOnlyMock(cmd, args);
  if (ro !== undefined) return { handled: true, value: ro };

  if (BLOCKED_EXACT.has(cmd)) return { handled: true, value: null };
  if (BLOCKED_WITH_ERROR.has(cmd)) {
    return { handled: true, value: Promise.reject(new Error(DEMO_WRITE_BLOCKED_MESSAGE)) };
  }
  if (BLOCKED_PREFIXES.some((p) => cmd.startsWith(p))) {
    return { handled: true, value: Promise.reject(new Error(DEMO_WRITE_BLOCKED_MESSAGE)) };
  }

  // 未显式覆盖的命令交给 browser-mock 统一报错，避免把缺失 mock 伪装成空数据。
  return { handled: false };
}
