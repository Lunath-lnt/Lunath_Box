/** 主界面固定层的唯一层级序列，所有外壳与浮层共用，避免 996/998/999 漂移。 */
export const UI_Z = {
  content: 1,
  floatingScrollbar: 10,
  nav: 40,
  titleBar: 50,
  searchPopover: 60,
  /** Long-press navigation preview: above every workspace layer, below status toasts. */
  dragPreview: 2_147_482_900,
  /**
   * 灵动岛承载操作结果与错误提示，必须高于 Chakra Modal（约 1400）、
   * 自定义遮罩/模糊层（常见 9998–10000）和 toast/popover。仍低于 int32 上限。
   */
  dynamicIsland: 2_147_483_000,
} as const;
