/**
 * 静态诊断：检查 asar 内 dist/electron/*.js 与 renderer/index.html 是否在
 * CJS + sandbox:true 环境下能被 Electron 成功加载。
 */
const fs = require('fs')
const path = require('path')
const vm = require('vm')

const projectRoot = path.resolve(__dirname, '..')
const diagDir = path.join(projectRoot, '_diag')

// 1. 检查 preload.js
console.log('=== preload.js 静态检查 ===')
const preloadSrc = fs.readFileSync(path.join(diagDir, 'preload.js'), 'utf8')
console.log('首行:', JSON.stringify(preloadSrc.slice(0, 80)))
console.log('has require(:', /require\(/.test(preloadSrc))
console.log('has ESM import:', /^import\s/m.test(preloadSrc))
console.log('has ESM export:', /^export\s/m.test(preloadSrc))
console.log('has module.exports:', /module\.exports/.test(preloadSrc))
console.log('has __dirname:', /__dirname/.test(preloadSrc))
console.log('has __filename:', /__filename/.test(preloadSrc))

// 2. 检查 index.js
console.log('\n=== index.js 静态检查 ===')
const indexSrc = fs.readFileSync(path.join(diagDir, 'index.js'), 'utf8')
console.log('文件大小:', indexSrc.length, 'bytes')
console.log('首行:', JSON.stringify(indexSrc.slice(0, 80)))
console.log('has require(:', /require\(/.test(indexSrc))
console.log('has ESM import:', /^import\s/m.test(indexSrc))
console.log('has ESM export:', /^export\s/m.test(indexSrc))
console.log('has module.exports:', /module\.exports/.test(indexSrc))
console.log('has __dirname:', /__dirname/.test(indexSrc))
console.log('has import.meta:', /import\.meta/.test(indexSrc))
console.log('has process.env.NODE_ENV:', /process\.env\.NODE_ENV/.test(indexSrc))

// 3. 在 vm 沙箱内用 CJS 模式跑一遍 preload.js（mock electron 模块）
console.log('\n=== preload.js vm 沙箱 dry-run ===')
const mockElectron = {
  contextBridge: {
    exposeInMainWorld: (name, api) => {
      console.log('  contextBridge.exposeInMainWorld called:', name)
      console.log('  api keys:', Object.keys(api).length, 'methods')
      return api
    },
  },
  ipcRenderer: {
    send: () => {},
    on: () => {},
    removeListener: () => {},
    invoke: async () => null,
  },
}
const preloadModule = { exports: {} }
const preloadCtx = vm.createContext({
  require: (id) => {
    if (id === 'electron') return mockElectron
    console.log('  require:', id)
    return {}
  },
  module: preloadModule,
  exports: preloadModule.exports,
  console,
  global: {},
  process: { env: {} },
  __filename: path.join(diagDir, 'preload.js'),
  __dirname: diagDir,
})
try {
  vm.runInContext(preloadSrc, preloadCtx, { filename: 'preload.js' })
  console.log('  ✓ preload.js 在 vm CJS 沙箱内执行成功')
} catch (e) {
  console.log('  ✗ preload.js 执行失败:', e.message)
}

// 4. 在 vm 沙箱内用 CJS 模式跑一遍 index.js
console.log('\n=== index.js vm 沙箱 dry-run ===')
const mockElectronMain = {
  app: {
    requestSingleInstanceLock: () => true,
    whenReady: async () => {},
    on: () => {},
    isPackaged: true,
    getPath: (name) => `C:/Users/test/AppData/Roaming/${name}`,
    quit: () => {},
    setLoginItemSettings: () => {},
  },
  BrowserWindow: class {
    constructor(opts) {
      this.webContents = {
        send: () => {},
        on: () => {},
        once: () => {},
        openDevTools: () => {},
        setWindowOpenHandler: () => {},
        send: () => {},
      }
      this.on = () => {}
      this.loadURL = (url) => {
        console.log('  loadURL:', url)
      }
      this.setIcon = () => {}
      this.getPosition = () => [0, 0]
      this.getSize = () => [100, 100]
      this.setPosition = () => {}
      this.setBounds = () => {}
      this.isVisible = () => true
      this.show = () => {}
      this.hide = () => {}
      this.minimize = () => {}
      this.isMaximized = () => false
      this.maximize = () => {}
      this.unmaximize = () => {}
      this.close = () => {}
      this.destroy = () => {}
      this.webContents = this.webContents
    }
    static getAllWindows() { return [] }
  },
  Tray: class {
    constructor() {}
    setToolTip() {}
    setContextMenu() {}
    setImage() {}
    destroy() {}
    on() {}
  },
  Menu: { buildFromTemplate: () => ({}) },
  globalShortcut: { register: () => true, unregisterAll: () => {} },
  protocol: {
    registerSchemesAsPrivileged: () => {},
    handle: () => {},
  },
  ipcMain: { on: () => {}, handle: () => {} },
  dialog: { showOpenDialog: async () => ({ canceled: true, filePaths: [] }) },
}
const indexModule = { exports: {} }
const indexCtx = vm.createContext({
  require: (id) => {
    if (id === 'electron') return mockElectronMain
    if (id === '@electron/updater') return { autoUpdater: { setFeedURL() {}, get() {}, on() {} } }
    // 内置 node 模块：交给 vm 的 require（这里只 mock electron + @electron/updater）
    try { return require(id) } catch { return {} }
  },
  module: indexModule,
  exports: indexModule.exports,
  console,
  global: {},
  process: {
    env: { NODE_ENV: 'production' },
    argv: ['electron'],
    resourcesPath: 'C:/Users/test/AppData/Roaming/resources',
    platform: 'win32',
    cwd: () => 'C:',
    nextTick: (fn) => setImmediate(fn),
  },
  __filename: path.join(diagDir, 'index.js'),
  __dirname: diagDir,
  setTimeout,
  clearTimeout,
  setImmediate,
  Buffer,
  URL,
  fetch: async () => {},
  Readable: require('stream').Readable,
})
try {
  vm.runInContext(indexSrc, indexCtx, { filename: 'index.js' })
  console.log('  ✓ index.js 在 vm CJS 沙箱内执行成功（顶层语句无语法/引用错误）')
} catch (e) {
  console.log('  ✗ index.js 顶层执行失败:', e.message)
  console.log('  stack:', e.stack && e.stack.split('\n').slice(0, 5).join('\n    '))
}
