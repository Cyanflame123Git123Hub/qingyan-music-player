/**
 * 从 asar 内提取 dist/electron/*.js 到 _diag/ 目录，用于静态诊断。
 * 实现参考 verify-asar.cjs 的 pickle/JSON header 定位逻辑。
 */
const fs = require('fs')
const path = require('path')

const projectRoot = path.resolve(__dirname, '..')
const asarPath = path.join(projectRoot, 'release', 'win-unpacked', 'resources', 'app.asar')
const outDir = path.join(projectRoot, '_diag')

const buf = fs.readFileSync(asarPath)
const jsonStartMarker = '{"files"'
const jsonStartIdx = buf.indexOf(jsonStartMarker)
if (jsonStartIdx === -1) {
  console.error('ERROR: 找不到 asar header JSON 起点')
  process.exit(1)
}

let depth = 0
let jsonEndIdx = jsonStartIdx
for (let i = jsonStartIdx; i < buf.length; i++) {
  if (buf[i] === 0x7b) depth++
  else if (buf[i] === 0x7d) {
    depth--
    if (depth === 0) {
      jsonEndIdx = i + 1
      break
    }
  }
}
const headerJson = buf.slice(jsonStartIdx, jsonEndIdx).toString('utf8')
const header = JSON.parse(headerJson)
// asar pickle 格式（JSON string 部分）：
// [4-byte pickle size][4-byte jsonSize][JSON data (padded to 4-byte alignment)][file data...]
// 文件数据区起点 = jsonStartIdx + ((jsonSizeActual + 3) & ~3)
const jsonSizeActual = jsonEndIdx - jsonStartIdx
const paddedJsonSize = ((jsonSizeActual + 3) & ~3)
const dataBase = jsonStartIdx + paddedJsonSize
console.log('jsonStartIdx:', jsonStartIdx, 'jsonSize:', jsonSizeActual, 'padded:', paddedJsonSize, 'dataBase:', dataBase)

const dist = header.files.dist
const electronDir = dist.files ? dist.files.electron : null
if (!electronDir || !electronDir.files) {
  console.error('ERROR: asar 内无 dist/electron 目录')
  process.exit(1)
}

if (!fs.existsSync(outDir)) fs.mkdirSync(outDir, { recursive: true })
for (const f of Object.keys(electronDir.files)) {
  const entry = electronDir.files[f]
  if (entry.offset === undefined || entry.size === undefined) continue
  const dataStart = dataBase + parseInt(entry.offset)
  const content = buf.slice(dataStart, dataStart + entry.size)
  const outPath = path.join(outDir, f)
  fs.writeFileSync(outPath, content)
  console.log(`已提取: ${outPath} (${content.length} bytes)`)
}

// 同时提取 dist/src/renderer/index.html 和 dist/assets/ 用于后续检查
const srcDir = dist.files ? dist.files['src'] : null
if (srcDir && srcDir.files && srcDir.files.renderer) {
  const rendererDir = srcDir.files.renderer
  for (const f of Object.keys(rendererDir.files)) {
    const entry = rendererDir.files[f]
    if (entry.offset === undefined || entry.size === undefined) continue
    const dataStart = dataBase + parseInt(entry.offset)
    const content = buf.slice(dataStart, dataStart + entry.size)
    const outPath = path.join(outDir, 'renderer', f)
    if (!fs.existsSync(path.dirname(outPath))) fs.mkdirSync(path.dirname(outPath), { recursive: true })
    fs.writeFileSync(outPath, content)
    console.log(`已提取: ${outPath} (${content.length} bytes)`)
  }
}

console.log('\n=== 提取完成 ===')
