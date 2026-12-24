const fs = require('fs')
const path = require('path')

// 直接用绝对路径，避免 PowerShell 路径空格问题
const projectRoot = path.resolve(__dirname, '..')
// 支持传入构建目录名作为参数，默认取最新
const buildDirName = process.argv[2] || (() => {
  const dirs = fs.readdirSync(projectRoot).filter(d => d.startsWith('build-')).sort().reverse()
  if (dirs.length === 0) { console.error('ERROR: 找不到 build-* 目录'); process.exit(1) }
  return dirs[0]
})()
console.log('验证构建目录:', buildDirName)
const { locateResourcesDir } = require('./lib/locate-resources.cjs')
const resourcesDir = locateResourcesDir(path.join(projectRoot, buildDirName))
if (!resourcesDir) {
  console.error(`ERROR: 在 ${buildDirName} 下找不到含 app.asar 的 resources 目录`)
  process.exit(1)
}
const asarPath = path.join(resourcesDir, 'app.asar')
console.log('验证 asar:', path.relative(projectRoot, asarPath))
const buf = fs.readFileSync(asarPath)

// asar 格式: [4-byte size][4-byte jsonSize padding]["header" 字符串前缀][JSON]
// 实际格式: pickle 结构 → 前 8 字节是 pickle size，接下来 4 字节是 JSON string 的 size
const headerSizeRaw = buf.readUInt32LE(0)
const jsonSize = buf.readUInt32LE(4)

// 直接定位 JSON 字符串在 buf 中的位置：pickle 格式下 JSON 数据从 offset 8 开始
// 但实际上 asar 的 pickle 有 "header string size" 前缀，JSON 实际从 8 + 4 开始（pickle string header）
// 简单方案：在 buf 中直接找 '{"files"' 的起点
const jsonStartMarker = '{"files"'
const jsonStartIdx = buf.indexOf(jsonStartMarker)
if (jsonStartIdx === -1) {
  console.error('ERROR: 找不到 asar header JSON 起点')
  process.exit(1)
}
// 计算 JSON 字符串的结束位置（找到匹配右花括号）
// 简单：从 jsonStartIdx 开始扫描，统计花括号深度
let depth = 0
let jsonEndIdx = jsonStartIdx
for (let i = jsonStartIdx; i < buf.length; i++) {
  if (buf[i] === 0x7b) depth++  // {
  else if (buf[i] === 0x7d) { depth--; if (depth === 0) { jsonEndIdx = i + 1; break } }
}
const headerJson = buf.slice(jsonStartIdx, jsonEndIdx).toString('utf8')
const header = JSON.parse(headerJson)

console.log('=== ASAR 结构 ===')
console.log('asar 总大小:', buf.length, 'bytes')
console.log('header JSON 大小:', jsonEndIdx - jsonStartIdx, 'bytes')
console.log('根目录 keys:', Object.keys(header.files))

// asar pickle 格式（JSON string 部分）：
// [4-byte pickle size][4-byte jsonSize][JSON data (padded to 4-byte alignment)][file data...]
// JSON data 起点 = jsonStartIdx（pickle string 的 4 字节 size 字段之后）
// 文件数据区起点 = jsonStartIdx + ((jsonSize + 3) & ~3)
const jsonSizeActual = jsonEndIdx - jsonStartIdx // JSON 实际字节数（不含 padding）
const paddedJsonSize = ((jsonSizeActual + 3) & ~3)
const dataBase = jsonStartIdx + paddedJsonSize
console.log('jsonStartIdx:', jsonStartIdx, 'jsonSize:', jsonSizeActual, 'padded:', paddedJsonSize, 'dataBase:', dataBase)

const dist = header.files.dist
if (!dist) {
  console.error('ERROR: asar 内无 dist/ 目录')
  process.exit(1)
}
console.log('\n--- dist/ ---')
console.log('dist keys:', Object.keys(dist.files || {}))

// 验证标志位提升到外层，避免 if 块内的 let 作用域问题
let preloadIsCjs = false
let indexIsCjs = false

