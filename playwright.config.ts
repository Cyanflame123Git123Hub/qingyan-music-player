import { defineConfig, devices } from '@playwright/test'

// 浏览器渲染层用例专用配置（Electron 级用例见 playwright.electron.config.ts 与 tests/e2e/electron）
// testDir 收窄到 web 子目录，避免与 Electron 配置互相抓取对方的用例
export default defineConfig({
  testDir: './tests/e2e/web',
  fullyParallel: true,
  forbidOnly: !!process.env.CI,
  retries: process.env.CI ? 2 : 0,
  workers: process.env.CI ? 1 : undefined,
  reporter: 'html',
  use: {
    baseURL: 'http://localhost:5173',
    trace: 'on-first-retry',
  },
  projects: [
    {
      name: 'chromium',
      use: { ...devices['Desktop Chrome'] },
    },
  ],
  webServer: {
    command: 'npm run dev',
    // 应用入口在 src/renderer/index.html（根 index.html 仅为 vite-plugin-electron 占位页），
    // dev 与 vite preview（dist 产物）均以该路径提供应用，探测此 URL 判定服务器就绪
    url: 'http://localhost:5173/src/renderer/index.html',
    reuseExistingServer: !process.env.CI,
  },
})
