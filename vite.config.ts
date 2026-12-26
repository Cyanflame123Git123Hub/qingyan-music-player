import { defineConfig } from 'vite'
import react from '@vitejs/plugin-react'
import electron from 'vite-plugin-electron'
import renderer from 'vite-plugin-electron-renderer'
import { resolve } from 'path'
import { readFileSync } from 'fs'

// 版本单一真源：构建期冻结 package.json version 为常量注入主进程 bundle，
// 使 dist 产物内嵌版本号（verify-version.cjs 据此做 embedded 一致性校验）。
const pkgVersion = (JSON.parse(readFileSync(resolve(__dirname, 'package.json'), 'utf8')).version) as string
// P1-2：周期性诊断探针（巡检）门控。默认按 dev/测试保留（true）。
// 正式出包流程（build-electron.cjs）会注入 QY_ENABLE_INSPECT=0 以摘除探针；
// 也支持显式覆盖：QY_ENABLE_INSPECT=1 强制开启，QY_ENABLE_INSPECT=0 强制关闭。
const inspectEnv = process.env.QY_ENABLE_INSPECT
const enableInspect =
  inspectEnv === '1' ? true
  : inspectEnv === '0' ? false
  : true // 默认保留，确保 dev / E2E 不受影响
// 安装前品牌通道：build-electron.cjs 将 --app-name 经 QY_APP_NAME 传入，
// 注入运行时默认名，使窗口标题/托盘提示/页面标题栏与构建期 productName 一致。
// 注意：不通过 extraMetadata 改写 package.json productName，以免 app.getName()
// 变化导致 userData 路径迁移（老用户曲库/设置丢失）。
const buildAppName = (process.env.QY_APP_NAME || '').trim() || '青焰音乐日记'
const versionDefines = {
  __APP_VERSION__: JSON.stringify(pkgVersion),
  __QY_ENABLE_INSPECT__: JSON.stringify(enableInspect),
  __BUILD_APP_NAME__: JSON.stringify(buildAppName),
}

export default defineConfig({
  plugins: [
    // §10.2 顺序 7：可视化 chunk 存在性断言前移到构建期。
    // 按内容签名识别（文件名随共享依赖归属变化，不按名字硬编码），
    // 缺少渲染链或被入口遗漏时直接中断 vite build，不再等出包后 verify-dist 才发现。
    {
      name: 'assert-visualizer-chunk',
      generateBundle(_options, bundle) {
        // 仅取本插件所需字段，避免直接依赖 rollup / vite 版本化类型
        const entries = Object.values(bundle) as Array<{
          type: string
          fileName: string
          code?: string
          source?: unknown
          isEntry?: boolean
          imports?: string[]
          dynamicImports?: string[]
        }>
        const chunks = entries.filter((e) => e.type === 'chunk')
        // 仅断言渲染主构建（main / preload 子构建不含 app-* 渲染入口）
        if (!chunks.some((c) => c.isEntry && /^app(?:-.*)?\.js$/.test(c.fileName))) return
        const hasVisualizerSignature = (code = '') =>
          code.includes('renderFx') && code.includes('createFxState') && code.includes('hasAudioSignal')
        const visualizer = chunks.find((c) => hasVisualizerSignature(c.code))
        if (!visualizer) {
          return this.error('[assert-visualizer-chunk] 构建产物缺失可视化渲染链（renderFx / createFxState / hasAudioSignal）')
        }
        const htmlSource = entries
          .filter((e) => e.type === 'asset' && /\.html$/.test(e.fileName))
          .map((e) => String(e.source ?? ''))
          .join('\n')
        const referenced = htmlSource.includes(visualizer.fileName)
          || chunks.some((c) => c !== visualizer && (
            (c.imports ?? []).includes(visualizer.fileName)
            || (c.dynamicImports ?? []).includes(visualizer.fileName)
          ))
        if (!referenced) {
          return this.error(`[assert-visualizer-chunk] 可视化 chunk ${visualizer.fileName} 未被入口引用`)
        }
      },
    },
    // 安装前 --app-name 同步到主入口 HTML <title>，避免首帧文档标题仍是默认名。
    // 仅限主入口 index.html：mini.html / desktop-background.html 是独立窗口，
    // 标题各有语义（「迷你播放器」/「桌面背景」），统一改写会让迷你窗口标题变成应用名。
    {
      name: 'build-brand-html-title',
      transformIndexHtml: (html, ctx) => {
        if (!/index\.html$/i.test(ctx.filename)) return html
        return html.replace(/<title>[\s\S]*?<\/title>/, `<title>${buildAppName.replace(/&/g, '&amp;').replace(/</g, '&lt;')}</title>`)
      },
    },
    react(),
    electron([
      {
        // Main process entry
        entry: 'src/main/index.ts',
        vite: {
          define: versionDefines,
          build: {
            // 插件 1.2.0 在 package.json "type": "module" 下会注入 build.lib.formats:['es']，
            // Vite 6 的 resolveBuildOutputs 会用 lib.formats 覆盖 rollupOptions.output.format，
            // 导致 .cjs 产物内是 ESM 语法（Electron 报 Cannot use import statement outside a module）。
            // 关闭 lib 模式并显式指定 input，让下方 output.format: 'cjs' 生效。
            lib: false,
            outDir: 'dist/electron',
            target: 'esnext',
            rollupOptions: {
              input: resolve(__dirname, 'src/main/index.ts'),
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
            // 同主进程：关闭插件注入的 lib 模式，避免 lib.formats 覆盖 output.format
            lib: false,
            outDir: 'dist/electron',
            target: 'esnext',
            rollupOptions: {
              input: resolve(__dirname, 'src/preload/index.ts'),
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
        desktopBackground: resolve(__dirname, 'src/renderer/desktop-background.html'),
      },
    },
  },
  // optimizeDeps for development
  optimizeDeps: {
    exclude: ['electron'],
    esbuildOptions: {
      // esbuild 0.28.2 对默认预构建目标里的 safari14 判定为不支持解构，依赖预构建会报
      // "Transforming destructuring to the configured target environment is not supported yet"；
      // 渲染进程运行于 Electron 内置 Chromium，原生支持解构，显式声明避免 esbuild 尝试降级。
      supported: { destructuring: true },
    },
  },
})
