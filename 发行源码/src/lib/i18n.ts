import i18n from "i18next";
import { initReactI18next } from "react-i18next";
import { invoke } from "@tauri-apps/api/core";
import { withTimeout } from "@/lib/async-timeout";
import zhFallback from "@/locales/zh.json";

const STORAGE_KEY = "i18nextLng";

/** 跟随系统语言的哨兵值：下拉框与本地存储使用，不直接作为 i18n 语言。 */
export const SYSTEM_LANG = "system";

/** 内置语言清单（v13.2.0：仅中文、繁中、日语、英语四种）。 */
export const BUILTIN_LANGS = ["zh", "en", "zh-TW", "ja", "de", "fr"] as const;

type TranslationBundle = Record<string, unknown>;
type LocaleLoader = () => Promise<{ default: TranslationBundle }>;

const localeLoaders: Record<string, LocaleLoader> = {
  // 中文随主包内置，启动不依赖额外 chunk 或网络请求。
  zh: async () => ({ default: zhFallback as TranslationBundle }),
  en: () => import("@/locales/en.json"),
  "zh-TW": () => import("@/locales/zh-TW.json"),
  ja: () => import("@/locales/ja.json"),
  // de / fr 的语言包一直在仓库里，但从来没被登记过，等于两份死文件。
  // 2026-12-11 补上：不登记就永远切不过去，用户选德语看到的还是中文。
  de: () => import("@/locales/de.json"),
  fr: () => import("@/locales/fr.json"),
};
const loadedLocales = new Map<string, TranslationBundle>();
let languageHooksInstalled = false;

function isBuiltin(lang: string): boolean {
  return (BUILTIN_LANGS as readonly string[]).includes(lang);
}

function readStoredLang(): string | null {
  try {
    return localStorage.getItem(STORAGE_KEY);
  } catch {
    return null;
  }
}

function writeStoredLang(lang: string): void {
  try {
    localStorage.setItem(STORAGE_KEY, lang);
  } catch {}
}

/** 把系统 locale 归一到四种内置语言之一，其余回退中文。 */
export function normalizeSystemLocale(locale: string): string {
  const map: Record<string, string> = {
    "zh-Hans": "zh",
    "zh-CN": "zh",
    zh: "zh",
    "zh-Hant": "zh-TW",
    "zh-TW": "zh-TW",
    "zh-HK": "zh-TW",
    "zh-MO": "zh-TW",
    en: "en",
    "en-US": "en",
    "en-GB": "en",
    ja: "ja",
    "ja-JP": "ja",
  };
  return map[locale] || "zh";
}

async function getSystemLocale(): Promise<string> {
  try {
    const locale = await withTimeout(invoke<string>("get_system_locale"), 1500, "get_system_locale");
    return normalizeSystemLocale(locale);
  } catch {
    return "zh";
  }
}

/** 对外暴露：读取当前系统语言并归一到四种内置语言之一。 */
export async function systemLang(): Promise<string> {
  return getSystemLocale();
}

/** 解析用户选择：跟随系统时取系统语言，非内置值回退中文。 */
async function resolveLang(lang: string): Promise<string> {
  if (lang === SYSTEM_LANG) return getSystemLocale();
  return isBuiltin(lang) ? lang : "zh";
}

async function loadLocale(lang: string): Promise<TranslationBundle> {
  const normalized = localeLoaders[lang] ? lang : "zh";
  const cached = loadedLocales.get(normalized);
  if (cached) return cached;
  const bundle = (await withTimeout(localeLoaders[normalized](), 2500, `locale-${normalized}`)).default;
  loadedLocales.set(normalized, bundle);
  if (i18n.isInitialized && typeof i18n.addResourceBundle === "function") {
    i18n.addResourceBundle(normalized, "translation", bundle, true, true);
  }
  return bundle;
}

/** 系统优化 2.0 的独立命名空间：文案按需加载，不进启动路径。 */
export const V2_NAMESPACE = "v2";

/** v2 语言包（六种语言都备了文件；de / fr 上游没有对应段落，内容与中文一致） */
const v2Loaders: Record<string, LocaleLoader> = {
  zh: () => import("@/locales/v2/zh.json"),
  en: () => import("@/locales/v2/en.json"),
  "zh-TW": () => import("@/locales/v2/zh-TW.json"),
  ja: () => import("@/locales/v2/ja.json"),
  de: () => import("@/locales/v2/de.json"),
  fr: () => import("@/locales/v2/fr.json"),
};
const loadedV2Langs = new Set<string>();

