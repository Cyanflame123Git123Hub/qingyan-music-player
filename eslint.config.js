/**
 * ESLint 扁平配置（ESLint 10）
 *
 * 替代原 .eslintrc.cjs（legacy 格式，ESLint 9+ 已不再支持）。
 * 规则强度与旧配置保持一致：
 * - eslint:recommended + typescript-eslint recommended
 * - react-hooks recommended
 * - 额外约定见下方 rules 覆盖
 */

import js from '@eslint/js'
import tseslint from 'typescript-eslint'
import reactHooks from 'eslint-plugin-react-hooks'
import globals from 'globals'

/**
 * 自定义规则：渲染 React 组件的测试禁止裸 vi.useFakeTimers()。
 *
 * 背景（lyricsLibraryHighlight flaky 根因）：React 18 异步 act() 的并发调度宏任务
 * 经 happy-dom 任务通道投递，内部依赖 setTimeout。裸 fake timers 劫持 setTimeout
 * 后投递永不触发，await act(render) 永久挂起（测试体 5s 超时 + unmount 10s 超时），
 * 是否复现取决于 React 是否走该调度路径（负载相关），表现为偶发 flaky。
 * 修复：必须 vi.useFakeTimers({ shouldAdvanceTime: true })，让假时钟随真实时间自动推进。
 *
 * 判定：文件 import 了 act / createRoot（react / react-dom / react-dom/client /
 * @testing-library/react）即视为 React 渲染测试；useFakeTimers 调用未携带
 * shouldAdvanceTime: true 即报错。纯逻辑测试不渲染组件，不受影响。
 */
const noBareFakeTimersInReactTests = {
  meta: {
    type: 'problem',
    docs: { description: 'React act/createRoot 测试必须 vi.useFakeTimers({ shouldAdvanceTime: true })' },
    schema: [],
    messages: {
      bareFakeTimers:
        '此文件渲染 React 组件（import 了 act/createRoot）：裸 vi.useFakeTimers() 会劫持 setTimeout，'
        + '卡死 React 异步 act() 的调度导致 await act(...) 永久挂起（偶发 flaky）；'
        + '请改为 vi.useFakeTimers({ shouldAdvanceTime: true })',
    },
  },
  create(context) {
    let rendersReact = false
    return {
      ImportDeclaration(node) {
        const source = String(node.source.value ?? '')
        if (!/^(react|react-dom|react-dom\/client|@testing-library\/react)$/.test(source)) return
        for (const spec of node.specifiers) {
          const imported = spec.imported
            ? (spec.imported.type === 'Identifier' ? spec.imported.name : String(spec.imported.value))
            : spec.local.name
          if (imported === 'act' || imported === 'createRoot') {
            rendersReact = true
            return
          }
        }
      },
      CallExpression(node) {
        if (!rendersReact) return
        const callee = node.callee
        if (
          callee.type !== 'MemberExpression' || callee.computed
          || callee.object.type !== 'Identifier' || callee.object.name !== 'vi'
          || callee.property.type !== 'Identifier' || callee.property.name !== 'useFakeTimers'
        ) return
        const arg = node.arguments[0]
        const hasShouldAdvanceTime = arg?.type === 'ObjectExpression' && arg.properties.some(
          (p) => p.type === 'Property'
            && (
              (p.key.type === 'Identifier' && p.key.name === 'shouldAdvanceTime')
              || (p.key.type === 'Literal' && p.key.value === 'shouldAdvanceTime')
            )
            && p.value.type === 'Literal'
            && p.value.value === true,
        )
        if (!hasShouldAdvanceTime) {
          context.report({ node, messageId: 'bareFakeTimers' })
        }
      },
    }
  },
}

export default tseslint.config(
  // 构建产物与缓存目录不参与检查
  {
    ignores: [
      'dist/**',
      'release/**',
      'build/**',
      'build-*/**',
      'node_modules/**',
      'coverage/**',
      '.electron-cache/**',
    ],
  },

  // 基础 JS 推荐规则
  js.configs.recommended,

  // TypeScript 推荐规则（含 parser 与 TS 专用规则）
  ...tseslint.configs.recommended,

  // React Hooks 推荐规则（扁平版，等价于旧配置的 plugin:react-hooks/recommended）
  reactHooks.configs.flat.recommended,

  // 项目自定义约定
  {
    files: ['**/*.{ts,tsx}'],
    languageOptions: {
      ecmaVersion: 'latest',
      sourceType: 'module',
      globals: {
        ...globals.browser,
        ...globals.node,
      },
    },
    rules: {
      // 未使用变量报错，允许以 _ 开头的占位参数/变量
      '@typescript-eslint/no-unused-vars': [
        'error',
        { argsIgnorePattern: '^_', varsIgnorePattern: '^_' },
      ],
      // 禁止显式 any，强制使用真实类型
      '@typescript-eslint/no-explicit-any': 'error',
      // 允许 warn/error，禁止散落的 console.log
      'no-console': ['warn', { allow: ['warn', 'error'] }],
      // 本项目未启用 React Compiler，该规则只会要求删除手工 useCallback/useMemo，
      // 在无 Compiler 的情况下属于反向优化，故关闭。
      'react-hooks/preserve-manual-memoization': 'off',
    },
  },

  // 测试专项约定
  {
    files: ['tests/**/*.test.{ts,tsx}'],
    plugins: {
      project: { rules: { 'no-bare-fake-timers-in-react-tests': noBareFakeTimersInReactTests } },
    },
    rules: {
      // React act/createRoot 测试禁止裸 fake timers（见规则注释的 flaky 根因）
      'project/no-bare-fake-timers-in-react-tests': 'error',
    },
  },

  // 配置文件本身运行在 Node 环境
  {
    files: ['**/*.cjs', '*.config.{js,ts}', 'scripts/**/*.cjs'],
    languageOptions: {
      globals: { ...globals.node },
      sourceType: 'commonjs',
    },
  }
)
