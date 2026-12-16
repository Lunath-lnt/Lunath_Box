/** 主界面固定层的唯一层级序列，所有外壳与浮层共用，避免 996/998/999 漂移。 */
export const UI_Z = {
  content: 1,
  floatingScrollbar: 10,
  nav: 40,
  titleBar: 50,
  searchPopover: 60,
  dynamicIsland: 70,
} as const;
