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

  // 配置文件本身运行在 Node 环境
  {
    files: ['**/*.cjs', '*.config.{js,ts}', 'scripts/**/*.cjs'],
    languageOptions: {
      globals: { ...globals.node },
      sourceType: 'commonjs',
    },
  }
)
