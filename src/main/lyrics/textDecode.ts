/**
 * 歌词文本编码嗅探（主进程）
 *
 * `lyric:read` 曾以固定 UTF-8 读盘：Windows 记事本 / 老工具保存的 GBK、UTF-16LE
 * 歌词会整篇乱码。这里把读到的字节做 BOM 优先 + 无 BOM 启发式嗅探：
 * 1. UTF-8 BOM（EF BB BF）
 * 2. UTF-16LE / UTF-16BE BOM（FF FE / FE FF）
 * 3. 无 BOM：按前 200 字节零字节分布判断 UTF-16
 * 4. 严格 UTF-8 校验（fatal）通过则按 UTF-8
 * 5. 回退 GBK（gb18030 超集由 TextDecoder('gbk') 提供）
 * 6. 最后兜底非严格 UTF-8（不抛错）
 */

/** 解 UTF-16BE：逐对字节交换后交给 utf-16le 解码器（不依赖 ICU 的 utf-16be） */
function decodeUtf16Be(bytes: Uint8Array): string {
  const evenLen = bytes.length - (bytes.length % 2)
  const swapped = new Uint8Array(evenLen)
  for (let i = 0; i + 1 < evenLen; i += 2) {
    swapped[i] = bytes[i + 1]
    swapped[i + 1] = bytes[i]
  }
  return new TextDecoder('utf-16le').decode(swapped)
}

/** 去掉解码结果开头的 BOM 字符（防止 subarray 未覆盖到的场景） */
function stripBomChar(text: string): string {
  return text.charCodeAt(0) === 0xfeff ? text.slice(1) : text
}

export function decodeLyricBuffer(buf: Uint8Array): string {
  if (!buf || buf.length === 0) return ''

  // 1. UTF-8 BOM
  if (buf.length >= 3 && buf[0] === 0xef && buf[1] === 0xbb && buf[2] === 0xbf) {
    return new TextDecoder('utf-8').decode(buf.subarray(3))
  }
  // 2. UTF-16 BOM
  if (buf.length >= 2 && buf[0] === 0xff && buf[1] === 0xfe) {
    return new TextDecoder('utf-16le').decode(buf.subarray(2))
  }
  if (buf.length >= 2 && buf[0] === 0xfe && buf[1] === 0xff) {
    return decodeUtf16Be(buf.subarray(2))
  }
  // 3. 无 BOM UTF-16 启发式：ASCII 字符在 UTF-16 中每隔一字节为 0x00
  const sample = Math.min(buf.length, 200)
  const pairs = Math.floor(sample / 2)
  if (pairs >= 2) {
    let evenZero = 0
    let oddZero = 0
    for (let i = 0; i < sample; i++) {
      if (buf[i] === 0) {
        if (i % 2 === 0) evenZero++
        else oddZero++
      }
    }
    if (oddZero > pairs * 0.4 && evenZero < pairs * 0.1) {
      return stripBomChar(new TextDecoder('utf-16le').decode(buf))
    }
    if (evenZero > pairs * 0.4 && oddZero < pairs * 0.1) {
      return stripBomChar(decodeUtf16Be(buf))
    }
  }
  // 4. 严格 UTF-8
  try {
    return stripBomChar(new TextDecoder('utf-8', { fatal: true }).decode(buf))
  } catch {
    // 非合法 UTF-8：进入单字节/双字节中文编码嗅探
  }
  // 5. GBK
  try {
    return stripBomChar(new TextDecoder('gbk').decode(buf))
  } catch {
    // 运行环境缺 GBK 解码表时兜底非严格 UTF-8
  }
  return stripBomChar(new TextDecoder('utf-8').decode(buf))
}
