/**
 * 测试环境全局设置
 */
import { vi } from 'vitest'

// Mock Electron API
vi.mock('electron', () => ({
  contextBridge: {
    exposeInMainWorld: vi.fn(),
  },
  ipcRenderer: {
    send: vi.fn(),
    invoke: vi.fn(),
    on: vi.fn(),
    removeListener: vi.fn(),
  },
}))

// Global DOM mocks
Object.assign(global, {
  Audio: class {
    src = ''
    crossOrigin = null
    volume = 0.8
    muted = false
    currentTime = 0
    duration = 0
    paused = true
    error = null
    addEventListener() {}
    removeEventListener() {}
    play() { return Promise.resolve() }
    pause() {}
    load() {}
  },
  AudioContext: class {
    createAnalyser() { return { fftSize: 256, frequencyBinCount: 128, getByteFrequencyData() {} } }
    createBiquadFilter() { return { type: 'peaking', frequency: { value: 440 }, gain: { value: 0 }, Q: { value: 1 } } }
    createGain() { return { gain: { value: 0.8 } } }
    createMediaElementSource() { return { connect() {} } }
    destination = { context: this }
    connect() {}
    start() {}
    close() { return Promise.resolve() }
  },
  window: { ...window, Audio: global.Audio, AudioContext: global.AudioContext },
})
