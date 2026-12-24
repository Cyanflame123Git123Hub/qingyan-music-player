/**
 * verify-dist.cjs - 出包前 dist 级验收
 *
 * 目的：在 electron-builder 打包之前，先校验本地 dist/ 是否已包含
 * “可视化渲染链 + 音频同源链路”所需的关键资源与符号，避免把坏 dist 打进 asar。
 *
 * 与 verify-asar.cjs 的分工：
 * - 本脚本：出包前，直接检查仓库内 dist/（未进 asar）
 * - verify-asar.cjs：出包后，检查最终 win-unpacked/resources/app.asar
 */

const fs = require('fs')
const path = require('path')

const projectRoot = path.resolve(__dirname, '..')
const distDir = path.join(projectRoot, 'dist')

if (!fs.existsSync(distDir)) {
  console.error(`ERROR: dist/ 目录不存在：${distDir}`)
  console.error('  请先执行 pnpm exec vite build')
  process.exit(1)
}

const assetsDir = path.join(distDir, 'assets')
const rendererDir = path.join(distDir, 'src', 'renderer')
const electronDir = path.join(distDir, 'electron')

if (!fs.existsSync(assetsDir)) {
  console.error(`ERROR: dist/assets/ 缺失：${assetsDir}`)
  process.exit(1)
}
if (!fs.existsSync(rendererDir)) {
  console.error(`ERROR: dist/src/renderer/ 缺失：${rendererDir}`)
  process.exit(1)
}
if (!fs.existsSync(electronDir)) {
  console.error(`ERROR: dist/electron/ 缺失：${electronDir}`)
  process.exit(1)
}

function listFiles(dir) {
  try {
    return fs.readdirSync(dir)
  } catch {
    return []
  }
}

function readTextSafe(file) {
  try {
    return fs.readFileSync(file, 'utf8')
  } catch {
    return ''
  }
}

const assetNames = listFiles(assetsDir)
let mainBundleName = null
let sharedChunkName = null
let visualizerChunkName = null

for (const name of assetNames) {
  if (/^app-.*\.js$/.test(name)) mainBundleName = name
  if (/^index-.*\.js$/.test(name)) sharedChunkName = name
}

// 可视化 chunk 按「内容签名」识别，而不是按文件名。
// 文件名取决于 Rollup 共享产物的归属模块：一旦可视化链旁边新增了共享依赖
// （例如桌面背景窗口引入歌词缓存），同一 chunk 会被改名为 LyricCache-* ——
// 文件改名不等于代码缺失，按名字验收会把正常产物误判为坏包。
function hasVisualizerSignature(text) {
  return text.includes('renderFx') && text.includes('createFxState') && text.includes('hasAudioSignal')
}
for (const name of assetNames) {
  if (!/\.js$/.test(name)) continue
  const text = readTextSafe(path.join(assetsDir, name))
  if (hasVisualizerSignature(text)) {
    visualizerChunkName = name
    break
  }
}

const mainBundleText = mainBundleName ? readTextSafe(path.join(assetsDir, mainBundleName)) : ''
const sharedChunkText = sharedChunkName ? readTextSafe(path.join(assetsDir, sharedChunkName)) : ''
const visualizerText = visualizerChunkName ? readTextSafe(path.join(assetsDir, visualizerChunkName)) : ''
const indexHtml = readTextSafe(path.join(rendererDir, 'index.html'))

// 出包前 dist 级验收：检查关键资源是否存在、引用是否完整、关键符号是否保留
const distChecks = [
  ['dist/assets/ 包含主渲染 bundle (app-*.js)', !!mainBundleName],
  ['dist/assets/ 包含共享 chunk (index-*.js)', !!sharedChunkName],
  ['dist/assets/ 包含可视化 chunk（renderFx + createFxState + hasAudioSignal）', !!visualizerChunkName],
  ['dist/src/renderer/index.html 引用可视化 chunk', !!visualizerChunkName && indexHtml.includes(visualizerChunkName)],
  ['主 bundle 引用可视化 chunk', !!visualizerChunkName && mainBundleText.includes(visualizerChunkName)],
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
]

console.log('\n--- 出包前 dist 级可视化验收 ---')
let allPass = true
for (const [label, ok] of distChecks) {
  console.log(`${ok ? '✓' : '✗'} ${label}`)
  if (!ok) allPass = false
}

if (!allPass) {
  console.error('\nERROR: 出包前 dist 级可视化验收未通过，请勿继续 electron-builder 打包')
  process.exit(1)
}

console.log('\n✅ dist 级验收通过：可进入 electron-builder 出包')
