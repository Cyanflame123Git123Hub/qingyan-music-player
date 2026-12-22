/* eslint-disable @typescript-eslint/no-require-imports */
/**
 * E0.3 Spike：独立 PCM 频谱支路真机实测
 *
 * 用法：node --experimental-strip-types scripts/mpv-e03-spike.cjs
 *
 * 验证：128 频点 30fps 稳定、440Hz/1000Hz 峰值 bin 正确、seek 后同步、
 * 关闭时子进程与定时器清零（零开销）。原始数据写入 tmp/mpv-e03-report.json。
 */

const { spawn } = require('child_process')
const fs = require('fs')
const net = require('net')
const path = require('path')
const { pathToFileURL } = require('url')

const ROOT = path.join(__dirname, '..')
const MPV = path.join(ROOT, 'tools', 'mpv', 'mpv.exe')
const FFMPEG = require('@ffmpeg-installer/ffmpeg').path
const TMP = path.join(ROOT, 'tmp', 'mpv-e03')
const SAMPLE_RATE = 44100

/** 生成 4 秒双音段 WAV：0~2s 440Hz，2~4s 1000Hz（切换用于验证同步） */
function makeDualToneWav(filePath) {
  const seconds = 4
  const samples = SAMPLE_RATE * seconds
  const dataSize = samples * 2
  const buf = Buffer.alloc(44 + dataSize)
  buf.write('RIFF', 0)
  buf.writeUInt32LE(36 + dataSize, 4)
  buf.write('WAVE', 8)
  buf.write('fmt ', 12)
  buf.writeUInt32LE(16, 16)
  buf.writeUInt16LE(1, 20)
  buf.writeUInt16LE(1, 22)
  buf.writeUInt32LE(SAMPLE_RATE, 24)
  buf.writeUInt32LE(SAMPLE_RATE * 2, 28)
  buf.writeUInt16LE(2, 32)
  buf.writeUInt16LE(16, 34)
  buf.write('data', 36)
  buf.writeUInt32LE(dataSize, 40)
  for (let i = 0; i < samples; i++) {
    const t = i / SAMPLE_RATE
    const freq = t < 2 ? 440 : 1000
    const v = Math.round(Math.sin(2 * Math.PI * freq * t) * 0.4 * 32767)
    buf.writeInt16LE(v, 44 + i * 2)
  }
  fs.writeFileSync(filePath, buf)
}

function pct(sorted, p) {
  if (!sorted.length) return 0
  return Math.round(sorted[Math.min(sorted.length - 1, Math.floor((sorted.length - 1) * p))] * 10) / 10
}

function stats(values) {
  const sorted = [...values].sort((a, b) => a - b)
  return { count: sorted.length, min: pct(sorted, 0), p50: pct(sorted, 0.5), p95: pct(sorted, 0.95), max: pct(sorted, 1) }
}

function peakBin(frequency) {
  let peak = 0
  for (let i = 1; i < frequency.length; i++) if (frequency[i] > frequency[peak]) peak = i
  return peak
}

function connectIpc(endpoint, retries = 30) {
  return new Promise((resolve, reject) => {
    let attempts = 0
    const timer = setInterval(() => {
      if (++attempts > retries) {
        clearInterval(timer)
        reject(new Error('mpv IPC 连接超时'))
        return
      }
      const sock = net.connect(endpoint)
      sock.on('connect', () => {
        clearInterval(timer)
        resolve(sock)
      })
      sock.on('error', () => sock.destroy())
    }, 80)
  })
}

