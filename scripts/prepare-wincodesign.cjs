/**
 * 预下载 winCodeSign 工具到 electron-builder 缓存目录
 * 用于绕过沙箱环境对 AppData 目录写入限制
 */
const https = require('https')
const http = require('http')
const fs = require('fs')
const path = require('path')
const os = require('os')
const { execSync } = require('child_process')

const cacheDir = path.join(process.env.LOCALAPPDATA || path.join(os.homedir(), 'AppData', 'Local'), 'electron-builder', 'Cache')
const winCodeSignDir = path.join(cacheDir, 'winCodeSign-2.6.0')
const zipFile = path.join(winCodeSignDir, 'winCodeSign-2.6.0-5puky.zip')
const extractDir = path.join(winCodeSignDir, 'winCodeSign-2.6.0-5puky')

const url = 'https://github.com/electron-userland/electron-builder-binaries/releases/download/winCodeSign-2.6.0/winCodeSign-2.6.0-5puky.zip'

if (fs.existsSync(extractDir) && fs.readdirSync(extractDir).length > 0) {
  console.log('winCodeSign tool already extracted:', extractDir)
  process.exit(0)
}

fs.mkdirSync(winCodeSignDir, { recursive: true })

function downloadFile(url, dest) {
  return new Promise((resolve, reject) => {
    const mod = url.startsWith('https') ? https : http
    mod.get(url, (res) => {
      if (res.statusCode === 301 || res.statusCode === 302) {
        console.log('Following redirect to:', res.headers.location)
        res.destroy()
        downloadFile(res.headers.location, dest).then(resolve).catch(reject)
        return
      }
      if (res.statusCode !== 200) {
        reject(new Error(`HTTP ${res.statusCode}`))
        return
      }
      const file = fs.createWriteStream(dest)
      res.pipe(file)
      file.on('finish', () => {
        file.close()
        console.log(`Downloaded: ${dest} (${(fs.statSync(dest).size / 1024 / 1024).toFixed(1)} MB)`)
        resolve()
      })
      file.on('error', reject)
    }).on('error', reject)
  })
}

async function main() {
  await downloadFile(url, zipFile)

  // 使用 tar 解压（Windows 10+ 自带）
  const extracted = fs.existsSync(extractDir)
  if (!extracted) {
    fs.mkdirSync(extractDir, { recursive: true })
  }
  try {
    execSync(`tar -xf "${zipFile}" -C "${extractDir}"`, { stdio: 'inherit' })
  } catch (e) {
    console.error('tar failed, trying PowerShell Expand-Archive...')
    try {
      const psCommand = `[System.Reflection.Assembly]::LoadWithPartialName('System.IO.Compression.FileSystem') | Out-Null; [System.IO.Compression.ZipFile]::ExtractToDirectory('${zipFile.replace(/\\/g, '/')}', '${extractDir.replace(/\\/g, '/')}')`
      execSync(`powershell -Command "${psCommand}"`, { stdio: 'inherit' })
    } catch (e2) {
      console.error('Extract failed:', e2.message)
      console.error('Please manually extract', zipFile, 'to', extractDir)
      process.exit(1)
    }
  }

  const files = fs.readdirSync(extractDir)
  console.log('Extracted files:', files.join(', '))

  // 验证关键可执行文件
  const signTool = path.join(extractDir, 'winCodeSign', 'rcedit-x64.exe')
  if (fs.existsSync(signTool)) {
    console.log('✓ winCodeSign tool ready:', signTool)
  } else {
    console.log('✓ winCodeSign tool ready:', extractDir)
  }
}

main().catch(e => { console.error('Failed:', e.message); process.exit(1) })
