/**
 * 主进程大小写不敏感路径解析单测
 * 覆盖跨平台（Linux 大小写敏感 / Windows 大小写不敏感）候选路径规整与目录条目缓存失效。
 */

import { describe, it, expect, afterEach } from 'vitest'
import { mkdtempSync, rmSync, writeFileSync, utimesSync, statSync } from 'fs'
import { tmpdir } from 'os'
import { join } from 'path'
import { clearCaseInsensitiveDirCache, findActualCasePath } from '@main/case-insensitive-path'

const dirs: string[] = []
function makeDir(): string {
  const d = mkdtempSync(join(tmpdir(), 'qy-case-path-'))
  dirs.push(d)
  return d
}

afterEach(() => {
  clearCaseInsensitiveDirCache()
  for (const d of dirs.splice(0)) rmSync(d, { recursive: true, force: true })
})

describe('findActualCasePath', () => {
  it('精确命中直接返回原路径，大小写不同时规整为磁盘真实大小写', () => {
    const dir = makeDir()
    writeFileSync(join(dir, 'album.jpg'), 'x')
    expect(findActualCasePath(join(dir, 'album.jpg'))).toBe(join(dir, 'album.jpg'))
    expect(findActualCasePath(join(dir, 'ALBUM.JPG'))).toBe(join(dir, 'album.jpg'))
    expect(findActualCasePath(join(dir, 'Cover.PNG'))).toBeNull()
  })

  it('无匹配条目或目录不存在时返回 null', () => {
    const dir = makeDir()
    writeFileSync(join(dir, 'album.jpg'), 'x')
    expect(findActualCasePath(join(dir, 'Song.LRC'))).toBeNull()
    expect(findActualCasePath(join(dir, 'missing', 'album.jpg'))).toBeNull()
  })

  it('目录 mtime 变更后重新读取目录条目（新建文件可被命中）', () => {
    let mtime = 1000
    let entries = ['album.jpg']
    let reads = 0
    const deps = {
      statDir: () => ({ mtimeMs: mtime }),
      readdir: () => {
        reads++
        return entries
      },
    }
    const target = join('/music', 'Song.LRC')
    expect(findActualCasePath(target, deps)).toBeNull()
    expect(reads).toBe(1)
    // 同一 mtime 复用缓存
    expect(findActualCasePath(target, deps)).toBeNull()
    expect(reads).toBe(1)
    // 目录内容变化：更新 mtime 与条目，缓存失效
    mtime = 2000
    entries = ['album.jpg', 'Song.LRC']
    expect(findActualCasePath(target, deps)).toBe(join('/music', 'Song.LRC'))
    expect(reads).toBe(2)
  })

  it('缓存容量有上限，不随目录数无限增长', () => {
    let reads = 0
    const deps = {
      statDir: (dir: string) => ({ mtimeMs: dir.length }),
      readdir: (dir: string) => {
        reads++
        return [dir]
      },
    }
    for (let i = 0; i < 300; i++) {
      findActualCasePath(join(`/dir-${i}`, 'a.jpg'), deps)
    }
    // 首目录已被淘汰，再次探测需重新 readdir
    const before = reads
    findActualCasePath(join('/dir-0', 'a.jpg'), deps)
    expect(reads).toBe(before + 1)
  })

  it('真实目录新增大写文件后（mtime 变化）可命中', () => {
    const dir = makeDir()
    expect(findActualCasePath(join(dir, 'Song.LRC'))).toBeNull()
    writeFileSync(join(dir, 'Song.LRC'), 'lyric')
    const st = statSync(dir)
    utimesSync(dir, st.atime, new Date(st.mtimeMs + 2000))
    expect(findActualCasePath(join(dir, 'song.lrc'))).toBe(join(dir, 'Song.LRC'))
  })
})