async function main() {
  const { SpectrumBridge } = await import(
    pathToFileURL(path.join(ROOT, 'src', 'main', 'mpv', 'SpectrumBridge.ts')).href
  )
  fs.mkdirSync(TMP, { recursive: true })
  const wav = path.join(TMP, 'dual-tone.wav')
  makeDualToneWav(wav)

  const endpoint = `\\\\.\\pipe\\qingyan-mpv-e03-${process.pid}`
  const mpv = spawn(MPV, [
    '--no-config', '--idle=yes', '--force-window=no', '--no-video',
    '--ao=null', `--input-ipc-server=${endpoint}`, '--msg-level=all=warn',
  ], { stdio: 'ignore' })
  const sock = await connectIpc(endpoint)
  sock.setEncoding('utf8')
  let buf = ''
  let nextId = 1
  const pending = new Map()
  let currentTime = 0
  sock.on('data', (chunk) => {
    buf += chunk
    let idx
    while ((idx = buf.indexOf('\n')) >= 0) {
      const line = buf.slice(0, idx).trim()
      buf = buf.slice(idx + 1)
      if (!line) continue
      const msg = JSON.parse(line)
      if (msg.request_id !== undefined) {
        const p = pending.get(msg.request_id)
        if (p) { pending.delete(msg.request_id); clearTimeout(p.timer); p.resolve(msg) }
      } else if (msg.event === 'property-change' && msg.name === 'time-pos') {
        currentTime = Number(msg.data) || 0
      }
    }
  })
  const cmd = (command) => new Promise((resolve, reject) => {
    const request_id = nextId++
    const timer = setTimeout(() => { pending.delete(request_id); reject(new Error('IPC 超时')) }, 3000)
    pending.set(request_id, { resolve, timer })
    sock.write(JSON.stringify({ command, request_id }) + '\n')
  })

  await cmd(['observe_property', 1, 'time-pos'])
  await cmd(['loadfile', wav, 'replace'])

  const bridge = new SpectrumBridge({ ffmpegPath: FFMPEG, sampleRate: 22050, fps: 30 })
  const frames = []
  const off = bridge.onFrame((f) => frames.push({ ...f, at: performance.now(), t: currentTime, bin: peakBin(f.frequency) }))
  bridge.start(wav, () => currentTime)

  const captureMs = 3400
  await new Promise((r) => setTimeout(r, captureMs))
  const firstSegment = frames.filter((f) => f.t > 0.3 && f.t < 1.8)
  const secondSegment = frames.filter((f) => f.t > 2.2 && f.t < 3.3)
  const activeFrames = frames.filter((f) => f.active)
  const intervals = frames.slice(1).map((f, i) => f.at - frames[i].at)

  // seek 回 0.5s，验证同步后 440Hz 峰值恢复
  await cmd(['seek', 0.5, 'absolute+exact'])
  const seekMark = performance.now()
  let syncDelayMs = -1
  const deadline = Date.now() + 2000
  while (Date.now() < deadline) {
    if (frames.some((f) => f.at >= seekMark && f.active && f.t > 0.4 && f.t < 1.5 && f.bin >= 4 && f.bin <= 6)) {
      syncDelayMs = Math.round(performance.now() - seekMark)
      break
    }
    await new Promise((r) => setTimeout(r, 30))
  }
  off()
  bridge.stop()
  const runningAfterStop = bridge.isRunning
  await new Promise((r) => setTimeout(r, 150))
  sock.end()
  mpv.kill()

  const report = {
    timestamp: new Date().toISOString(),
    durationMs: captureMs,
    totalFrames: frames.length,
    activeFrames: activeFrames.length,
    activeRatio: Math.round((activeFrames.length / Math.max(1, frames.length)) * 1000) / 10,
    fps: Math.round((frames.length / (captureMs / 1000)) * 10) / 10,
    frameIntervalMs: stats(intervals),
    freqBins: { expected440: 5, expected1000: 12 },
    firstSegment: {
      frames: firstSegment.length,
      activeRatio: Math.round((firstSegment.filter((f) => f.active).length / Math.max(1, firstSegment.length)) * 1000) / 10,
      peakBinMedian: pct(firstSegment.map((f) => f.bin).sort((a, b) => a - b), 0.5),
      meanPeakStrength: Math.round(firstSegment.reduce((s, f) => s + Math.max(...f.frequency), 0) / Math.max(1, firstSegment.length)),
    },
    secondSegment: {
      frames: secondSegment.length,
      activeRatio: Math.round((secondSegment.filter((f) => f.active).length / Math.max(1, secondSegment.length)) * 1000) / 10,
      peakBinMedian: pct(secondSegment.map((f) => f.bin).sort((a, b) => a - b), 0.5),
      meanPeakStrength: Math.round(secondSegment.reduce((s, f) => s + Math.max(...f.frequency), 0) / Math.max(1, secondSegment.length)),
    },
    seekSyncDelayMs: syncDelayMs,
    runningAfterStop,
  }
  fs.writeFileSync(path.join(ROOT, 'tmp', 'mpv-e03-report.json'), JSON.stringify(report, null, 2))
  console.log(JSON.stringify(report, null, 2))
  const pass = report.fps >= 27 && report.activeRatio >= 80 &&
    report.firstSegment.peakBinMedian >= 4 && report.firstSegment.peakBinMedian <= 6 &&
    report.secondSegment.peakBinMedian >= 11 && report.secondSegment.peakBinMedian <= 13 &&
    report.seekSyncDelayMs >= 0 && report.seekSyncDelayMs < 1200 && !runningAfterStop
  console.log('\nE0.3 判定:', pass ? 'PASS' : 'FAIL')
  process.exit(pass ? 0 : 1)
}

main().catch((err) => {
  console.error(err)
  process.exit(1)
})
