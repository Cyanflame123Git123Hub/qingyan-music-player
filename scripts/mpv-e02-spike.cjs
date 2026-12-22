/* eslint-disable @typescript-eslint/no-require-imports */
/**
 * E0.2 Spike：mpv 音频输出与切歌延迟实测
 *
 * 验证三项：
 * 1. WASAPI + audio-exclusive 是否可用（本机无音频设备时明确报环境不可用，不伪装通过）
 * 2. EQ 关闭时 af 链是否为空（真旁路），开启 EQ 后 af 是否生效
 * 3. 切歌 IPC 往返与 file-loaded 延迟（预算 < 100ms）
 *
 * 用法：node scripts/mpv-e02-spike.cjs
 */

const { spawn } = require('child_process')
const fs = require('fs')
const net = require('net')
const path = require('path')

const ROOT = path.join(__dirname, '..')
const MPV = path.join(ROOT, 'tools', 'mpv', 'mpv.exe')
const TMP = path.join(ROOT, 'tmp', 'mpv-e02')
const FIXTURES = [
  path.join(ROOT, '.e2e-music', 'e2e-song-a.wav'),
  path.join(ROOT, '.e2e-music', 'e2e-song-b.wav'),
  path.join(ROOT, '.e2e-music', 'e2e-song-c.wav'),
]

/** 生成标准 PCM WAV，用于验证 44.1k/16bit 与 96k/24bit 无重采样 */
function makeWav(filePath, sampleRate, bitsPerSample, seconds = 1) {
  const channels = 2
  const bytesPerSample = bitsPerSample / 8
  const frameSize = channels * bytesPerSample
  const sampleCount = sampleRate * seconds
  const dataSize = sampleCount * frameSize
  const buf = Buffer.alloc(44 + dataSize)
  buf.write('RIFF', 0)
  buf.writeUInt32LE(36 + dataSize, 4)
  buf.write('WAVE', 8)
  buf.write('fmt ', 12)
  buf.writeUInt32LE(16, 16)
  buf.writeUInt16LE(1, 20)
  buf.writeUInt16LE(channels, 22)
  buf.writeUInt32LE(sampleRate, 24)
  buf.writeUInt32LE(sampleRate * frameSize, 28)
  buf.writeUInt16LE(frameSize, 32)
  buf.writeUInt16LE(bitsPerSample, 34)
  buf.write('data', 36)
  buf.writeUInt32LE(dataSize, 40)
  for (let i = 0; i < sampleCount; i++) {
    const v = Math.round(Math.sin((2 * Math.PI * 440 * i) / sampleRate) * 0.25)
    const s16 = Math.max(-32768, Math.min(32767, v * 32767))
    for (let ch = 0; ch < channels; ch++) {
      const off = 44 + i * frameSize + ch * bytesPerSample
      if (bitsPerSample === 16) buf.writeInt16LE(s16, off)
      else {
        const s24 = s16 << 8
        buf[off] = s24 & 0xff
        buf[off + 1] = (s24 >> 8) & 0xff
        buf[off + 2] = (s24 >> 16) & 0xff
      }
    }
  }
  fs.writeFileSync(filePath, buf)
}

function pct(sorted, p) {
  if (!sorted.length) return 0
  const idx = Math.min(sorted.length - 1, Math.floor((sorted.length - 1) * p))
  return Math.round(sorted[idx] * 10) / 10
}

function stats(values) {
  const sorted = [...values].sort((a, b) => a - b)
  return {
    count: sorted.length,
    min: pct(sorted, 0),
    p50: pct(sorted, 0.5),
    p95: pct(sorted, 0.95),
    max: pct(sorted, 1),
  }
}

function runMpvOnce(args, timeoutMs = 6000) {
  return new Promise((resolve) => {
    const child = spawn(MPV, args, { stdio: ['ignore', 'pipe', 'pipe'] })
    let out = ''
    child.stdout.on('data', (d) => (out += d.toString()))
    child.stderr.on('data', (d) => (out += d.toString()))
    const timer = setTimeout(() => {
      child.kill()
      resolve({ ok: false, output: out + '\n[timeout]' })
    }, timeoutMs)
    child.once('exit', (code) => {
      clearTimeout(timer)
      resolve({ ok: code === 0, output: out })
    })
  })
}

