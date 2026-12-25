/**
 * R17：启动计时共享锚点
 *
 * 主进程在创建主窗口那一刻记录 performance.now()，windows.ts 的
 * did-finish-load 回调用它计算「窗口创建 → 首帧加载完成」的耗时。
 * 独立小模块避免 index.ts 与 windows.ts 互相 import。
 */
export const MAIN_WINDOW_T0 = performance.now()
