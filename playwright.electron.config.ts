import { defineConfig } from '@playwright/test'

/**
 * Electron 级 E2E 配置
 *
 * 与 playwright.config.ts（浏览器渲染层）完全独立：本配置直接启动真实 Electron 主进程，
 * 断言面是「窗口 / IPC / 状态广播」，不依赖音频设备出声，也不需要 dev server。
 *
 * 注意 workers=1：主进程持有单实例锁（src/main/index.ts 的 requestSingleInstanceLock），
 * 并行多实例会互相抢锁导致后启动的实例立即退出。
 */
export default defineConfig({
  testDir: './tests/e2e/electron',
  globalSetup: './tests/e2e/electron/global-setup.ts',
  fullyParallel: false,
  workers: 1,
  forbidOnly: !!process.env.CI,
  retries: process.env.CI ? 1 : 0,
  timeout: 60_000,
  expect: { timeout: 10_000 },
  reporter: [['list'], ['html', { open: 'never', outputFolder: 'playwright-report' }]],
  use: { trace: 'retain-on-failure' },
})
