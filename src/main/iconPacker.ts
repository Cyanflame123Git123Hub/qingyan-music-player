/**
 * iconPacker - PNG → 多尺寸 ICO 转码（Electron 主进程薄封装）
 *
 * 背景：Windows 桌面/开始菜单快捷方式（.lnk）的图标字段仅支持 .ico，
 * 用户上传 PNG 自定义图标时快捷方式永远回退默认图标。本模块用
 * nativeImage 读取 PNG 并缩放出多档尺寸，经 icoFormat 打包为经典
 * BMP DIB 条目的 ICO 容器——Windows 托盘 / 任务栏 / 快捷方式均可直接消费。
 * 容器打包纯函数见 icoFormat.ts（不依赖 electron，便于测试）。
 */

import { nativeImage } from 'electron'
import { promises as fsPromises } from 'fs'
import { buildDibEntry, packIco } from './icoFormat'

/** ICO 内嵌的尺寸档位：桌面快捷方式按 DPI 取用，256 为 Win10/11 大图标档 */
const ICO_SIZES = [16, 24, 32, 48, 64, 128, 256] as const

/**
 * 将 PNG 源文件缩放为多尺寸并写出 ICO 文件。
 * 非正方形源图按等比缩放（ICO 条目各自记录实际宽高）。
 * 图像无法解析（损坏 / 非 PNG 内容）时抛错，由调用方转为用户可读提示。
 */
export async function buildIcoFromPng(sourcePngPath: string, destIcoPath: string): Promise<void> {
  const img = nativeImage.createFromPath(sourcePngPath)
  if (img.isEmpty()) {
    throw new Error('图像无法解析（可能已损坏或不是有效图片）')
  }
  const entries = []
  for (const size of ICO_SIZES) {
    // 仅按宽度缩放：nativeImage 保持宽高比，条目记录缩放后的实际宽高
    const resized = img.resize({ width: size })
    const { width, height } = resized.getSize()
    // 经典 BMP DIB 条目：全 Windows 版本兼容，解码尺寸无 PNG-in-ICO 的歧义
    entries.push({ width, height, data: buildDibEntry(width, height, resized.toBitmap()) })
  }
  await fsPromises.writeFile(destIcoPath, packIco(entries))
}

/**
 * 生成托盘专用小尺寸 PNG 副本（24×24）。
 * Chromium 对 ICO 文件统一按 256px 期望尺寸解码（小条目会被放大），
 * 托盘直接消费 ICO 会得到模糊图标；explorer/快捷方式原生按 DPI 选档不受影响，
 * 故托盘链路单独使用这张精确尺寸的 PNG。
 */
export async function buildTrayPngFromImage(sourcePath: string, destPngPath: string): Promise<void> {
  const img = nativeImage.createFromPath(sourcePath)
  if (img.isEmpty()) {
    throw new Error('图像无法解析（可能已损坏或不是有效图片）')
  }
  await fsPromises.writeFile(destPngPath, img.resize({ width: 24 }).toPNG())
}
