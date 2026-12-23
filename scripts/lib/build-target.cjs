/**
 * 构建目标解析（A3 / AUD-018）纯函数
 *
 * 规则：
 * - --platform=win|mac|linux 显式优先；
 * - 否则 --target=win|mac|linux 充当平台选择器（package.json build:mac/build:linux 即此用法）；
 * - 两者都未指定平台时缺省 win；缺省 --target=nsis；
 * - --arch=x64|arm64 可选，透传 electron-builder 架构旗标；
 * - 非法/空 --platform 或 --arch 立即失败（返回 ok:false + error）；
 * - portable / dir 是 Windows 专属输出形态，非 win 平台立即失败。
 */
const PLATFORMS = ['win', 'mac', 'linux']
const ARCHES = ['x64', 'arm64']
const OUTPUT_FORMS = ['nsis', 'portable', 'dir']
const PLATFORM_DEFAULT_TARGET = { win: 'nsis', mac: 'dmg', linux: 'AppImage' }
const PLATFORM_FLAG = { win: '--win', mac: '--mac', linux: '--linux' }
const ARCH_FLAG = { x64: '--x64', arm64: '--arm64' }
const ELECTRON_ZIP_ARCH = {
  win: { x64: 'win32-x64', arm64: 'win32-arm64' },
  mac: { x64: 'darwin-x64', arm64: 'darwin-arm64' },
  linux: { x64: 'linux-x64', arm64: 'linux-arm64' },
}

/** 取 `--name=value` 的值；未出现该参数返回 undefined（`--name=` 视为空串） */
function argValue(argv, name) {
  const prefix = `--${name}=`
  const hit = argv.find((a) => a.startsWith(prefix))
  return hit === undefined ? undefined : hit.slice(prefix.length)
}

/**
 * @param {string[]} argv 命令行参数（不含 node 与脚本路径）
 * @returns {{ok:true, buildPlatform:'win'|'mac'|'linux', arch:string|undefined, rawTarget:string, buildTarget:string, outputForm:string, builderArgs:string} | {ok:false, error:string}}
 */
function resolveBuildTarget(argv = []) {
  const platformValue = argValue(argv, 'platform')
  if (platformValue !== undefined && !PLATFORMS.includes(platformValue)) {
    return { ok: false, error: `非法构建平台：${platformValue || '(空)'}（期望 win|mac|linux）` }
  }
  const archValue = argValue(argv, 'arch')
  if (archValue !== undefined && !ARCHES.includes(archValue)) {
    return { ok: false, error: `非法构建架构：${archValue || '(空)'}（期望 x64|arm64）` }
  }
  const rawTarget = argValue(argv, 'target') || 'nsis'
  const buildPlatform = platformValue ?? (PLATFORMS.includes(rawTarget) ? rawTarget : 'win')
  const buildTarget = PLATFORMS.includes(rawTarget) ? 'nsis' : rawTarget
  const outputForm = OUTPUT_FORMS.includes(buildTarget) ? buildTarget : PLATFORM_DEFAULT_TARGET[buildPlatform]
  if (['portable', 'dir'].includes(outputForm) && buildPlatform !== 'win') {
    return { ok: false, error: `输出形态 ${outputForm} 仅支持 Windows，与平台 ${buildPlatform} 不匹配` }
  }
  let builderArgs = PLATFORM_FLAG[buildPlatform]
  if (archValue) builderArgs += ` ${ARCH_FLAG[archValue]}`
  if (buildPlatform === 'win' && outputForm === 'portable') {
    builderArgs += ' --config.win.target=portable'
  } else if (buildPlatform === 'win' && outputForm === 'dir') {
    builderArgs += ' --dir'
  } else if (buildPlatform === 'mac') {
    builderArgs += ' --config.mac.target=dmg'
  } else if (buildPlatform === 'linux') {
    builderArgs += ' --config.linux.target=AppImage'
  }
  return { ok: true, buildPlatform, arch: archValue, rawTarget, buildTarget, outputForm, builderArgs }
}

/** 离线 electronDist 缓存 zip 名（与 builder 平台/架构旗标同源口径） */
function electronDistZipName(electronVersion, platform, arch = 'x64') {
  const members = ELECTRON_ZIP_ARCH[platform]
  if (!members) throw new Error(`未知构建平台：${platform}`)
  const targetArch = members[arch]
  if (!targetArch) throw new Error(`未知构建架构：${arch}`)
  return `electron-v${electronVersion}-${targetArch}.zip`
}

module.exports = { resolveBuildTarget, electronDistZipName }
