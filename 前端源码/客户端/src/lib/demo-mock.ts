/**
 * 演示模式 IPC 层（官网在线体验专用构建）。
 *
 * 纯浏览器环境（无 __TAURI_INTERNALS__）下由 main.tsx 启用。
 * 原则：
 * - 只读查询返回一套固定的"顶配演示机"数据（i9-14900K / RTX 4090 / 64GB DDR5），
 *   数值带轻微随机波动，看起来是活的；
 * - 一切会改系统/发网络请求/读真实磁盘的操作一律拦截，
 *   返回 DEMO_BLOCKED，界面据此提示"在线演示不可用，请下载客户端体验完整功能"；
 * - 主题、界面风格、准星预览、设置开关等纯前端能力原样可用。
 */

import { IS_DEMO_BUILD } from "@/lib/build-flags";
import { APP_VERSION } from "@/lib/app-version";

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

/** 演示模式拦截标记：界面可据此把写操作按钮置灰或提示 */
export const DEMO_BLOCKED = Symbol("demo-blocked");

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
  { name: "在此处打开 PowerShell 窗口", verb: "open", command: "powershell.exe -NoLogo", hive: "HKCR", category: "目录背景", reg_path: "\\shell\\PowerShell", icon: "", is_hidden: false },
  { name: "Git GUI Here", verb: "open", command: "git.exe gui", hive: "HKCR", category: "目录背景", reg_path: "\\shell\\Git GUI", icon: "", is_hidden: false },
  { name: "用 7-Zip 打开", verb: "open", command: "7z.exe", hive: "HKCR", category: "压缩文件", reg_path: "\\shellex\\ContextMenuHandlers\\7-Zip", icon: "", is_hidden: false },
  { name: "在桌面创建快捷方式", verb: "open", command: "explorer.exe shell:::{21AB325B-7F8C-4C3A-9F9C-5F1A0E3B4E2D}", hive: "HKCR", category: "所有文件", reg_path: "\\shell\\New", icon: "", is_hidden: false },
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
function demoHardware() {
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

/**
 * 演示模式下被拦截的命令前缀/清单：改系统、下载、真实 IO 一律挡下。
 * 拦截返回 undefined，调用方 invoke 不会报错（mock IPC 返回 null 即成功），
 * 界面上由各页面的"应用/保存"按钮执行后走正常提示流程，
 * 再由 demo 模式的横幅说明这是演示环境。
 */
const BLOCKED_EXACT = new Set([
  // 演示站不能进分体式下载器小窗（未知命令会返回真值空对象，Boolean() 误判为 true）
  "is_downloader_mode",
  // 云更新在演示站彻底关闭：检查更新 / 下载 / 安装一律不执行，
  // 演示界面不该出现"发现新版本"提示或下载按钮。
  "check_update_and_show", "download_update", "install_update",
  "mark_pending_install", "clear_pending_install", "cancel_download",
  "open_system_browser", "exit_app", "minimize_to_tray", "restart_app",
  "take_screenshot", "take_long_screenshot", "capture_screen",
  "ocr_recognize", "start_disk_benchmark", "start_speedtest",
  "start_ping_monitor", "start_keyboard_probe", "start_mouse_probe",
  "df_stats_qr_gen", "df_stats_qr_poll", "df_stats_qr_wx_gen", "df_stats_qr_wx_poll",
  "qishui_qr_get", "qishui_qr_check", "music_login_qr_key", "music_login_qr_create", "music_login_qr_check",
  "import_local_music", "import_local_music_folder",
]);

/**
 * 前缀拦截里的"只读查询"白名单。
 *
 * scan_* 被 BLOCKED_PREFIXES 一律挡成 null 是为了防止演示模式真去扫用户的磁盘，
 * 但这些命令本身是只读的，返回 null 会让页面拿到 null 直接抛
 * "Cannot read properties of null (reading 'length')"（清理页 / 垃圾清理页就是这样崩的）。
 * 这里给它们固定演示数据：既没有真实扫描，界面也不会崩。
 */
const READ_ONLY_OVERRIDES = new Set([
  "scan_storage_items",
  "scan_junk_categories",
  "scan_large_files",
  "scan_drives",
  "scan_startup_items",
  "scan_services",
  // 下面这些同样是"只读查询"，但名字撞上了写操作前缀（scan_ / sec_ / accel_ …），
  // 不加进白名单就会被前缀拦截成 null，页面拿到 null 再 .map/.filter 直接抛。
  "scan_context_menu_items",
  "scan_this_pc_items",
  "scan_nvidia_recordings",
  "sec_scan_ports",
  "sec_scan_backdoors",
  "sec_scan_extensions",
  "sec_tamper_state",
  "sec_sensitive_state",
  "script_gen_templates",
  "accel_list",
  "accel_scan_unfinished",
  "accel_history",
  "evidence_list",
  "backup_sources",
  "backup_get_config",
  "backup_list",
]);

const BLOCKED_PREFIXES = [
  "apply_", "restore_", "set_", "save_", "delete_", "clean_", "clear_", "optimize_",
  "scan_", "enable_", "disable_", "start_", "stop_", "toggle_", "uninstall_", "repair_",
  "run_", "backup_", "evidence_", "sec_", "fix_", "batch_", "export_", "accel_",
  "inject_", "remove_", "rebuild_", "trim_", "unhide_", "script_gen_", "auto_run_",
  "add_", "submit_", "select_", "pick_", "open_", "reveal_", "check_pawnio",
];

/** 演示模式只读白名单：这些命令返回固定演示数据或空集合 */
function readOnlyMock(cmd: string): unknown {
  switch (cmd) {
    case "get_hardware":
    case "get_hardware_info":
      return demoHardware();
    case "get_cpu_load":
      return jitter(23, 9);
    case "get_gpu_info":
    case "get_gpu_status":
      return [{ ...DEMO_MACHINE.gpu, temperature: 38 + Math.round(Math.random() * 4), usage: jitter(12, 8) }];
    case "get_gpu_list":
    case "get_gpu_options":
      return [DEMO_MACHINE.gpu.name];
    case "get_overlay_hardware_data": {
      // 悬窗实时传感器：带波动的顶配数据，让硬件页看起来是活的
      const wobble = (base: number, spread: number) =>
        Math.max(0, Math.round((base + (Math.random() * 2 - 1) * spread) * 10) / 10);
      return {
        cpu_usage: wobble(24, 14),
        cpu_temp: wobble(52, 8),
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
        style: "default",
        display_items: [],
        custom_items: [],
        font: "微软雅黑",
        font_color: "#ffffff",
        opacity: 0.85,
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
      return { cpu_temp: 42 + Math.round(Math.random() * 3), gpu_temp: 38 + Math.round(Math.random() * 3), cpu_fan: 1180, gpu_fan: 980, available: true };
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
      return { running: false, available: false, reason: "演示模式不支持音频引擎" };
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
      return { supported: true, active: false, preset: "standard", effective_preset: "standard", reason: "" };
    case "game_mode_get_config":
      return { preset: "standard", auto: false, notify: false };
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
      return { enabled: false };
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
      // 两套字段一起给：Windows 更新页读 state，回滚中心读 all_disabled / services_disabled / dlls_renamed
      return { state: "unknown", reason: "演示模式", all_disabled: false, services_disabled: false, dlls_renamed: false };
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
      return { paused: false };
    case "check_defender_state":
      return { available: false, reason: "演示模式" };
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
        note: "演示模式：网卡设置��演示数据。",
      };
    case "syscheck_refresh":
      return {
        verdict: DEMO_VERDICT,
        modes: [{ device: "\\\\.\\DISPLAY1", friendly: "ROG Swift OLED PG27AQDM", width: 3840, height: 2160, hz: 240 }],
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
    case "monitor_set_config":
      return { cpuTempWarn: 85, gpuTempWarn: 88, memPctWarn: 90, diskTempWarn: 70 };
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
    case "music_login_status":
    case "qishui_status":
      return { provider: "demo", logged_in: false, user_id: "", nickname: "", avatar: "", vip_type: 0, vip_level: "", is_vip: false, is_svip: false };
    case "music_get_login_statuses":
      return {};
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

/** 演示更新日志：版本号与演示构建一致，关于页的"当前版本更新内容"不会是空的 */
const DEMO_VERSION = APP_VERSION;

export function demoChangelog() {
  return [
    {
      version: DEMO_VERSION,
      date: "2026-11-12",
      badge: "最新",
      latest: true,
      groups: [
        { label: "新增", items: ["官方推荐列表支持分类与搜索", "硬件页新增显卡重命名与显存占用明细"] },
        { label: "优化", items: ["启动速度与内存占用进一步优化", "界面在浅色/深色主题下的一致性"] },
        { label: "修复", items: ["连不上服务器时不再把原始报错显示到界面上", "公告、工具页、Steam 页在离线时的兜底显示"] },
      ],
    },
  ];
}


/**
 * 演示模式的"万能空对象"。
 *
 * 演示站没有后端：任何没被显式 mock 的读接口以前一律返回 null，
 * 页面拿到 null 再 .map / .length / forEach 就整页崩（错误边界接管，
 * 控制台一堆 TypeError）。这里给一个 Proxy：
 *   - 可迭代（当作空数组）、length/size 为 0；
 *   - map/filter/find/forEach/slice/... 都有合理返回值；
 *   - 任意属性继续返回同样的万能对象（深层取值不炸）；
 *   - 转字符串得 ""、转数字得 0、转布尔得 false。
 * 于是一个没有专门 mock 的页面会显示"空数据"，而不是白屏 + 报错。
 */
const DEMO_MOCK_KEYS = [
  "fps", "cpu_usage", "gpu_temp", "gpu_usage", "memory_usage", "delta_password", "game_ping",
  "display_items", "style", "font", "font_color", "opacity", "position_x", "position_y",
  "enabled", "supported", "available", "visible", "active", "running", "installed", "success", "ok",
  "items", "list", "data", "drives", "users", "games", "folders", "categories", "records", "presets",
  "count", "total", "size", "length", "id", "name", "path", "url", "message", "version", "value", "state", "status", "type", "mode",
];

export function demoMagicMock<T = unknown>(): T {
  const target = function () { return demoMagicMock(); };
  const handler: ProxyHandler<() => unknown> = {
    get(_t, prop) {
      if (prop === Symbol.iterator) return function* () { /* 空迭代器 */ };
      if (prop === Symbol.toPrimitive) return (hint: string) => (hint === "string" ? "" : hint === "number" ? 0 : false);
      if (prop === Symbol.toStringTag) return "DemoMock";
      if (prop === "then") return undefined; // 别变成 thenable，否则 Promise 链会卡住
      if (prop === "toJSON") return () => null;
      if (prop === "toString") return () => "";
      if (prop === "valueOf") return () => 0;
      if (prop === "length" || prop === "size" || prop === "count" || prop === "total") return 0;
      if (prop === "map" || prop === "filter" || prop === "slice" || prop === "concat" || prop === "flat" || prop === "flatMap" || prop === "sort" || prop === "reverse" || prop === "splice") {
        return (...args: unknown[]) => (prop === "splice" || prop === "sort" || prop === "reverse" ? [] : Array.isArray(args[0]) ? [] : []);
      }
      if (prop === "find") return () => undefined;
      if (prop === "findIndex" || prop === "indexOf") return () => -1;
      if (prop === "some") return () => false;
      if (prop === "every") return () => true;
      if (prop === "forEach") return () => undefined;
      if (prop === "includes" || prop === "has") return () => false;
      if (prop === "join") return () => "";
      if (prop === "split") return () => [];
      if (prop === "trim") return () => "";
      if (prop === "match") return () => null;
      if (prop === "replace") return () => "";
      if (prop === "toFixed") return () => "0";
      if (prop === "keys" || prop === "values" || prop === "entries") return () => [][Symbol.iterator]();
      if (typeof prop === "symbol") return undefined;
      return demoMagicMock();
    },
    has: () => true,
    // 对象展开（{...mock}）会走 ownKeys + getOwnPropertyDescriptor：
    // 上一版没有这两个陷阱，展开得到 {}，调用方再读 .fps 就是 undefined → 抛 TypeError。
    // 这里给一组常见字段名，让展开出来的对象读任何常见字段都拿到万能对象而不是 undefined。
    ownKeys: () => DEMO_MOCK_KEYS,
    getOwnPropertyDescriptor: (_t, prop) =>
      typeof prop === "string" && DEMO_MOCK_KEYS.includes(prop)
        ? { enumerable: true, configurable: true, get: () => demoMagicMock() }
        : undefined,
    apply: () => demoMagicMock(),
    construct: () => demoMagicMock(),
  };
  return new Proxy(target, handler) as unknown as T;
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
        published_at: "2026-11-12T00:00:00Z",
        html_url: "",
      });
    case "/api/releases":
      return json([]);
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
      // 其余未知 /api/*：给万能空对象（页面按空数据渲染，不再抛"连不上服务器"）
      if (route.startsWith("/api/")) return json(demoMagicMock());
      // 未知的 /config/*：返回 null，调用方继续走各自的内置兜底（AI 提示词库等）
      return null;
  }
}

/**
 * 需要同源拉取官方数据的命令：这些要走异步，因此不能落在同步的 readOnlyMock 里。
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

  // 只读白名单优先于前缀拦截：这些命令要的是数据，不是"被挡下"
  if (READ_ONLY_OVERRIDES.has(cmd)) {
    const ro = readOnlyMock(cmd);
    return { handled: true, value: ro === undefined ? null : ro };
  }

  if (BLOCKED_EXACT.has(cmd)) return { handled: true, value: null };
  if (BLOCKED_PREFIXES.some((p) => cmd.startsWith(p))) return { handled: true, value: null };

  const ro = readOnlyMock(cmd);
  if (ro !== undefined) return { handled: true, value: ro };
  // 其余未知命令：给"万能空对象"而不是 null。
  // 返回 null 会让页面在 .map / .length / forEach 上直接抛 TypeError 整页崩，
  // 万能对象让未知接口表现为"空数据"，演示界面不报错。
  return { handled: true, value: demoMagicMock() };
}
