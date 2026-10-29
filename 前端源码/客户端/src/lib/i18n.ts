import i18n from "i18next";
import { initReactI18next } from "react-i18next";
import { invoke } from "@tauri-apps/api/core";

import zh from "@/locales/zh.json";
import en from "@/locales/en.json";
import zhTW from "@/locales/zh-TW.json";
import fr from "@/locales/fr.json";
import ja from "@/locales/ja.json";
import de from "@/locales/de.json";

const STORAGE_KEY = "i18nextLng";

// localStorage 在隐私模式/被策略禁用时读写都会抛，直接裸调会让
// 顶层 initI18n 变成一个未处理的 Promise rejection，i18n 永不初始化、界面全量文案失效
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
  } catch {
    // 存不上就只在本次会话生效，不影响初始化
  }
}

async function getSystemLocale(): Promise<string> {
  try {
    const locale = await invoke<string>("get_system_locale");
    const localeMap: Record<string, string> = {
      "zh-Hans": "zh",
      "zh-Hant": "zh-TW",
      "fr": "fr",
      "ja": "ja",
      "de": "de",
    };
    return localeMap[locale] || "zh";
  } catch {
    return "zh";
  }
}

async function initI18n() {
  let initialLang = readStoredLang();

  if (!initialLang) {
    initialLang = await getSystemLocale();
    writeStoredLang(initialLang);
  }

  await i18n.use(initReactI18next).init({
    resources: {
      zh: { translation: zh },
      en: { translation: en },
      "zh-TW": { translation: zhTW },
      fr: { translation: fr },
      ja: { translation: ja },
      de: { translation: de },
    },
    lng: initialLang,
    fallbackLng: "zh",
    supportedLngs: ["zh", "en", "zh-TW", "fr", "ja", "de"],
    interpolation: {
      escapeValue: false,
    },
  });

  i18n.on("languageChanged", (lng) => {
    writeStoredLang(lng);
  });

  return i18n;
}

initI18n().catch((err) => {
  // 初始化失败也必须留痕，否则界面文案静默全空、排查无从下手
  console.error("[i18n] 初始化失败：", err);
});

export default i18n;