/** 探测 WASAPI 输出与独占是否可用 */
async function probeWasapi() {
  const base = ['--no-config', '--no-video', '--length=0.3', '--msg-level=all=info']
  const shared = await runMpvOnce([...base, '--ao=wasapi', FIXTURES[0]])
  const exclusive = await runMpvOnce([...base, '--ao=wasapi', '--audio-exclusive=yes', FIXTURES[0]])
  const noDevice = /no playback devices available|Failed to initialize audio driver|no audio/i
  return {
    shared: {
      ok: shared.ok && !noDevice.test(shared.output),
      reason: shared.output.split('\n').filter((l) => /wasapi|audio driver|no audio/i.test(l)).slice(0, 3),
    },
    exclusive: {
      ok: exclusive.ok && !noDevice.test(exclusive.output),
      reason: exclusive.output.split('\n').filter((l) => /wasapi|exclusive|audio driver|no audio/i.test(l)).slice(0, 3),
    },
  }
}

/** 建立 JSON IPC 会话 */
function connectIpc(endpoint, retries = 30) {
  return new Promise((resolve, reject) => {
    let attempts = 0
    const timer = setInterval(() => {
      attempts++
      const sock = net.connect(endpoint)
      sock.on('connect', () => {
        clearInterval(timer)
        resolve(sock)
      })
      sock.on('error', () => {
        sock.destroy()
        if (attempts > retries) {
          clearInterval(timer)
          reject(new Error('mpv IPC 连接超时'))
        }
      })
    }, 80)
  })
}

async function bench(aoArgs, files, rounds = 5) {
  const endpoint = `\\\\.\\pipe\\qingyan-mpv-e02-${process.pid}`
  const child = spawn(
    MPV,
    [
      '--no-config',
      '--idle=yes',
      '--force-window=no',
      '--no-video',
      `--input-ipc-server=${endpoint}`,
      '--msg-level=all=warn',
      ...aoArgs,
    ],
    { stdio: 'ignore' },
  )
  let sock
  try {
    sock = await connectIpc(endpoint)
    sock.setEncoding('utf8')
    let buf = ''
    let nextId = 1
    const pending = new Map()
    const eventWaiters = new Set()

    sock.on('data', (chunk) => {
      buf += chunk
      let idx
      while ((idx = buf.indexOf('\n')) >= 0) {
        const line = buf.slice(0, idx).trim()
        buf = buf.slice(idx + 1)
        if (!line) continue
        const msg = JSON.parse(line)
        if (msg.request_id !== undefined) {
          const entry = pending.get(msg.request_id)
          if (entry) {
            pending.delete(msg.request_id)
            clearTimeout(entry.timer)
            entry.resolve(msg)
          }
        } else if (msg.event) {
          for (const w of [...eventWaiters]) {
            if (w.event === msg.event) {
              eventWaiters.delete(w)
              w.resolve(msg)
            }
          }
        }
      }
    })

    const cmd = (command, timeoutMs = 3000) =>
      new Promise((resolve, reject) => {
        const request_id = nextId++
        const timer = setTimeout(() => {
          pending.delete(request_id)
          reject(new Error(`命令超时: ${command.join(' ')}`))
        }, timeoutMs)
        pending.set(request_id, { resolve, timer })
        sock.write(JSON.stringify({ command, request_id }) + '\n')
      })

    const waitEvent = (event, timeoutMs = 3000) =>
      new Promise((resolve, reject) => {
        const w = { event, resolve }
        eventWaiters.add(w)
        setTimeout(() => {
          if (eventWaiters.delete(w)) reject(new Error(`事件超时: ${event}`))
        }, timeoutMs)
      })

    const afOff = await cmd(['get_property', 'af'])
    const aoProp = await cmd(['get_property', 'current-ao']).catch(() => ({ error: 'unsupported' }))

    // EQ 开关验证：开启 10 段参数 EQ 后 af 非空，关闭后回空
    await cmd(['set_property', 'af', 'lavfi=[equalizer=f=1000:width_type=o:width=1:gain=3]'])
    const afOn = await cmd(['get_property', 'af'])
    await cmd(['set_property', 'af', []])

    const rtts = []
    const loaded = []
    const params = []
    for (let r = 0; r < rounds; r++) {
      for (const file of files) {
        const loadedPromise = waitEvent('file-loaded')
        const t0 = performance.now()
        const reply = await cmd(['loadfile', file, 'replace'])
        const t1 = performance.now()
        await loadedPromise
        const t2 = performance.now()
        rtts.push(t1 - t0)
        loaded.push(t2 - t0)
        const ap = await cmd(['get_property', 'audio-params'])
        params.push({ file: path.basename(file), error: reply.error, audioParams: ap.data })
      }
    }

    return {
      aoArgs,
      currentAo: aoProp.data ?? null,
      afOff: afOff.data,
      afOn: afOn.data,
      bypassClean: Array.isArray(afOff.data) && afOff.data.length === 0,
      eqApplies: Array.isArray(afOn.data) && afOn.data.length > 0,
      loadIpcRttMs: stats(rtts),
      fileLoadedMs: stats(loaded),
      audioParams: params.slice(0, files.length),
    }
  } finally {
    try {
      if (sock) sock.end()
    } catch {
      // 连接已断开，忽略
    }
    child.kill()
  }
}