/**
 * 把 v2 语言包挂到 i18next 的 v2 命名空间。
 * 由 2.0 页面在挂载时调用（不在启动路径上），加载失败返回 false，由页面自己兜底。
 */
export async function ensureV2Namespace(lang?: string): Promise<boolean> {
  const requested = lang || i18n.language || "zh";
  const target = v2Loaders[requested] ? requested : "zh";
  if (loadedV2Langs.has(target)) return true;
  try {
    const bundle = (await withTimeout(v2Loaders[target](), 2500, `locale-v2-${target}`)).default;
    if (typeof i18n.addResourceBundle === "function") {
      i18n.addResourceBundle(target, V2_NAMESPACE, bundle, true, true);
    }
    loadedV2Langs.add(target);
    return true;
  } catch (error) {
    console.error("[i18n] v2 文案加载失败：", error);
    return false;
  }
}

/**
 * 把 <html lang> 同步成当前界面语言。
 * 此前一直是 index.html 里写死的 zh-Hans，切到英/日/繁中后
 * 无障碍朗读和浏览器断词判定的仍是中文。只管 lang 属性，不碰任何折行样式。
 */
function syncHtmlLang(lng?: string): void {
  if (typeof document === "undefined") return;
  const lang = lng ?? i18n.language;
  if (!lang) return;
  const htmlLang = lang === "zh" ? "zh-Hans" : lang === "zh-TW" ? "zh-Hant" : lang;
  document.documentElement.setAttribute("lang", htmlLang);
}

function installLanguageHooks() {
  if (languageHooksInstalled) return;
  languageHooksInstalled = true;
  if (typeof i18n.changeLanguage === "function") {
    const originalChangeLanguage = i18n.changeLanguage.bind(i18n);
    i18n.changeLanguage = (async (lng: string) => {
      await loadLocale(lng);
      // 用户打开过 2.0 页面后（v2 命名空间已加载），切语言时把 v2 语言包一起换掉
      if (loadedV2Langs.size > 0) await ensureV2Namespace(lng);
      return originalChangeLanguage(lng);
    }) as typeof i18n.changeLanguage;
  }
  syncHtmlLang();
  if (typeof i18n.on === "function") {
    i18n.on("languageChanged", (lng: string) => syncHtmlLang(lng));
  }
}

/** react 插件在测试 mock 环境可能不可用（属性访问即抛错）；缺失时退化为纯 i18next 初始化 */
function safeReactPlugin(): typeof initReactI18next | undefined {
  try {
    return initReactI18next;
  } catch {
    return undefined;
  }
}

async function initI18n() {
  let selection = readStoredLang();
  if (!selection || (selection !== SYSTEM_LANG && !isBuiltin(selection))) {
    selection = SYSTEM_LANG;
    writeStoredLang(selection);
  }
  const initialLang = await resolveLang(selection);
  const initialBundle = await loadLocale(initialLang);
  const reactPlugin = safeReactPlugin();
  await (reactPlugin ? i18n.use(reactPlugin) : i18n).init({
    resources: { [initialLang]: { translation: initialBundle } },
    lng: initialLang,
    fallbackLng: "zh",
    supportedLngs: [...BUILTIN_LANGS],
    interpolation: { escapeValue: false },
  });
  installLanguageHooks();
  return i18n;
}

/** 唯一启动门闩：成功、超时、资源失败都必须 settle，主界面才能确定性放行。 */
export const i18nReady = (async () => {
  try {
    await withTimeout(initI18n(), 4000, "i18n-init");
  } catch (error) {
    console.error("[i18n] 初始化异常，使用内置中文启动：", error);
    const reactPlugin = safeReactPlugin();
    await (reactPlugin ? i18n.use(reactPlugin) : i18n).init({
      resources: { zh: { translation: zhFallback as TranslationBundle } },
      lng: "zh",
      fallbackLng: "zh",
      supportedLngs: [...BUILTIN_LANGS],
      interpolation: { escapeValue: false },
    });
    installLanguageHooks();
  }
  return i18n;
})();

export default i18n;
