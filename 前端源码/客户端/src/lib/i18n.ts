import i18n from "i18next";
import { initReactI18next } from "react-i18next";
import { invoke } from "@tauri-apps/api/core";
import { withTimeout } from "@/lib/async-timeout";
import zhFallback from "@/locales/zh.json";

const STORAGE_KEY = "i18nextLng";

type TranslationBundle = Record<string, unknown>;
type LocaleLoader = () => Promise<{ default: TranslationBundle }>;

const localeLoaders: Record<string, LocaleLoader> = {
  // 中文随主包内置，启动不依赖额外 chunk 或网络请求。
  zh: async () => ({ default: zhFallback as TranslationBundle }),
  en: () => import("@/locales/en.json"),
  "zh-TW": () => import("@/locales/zh-TW.json"),
  fr: () => import("@/locales/fr.json"),
  ja: () => import("@/locales/ja.json"),
  de: () => import("@/locales/de.json"),
};
const loadedLocales = new Map<string, TranslationBundle>();
let languageHooksInstalled = false;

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

async function getSystemLocale(): Promise<string> {
  try {
    const locale = await withTimeout(invoke<string>("get_system_locale"), 1500, "get_system_locale");
    const localeMap: Record<string, string> = {
      "zh-Hans": "zh",
      "zh-Hant": "zh-TW",
      fr: "fr",
      ja: "ja",
      de: "de",
    };
    return localeMap[locale] || "zh";
  } catch {
    return "zh";
  }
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
  i18n.on("languageChanged", (lng) => writeStoredLang(lng));
}

async function initI18n() {
  let initialLang = readStoredLang();
  if (!initialLang) {
    initialLang = await getSystemLocale();
    writeStoredLang(initialLang);
  }
  if (!localeLoaders[initialLang]) initialLang = "zh";

  const initialBundle = await loadLocale(initialLang);
  await i18n.use(initReactI18next).init({
    resources: { [initialLang]: { translation: initialBundle } },
    lng: initialLang,
    fallbackLng: "zh",
    supportedLngs: ["zh", "en", "zh-TW", "fr", "ja", "de"],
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
      supportedLngs: ["zh", "en", "zh-TW", "fr", "ja", "de"],
      interpolation: { escapeValue: false },
    });
    installLanguageHooks();
  }
  return i18n;
})();

export default i18n;
