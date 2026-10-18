// 在 node vm 沙箱内以 CJS 模式执行 index.js，确认顶层语句无运行时异常
const fs = require('fs')
const path = require('path')
const vm = require('vm')

const projectRoot = path.resolve(__dirname, '..')
const src = fs.readFileSync(path.join(projectRoot, '_diag', 'index.js'), 'utf8')

const electron = {
  app: {
    requestSingleInstanceLock: () => true,
    whenReady: async () => { console.log('  [mock] app.whenReady resolved') },
    on: () => {},
    isPackaged: true,
    getPath: () => 'C:/tmp',
    quit: () => {},
    setLoginItemSettings: () => {},
  },
  BrowserWindow: class {
    constructor() {
      this.webContents = {
        send() {}, on() {}, once() {}, openDevTools() {}, setWindowOpenHandler() {},
      }
      this.on = () => {}
      this.loadURL = (u) => console.log('  [mock] loadURL:', u)
      this.destroy = () => {}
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
    }
    static getAllWindows() { return [] }
  },
  globalShortcut: { register: () => true, unregisterAll: () => {} },
  ipcMain: { on() {}, handle() {} },
  dialog: { showOpenDialog: async () => ({ canceled: true, filePaths: [] }) },
  protocol: { registerSchemesAsPrivileged() {}, handle() {} },
  Menu: { buildFromTemplate: () => ({}) },
  Tray: class { setToolTip() {} setContextMenu() {} setImage() {} on() {} destroy() {} },
}

const ctx = vm.createContext({
  require: (id) => {
    if (id === 'electron') return electron
    try { return require(id) } catch { return {} }
  },
  module: { exports: {} },
  exports: {},
  console,
  process: {
    env: {}, argv: ['electron'], resourcesPath: 'C:/tmp/resources',
    platform: 'win32', version: process.version,
    stderr: { fd: 2, isTTY: false },
    stdout: { fd: 1, isTTY: false },
  },
  __filename: 'C:/tmp/index.js',
  __dirname: 'C:/tmp',
  setTimeout,
  clearTimeout,
  setImmediate,
  Buffer,
  URL,
})

console.log('=== index.js CJS 顶层 dry-run ===')
try {
  vm.runInContext(src, ctx, { filename: 'index.js', timeout: 5000 })
  console.log('  ✓ index.js 顶层执行无异常（主进程能成功加载）')
} catch (e) {
  console.log('  ✗ index.js 顶层执行失败:', e.message)
  console.log('  stack:', (e.stack || '').split('\n').slice(0, 6).join('\n    '))
}

console.log('\n=== preload.js CJS 顶层 dry-run ===')
const preloadSrc = fs.readFileSync(path.join(projectRoot, '_diag', 'preload.js'), 'utf8')
const electronPreload = {
  contextBridge: { exposeInMainWorld: (name, api) => { console.log('  [mock] exposeInMainWorld:', name, '(methods:', Object.keys(api).length, ')') } },
  ipcRenderer: { send() {}, on() {}, removeListener() {}, invoke: async () => null },
}
const ctx2 = vm.createContext({
  require: (id) => { if (id === 'electron') return electronPreload; try { return require(id) } catch { return {} } },
  module: { exports: {} },
  exports: {},
  console,
  process: { env: {} },
  __filename: 'C:/tmp/preload.js',
  __dirname: 'C:/tmp',
})
try {
  vm.runInContext(preloadSrc, ctx2, { filename: 'preload.js', timeout: 5000 })
  console.log('  ✓ preload.js 顶层执行无异常（window.electronAPI 会正确暴露）')
} catch (e) {
  console.log('  ✗ preload.js 顶层执行失败:', e.message)
}
