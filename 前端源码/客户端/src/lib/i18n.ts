import i18n from "i18next";
import { initReactI18next } from "react-i18next";
import { invoke } from "@tauri-apps/api/core";
import { withTimeout } from "@/lib/async-timeout";
import zhFallback from "@/locales/zh.json";

const STORAGE_KEY = "i18nextLng";

/** 跟随系统语言的哨兵值：下拉框与本地存储使用，不直接作为 i18n 语言。 */
export const SYSTEM_LANG = "system";

/** 内置语言清单（v13.2.0：仅中文、繁中、日语、英语四种）。 */
export const BUILTIN_LANGS = ["zh", "en", "zh-TW", "ja"] as const;

type TranslationBundle = Record<string, unknown>;
type LocaleLoader = () => Promise<{ default: TranslationBundle }>;

const localeLoaders: Record<string, LocaleLoader> = {
  // 中文随主包内置，启动不依赖额外 chunk 或网络请求。
  zh: async () => ({ default: zhFallback as TranslationBundle }),
  en: () => import("@/locales/en.json"),
  "zh-TW": () => import("@/locales/zh-TW.json"),
  ja: () => import("@/locales/ja.json"),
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

function installLanguageHooks() {
  if (languageHooksInstalled) return;
  languageHooksInstalled = true;
  if (typeof i18n.changeLanguage === "function") {
    const originalChangeLanguage = i18n.changeLanguage.bind(i18n);
    i18n.changeLanguage = (async (lng: string) => {
      await loadLocale(lng);
      return originalChangeLanguage(lng);
    }) as typeof i18n.changeLanguage;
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
  await i18n.use(initReactI18next).init({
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
    await i18n.use(initReactI18next).init({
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
