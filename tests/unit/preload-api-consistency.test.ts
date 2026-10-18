/**
 * preload ↔ ElectronAPI 一致性测试
 *
 * 采用静态解析（不导入 preload，避免测试环境依赖 electron 运行时）：
 * - src/preload/index.ts 中 contextBridge.exposeInMainWorld 第二个实参的键集合
 * - src/renderer/types/api.ts 中 interface ElectronAPI 的成员集合
 *
 * 两者必须完全一致：
 * - 声明了却未暴露 → 渲染进程调用时抛 TypeError
 * - 暴露了却未声明 → 类型缺失，且通常意味着死代码
 */

import { describe, it, expect } from 'vitest'
import { readFileSync } from 'fs'
import { resolve } from 'path'
import * as ts from 'typescript'

function loadSource(relPath: string): ts.SourceFile {
  const file = resolve(process.cwd(), relPath)
  return ts.createSourceFile(file, readFileSync(file, 'utf-8'), ts.ScriptTarget.Latest, true)
}

/** 解析 preload 实际暴露给 window.electronAPI 的方法名 */
function getExposedKeys(): string[] {
  const source = loadSource('src/preload/index.ts')
  const keys: string[] = []
  const visit = (node: ts.Node): void => {
    if (
      ts.isCallExpression(node) &&
      ts.isPropertyAccessExpression(node.expression) &&
      node.expression.name.text === 'exposeInMainWorld'
    ) {
      const api = node.arguments[1]
      if (api && ts.isObjectLiteralExpression(api)) {
        for (const prop of api.properties) {
          if (!prop.name || !ts.isIdentifier(prop.name)) {
            throw new Error('preload 暴露的 API 键名必须为标识符')
          }
          keys.push(prop.name.text)
        }
      }
    }
    ts.forEachChild(node, visit)
  }
  visit(source)
  if (keys.length === 0) throw new Error('未在 preload 中找到 exposeInMainWorld 调用')
  return keys.sort()
}

/** 解析 ElectronAPI 接口声明的成员名 */
function getDeclaredKeys(): string[] {
  const source = loadSource('src/renderer/types/api.ts')
  const iface = source.statements.find(
    (node): node is ts.InterfaceDeclaration =>
      ts.isInterfaceDeclaration(node) && node.name.text === 'ElectronAPI'
  )
  if (!iface) throw new Error('未在 api.ts 中找到 ElectronAPI 接口')
  const keys = iface.members.map((member) => {
    if (!member.name || !ts.isIdentifier(member.name)) {
      throw new Error('ElectronAPI 成员名必须为标识符')
    }
    return member.name.text
  })
  return keys.sort()
}

describe('preload ↔ ElectronAPI 一致性', () => {
  it('preload 暴露的方法集合应与 ElectronAPI 声明完全一致', () => {
    const exposed = getExposedKeys()
    const declared = getDeclaredKeys()

    // 暴露但未声明
    expect(exposed.filter((key) => !declared.includes(key))).toEqual([])
    // 声明但未暴露
    expect(declared.filter((key) => !exposed.includes(key))).toEqual([])
    expect(exposed).toEqual(declared)
  })
})