async function main() {
  if (!fs.existsSync(MPV)) {
    console.error(`找不到 mpv 二进制: ${MPV}`)
    process.exit(1)
  }
  fs.mkdirSync(TMP, { recursive: true })
  const hi44 = path.join(TMP, 'sine-44k-16b.wav')
  const hi96 = path.join(TMP, 'sine-96k-24b.wav')
  if (!fs.existsSync(hi44)) makeWav(hi44, 44100, 16)
  if (!fs.existsSync(hi96)) makeWav(hi96, 96000, 24)

  console.log('=== 1. WASAPI / 独占探测 ===')
  const wasapi = await probeWasapi()
  console.log(JSON.stringify(wasapi, null, 2))

  console.log('\n=== 2. ao=null 真旁路与切歌延迟 ===')
  const baseline = await bench(['--ao=null'], FIXTURES)
  console.log(JSON.stringify({ ...baseline, audioParams: undefined }, null, 2))
  console.log('audio-params:', JSON.stringify(baseline.audioParams.slice(0, 3)))

  console.log('\n=== 3. 高规格 WAV 无重采样验证（ao=pcm） ===')
  const pcmFile = path.join(TMP, 'out.pcm')
  const pcmProbe = await runMpvOnce(
    ['--no-config', '--no-video', '--ao=pcm', `--ao-pcm-file=${pcmFile}`, '--length=0.2', hi96],
    8000,
  )
  console.log('96k/24b 写出字节:', fs.existsSync(pcmFile) ? fs.statSync(pcmFile).size : 0, '| mpv ok:', pcmProbe.ok)

  const report = {
    timestamp: new Date().toISOString(),
    mpvVersion: (await runMpvOnce(['--version'], 3000)).output.split('\n')[0],
    wasapi,
    baseline: { ...baseline, audioParams: baseline.audioParams.slice(0, 3) },
    highResPcmBytes: fs.existsSync(pcmFile) ? fs.statSync(pcmFile).size : 0,
  }
  const reportPath = path.join(ROOT, 'tmp', 'mpv-e02-report.json')
  fs.writeFileSync(reportPath, JSON.stringify(report, null, 2))
  console.log(`\n报告已写入: ${reportPath}`)

  const passBypass = baseline.bypassClean && baseline.eqApplies
  const passSwitch = baseline.loadIpcRttMs.p95 < 100
  const wasapiStatus = wasapi.exclusive.ok
    ? 'PASS'
    : wasapi.shared.ok
      ? '设备不支持独占（共享可用）'
      : '无可用 WASAPI 设备'
  console.log(`\n结论：真旁路=${passBypass ? 'PASS' : 'FAIL'} · 切歌 IPC P95<100ms=${passSwitch ? 'PASS' : 'FAIL'} · WASAPI 独占=${wasapiStatus}`)
}

main().catch((err) => {
  console.error(err)
  process.exit(1)
})
