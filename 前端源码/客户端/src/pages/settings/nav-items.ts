// 自 SettingsPage.tsx 拆出：设置页子菜单项与子菜单 localStorage 键
import { LuMonitor, LuInfo, LuSettings, LuWifi, LuHeart, LuKeyboard, LuSlidersHorizontal, LuPuzzle } from "react-icons/lu";

export const settingItems = [
  { id: "general", labelKey: "settings.general", icon: LuSettings },
  { id: "appearance", labelKey: "settings.appearance", icon: LuMonitor },
  { id: "advanced", labelKey: "settings.advanced.label", icon: LuSlidersHorizontal },
  { id: "hotkeys", labelKey: "settings.hotkeys", icon: LuKeyboard },
  { id: "network", labelKey: "settings.network", icon: LuWifi },
  { id: "extension", labelKey: "settings.extension", icon: LuPuzzle },
  { id: "sponsor", labelKey: "settings.sponsor", icon: LuHeart },
  { id: "about", labelKey: "settings.about", icon: LuInfo },
];

export const SETTINGS_TAB_KEY = "lunathbox_settings_tab";
