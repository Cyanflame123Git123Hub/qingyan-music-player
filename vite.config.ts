import { defineConfig } from 'vite'
import react from '@vitejs/plugin-react'
import electron from 'vite-plugin-electron'
import renderer from 'vite-plugin-electron-renderer'
import { resolve } from 'path'
import { readFileSync } from 'fs'

// 版本单一真源：构建期冻结 package.json version 为常量注入主进程 bundle，
// 使 dist 产物内嵌版本号（verify-version.cjs 据此做 embedded 一致性校验）。
const pkgVersion = (JSON.parse(readFileSync(resolve(__dirname, 'package.json'), 'utf8')).version) as string
const versionDefines = { __APP_VERSION__: JSON.stringify(pkgVersion) }

export default defineConfig({
  plugins: [
    react(),
    electron([
      {
        // Main process entry
        entry: 'src/main/index.ts',
        vite: {
          define: versionDefines,
          build: {
            outDir: 'dist/electron',
            target: 'esnext',
            rollupOptions: {
              external: ['electron'],
              output: {
                // Electron 主进程在 asar 内以 CJS 加载（sandbox 模式下 ESM 不支持）
                // 使用 .cjs 扩展名避免 package.json 的 "type": "module" 将 .js 视为 ESM
                format: 'cjs',
                entryFileNames: 'index.cjs',
                chunkFileNames: '[name]-[hash].js',
                exports: 'named',
              },
            },
          },
        },
      },
      {
        // Preload script entry
        entry: 'src/preload/index.ts',
        onstart({ startup }) {
          startup()
        },
        vite: {
          define: versionDefines,
          build: {
            outDir: 'dist/electron',
            target: 'esnext',
            rollupOptions: {
              external: ['electron'],
              output: {
                // Electron 沙箱 preload 以 CJS 解析，必须输出 CommonJS
                // 使用 .cjs 扩展名避免 package.json 的 "type": "module" 将 .js 视为 ESM
                format: 'cjs',
                entryFileNames: 'preload.cjs',
                chunkFileNames: '[name]-[hash].js',
                exports: 'named',
              },
            },
          },
        },
      },
    ]),
    renderer(),
  ],
  // base './' 让构建产物内所有资源引用使用相对路径（适配 file:// 加载）
  base: './',
  resolve: {
    alias: {
      '@': resolve(__dirname, 'src/renderer'),
      '@main': resolve(__dirname, 'src/main'),
      '@preload': resolve(__dirname, 'src/preload'),
      '@plugins': resolve(__dirname, 'src/renderer/plugins'),
    },
  },
  // Electron-only dependencies
  build: {
    target: 'esnext',
    minify: false, // Let electron-builder handle minification
    assetsDir: 'assets',
    // Vite 默认 entry 是项目根目录的 index.html（mock），不含渲染入口；
    // 必须显式指定 renderer 入口，让 main.tsx / mini.tsx 被正确打包
    rollupOptions: {
      input: {
        app: resolve(__dirname, 'src/renderer/index.html'),
        mini: resolve(__dirname, 'src/renderer/mini.html'),
      },
    },
  },
  // optimizeDeps for development
  optimizeDeps: {
    exclude: ['electron'],
  },
})