const electronDir = dist.files ? dist.files.electron : null
if (electronDir && electronDir.files) {
  console.log('\n--- dist/electron/ ---')
  console.log('electron files:', Object.keys(electronDir.files))

  // 读取 preload.cjs 和 index.cjs 内容验证是否为 CJS
  for (const f of ['preload.cjs', 'index.cjs']) {
    const fileEntry = electronDir.files[f]
    if (fileEntry && fileEntry.offset !== undefined) {
      const dataStart = dataBase + parseInt(fileEntry.offset)
      const content = buf.slice(dataStart, dataStart + fileEntry.size).toString('utf8')
      const firstLine = content.split('\n')[0].slice(0, 100)
      const hasRequire = /require\(/.test(content)
      const hasImport = /^import\s/m.test(content)
      console.log(`\n${f}:`)
      console.log(`  size: ${fileEntry.size} bytes`)
      console.log(`  首行: ${firstLine}`)
      console.log(`  has require(: ${hasRequire}, has import: ${hasImport}`)
      if (f === 'preload.cjs') preloadIsCjs = hasRequire && !hasImport
      if (f === 'index.cjs') indexIsCjs = hasRequire && !hasImport
    }
  }

  // 检查 dist/src/renderer/
  const srcDir = dist.files ? dist.files['src'] : null
  if (srcDir && srcDir.files && srcDir.files.renderer) {
    const rendererDir = srcDir.files.renderer
    console.log('\n--- dist/src/renderer/ ---')
    console.log('renderer files:', Object.keys(rendererDir.files || {}))

    // 读取 index.html 验证资源引用
    if (rendererDir.files && rendererDir.files['index.html']) {
      const htmlEntry = rendererDir.files['index.html']
      const dataStart = dataBase + parseInt(htmlEntry.offset)
      const html = buf.slice(dataStart, dataStart + htmlEntry.size).toString('utf8')
      console.log('\nindex.html 中的资源引用:')
      const assetRefs = html.match(/(?:src|href)="[^"]+"/g)
      if (assetRefs) assetRefs.forEach(ref => console.log('  ', ref))
      console.log('has #root:', html.includes('id="root"'))
    }
  }

  // 检查 dist/assets/
  const assetsDir = dist.files ? dist.files.assets : null
  if (assetsDir && assetsDir.files) {
    const assetFiles = Object.keys(assetsDir.files)
    console.log('\n--- dist/assets/ (共', assetFiles.length, '个文件) ---')
    console.log('app-*.js:', assetFiles.filter(f => f.startsWith('app-')))
    console.log('mini-*.js:', assetFiles.filter(f => f.startsWith('mini-')))
    console.log('index-*.js:', assetFiles.filter(f => f.startsWith('index-') && f.endsWith('.js')))
    console.log('CSS:', assetFiles.filter(f => f.endsWith('.css')))
  }
}

console.log('\n=== 最终验证结果 ===')
console.log('dist/electron/preload.cjs → CJS:', preloadIsCjs ? '✓ 已确认 (require 存在, 无 import)' : '✗ 未确认')
console.log('dist/electron/index.cjs → CJS:', indexIsCjs ? '✓ 已确认 (require 存在, 无 import)' : '✗ 未确认')
console.log('dist/src/renderer/index.html:', dist.files && dist.files.src && dist.files.src.files && dist.files.src.files.renderer && dist.files.src.files.renderer.files && dist.files.src.files.renderer.files['index.html'] ? '✓ 存在' : '✗ 缺失')
console.log('dist/assets/ 存在:', assetsDirExists(header) ? '✓' : '✗')

function assetsDirExists(h) {
  return h.files && h.files.dist && h.files.dist.files && h.files.dist.files.assets
}

// ===== 生产 unpacked/asar 级可视化渲染验收 =====
// 目的：直接检查“最终 app.asar”是否包含可视化渲染所需的资源与音频同源链路，
// 而不是只验证 dist/ 或本地源码，防止“安装包仍是旧包/坏包”导致生产环境不可见。
const assetsDirForCheck = header.files.dist && header.files.dist.files && header.files.dist.files.assets
const assetNames = assetsDirForCheck && assetsDirForCheck.files ? Object.keys(assetsDirForCheck.files) : []
let visualizerChunkName = null
let mainBundleName = null
let sharedChunkName = null
for (const n of assetNames) {
  if (/^app-.*\.js$/.test(n)) mainBundleName = n
  if (/^index-.*\.js$/.test(n)) sharedChunkName = n
}

function readAsarAsset(name) {
  if (!name || !assetsDirForCheck || !assetsDirForCheck.files || !assetsDirForCheck.files[name]) return ''
  const entry = assetsDirForCheck.files[name]
  const dataStart = dataBase + parseInt(entry.offset)
  return buf.slice(dataStart, dataStart + entry.size).toString('utf8')
}

// 可视化 chunk 按内容签名识别（与 verify-dist 同口径）：
// chunk 文件名随共享产物归属变化（如新增歌词缓存共享依赖时会改名），
// 名字不能作为「产物缺失」的判据，必须看代码本身。
for (const n of assetNames) {
  if (!/\.js$/.test(n)) continue
  const text = readAsarAsset(n)
  if (text.includes('renderFx') && text.includes('createFxState') && text.includes('hasAudioSignal')) {
    visualizerChunkName = n
    break
  }
}

const mainBundleText = readAsarAsset(mainBundleName)
const visualizerText = readAsarAsset(visualizerChunkName)
const sharedChunkText = readAsarAsset(sharedChunkName)

const productionChecks = [
  ['asar 包含主渲染 bundle (app-*.js)', !!mainBundleName],
  ['asar 包含共享 chunk (index-*.js)', !!sharedChunkName],
  ['asar 包含可视化 chunk（renderFx + createFxState + hasAudioSignal）', !!visualizerChunkName],
  ['主 bundle 引用可视化 chunk', mainBundleText.includes(visualizerChunkName || '\0')],
  ['可视化 chunk 保留 renderFx', visualizerText.includes('renderFx')],
  ['可视化 chunk 保留 createFxState', visualizerText.includes('createFxState')],
  ['可视化 chunk 保留 hasAudioSignal', visualizerText.includes('hasAudioSignal')],
  [
    '音频同源链路保留 readAudioFile',
    [mainBundleText, sharedChunkText, visualizerText].some((t) => t.includes('readAudioFile')),
  ],
  [
    '音频同源链路保留 fs:read-audio-file',
    [mainBundleText, sharedChunkText, visualizerText].some((t) => t.includes('fs:read-audio-file')),
  ],
  ['asar 不含 docs/ 内部文档', !header.files.docs],
  ['asar 不含 node_modules（构建期依赖不应随包）', !header.files.node_modules],
  [
    'app.asar.unpacked 不含 node_modules（构建期依赖不应随包）',
    !fs.existsSync(path.join(resourcesDir, 'app.asar.unpacked', 'node_modules')),
  ],
]

console.log('\n--- 生产 unpacked/asar 可视化验收 ---')
let productionOk = true
for (const [label, ok] of productionChecks) {
  console.log(`${ok ? '✓' : '✗'} ${label}`)
  if (!ok) productionOk = false
}
if (!productionOk) {
  console.error('\nERROR: 生产 unpacked/asar 可视化验收未通过')
  process.exit(1)
}
