/** 灵动岛独立开关的本地持久化（默认关，纯 localStorage 读写）。 */

const HIDE_MUSIC_ISLAND_KEY = "lunathbox_hide_music_island_while_playing";

export function readHideMusicIslandWhilePlaying(): boolean {
  try {
    return localStorage.getItem(HIDE_MUSIC_ISLAND_KEY) === "true";
  } catch {
    return false;
  }
}

export function writeHideMusicIslandWhilePlaying(value: boolean): void {
  try {
    localStorage.setItem(HIDE_MUSIC_ISLAND_KEY, value ? "true" : "false");
  } catch {
    /* 隐私模式写不了时不影响当前页面 */
  }
}
