/**
 * version.cjs - 版本纯函数工具（无副作用，可被单测直接引用）
 *
 * 设计：所有「解析 / bump / 校验 / 格式化」逻辑集中在此，且**不读取文件系统**，
 * 因此可脱离真实 package.json 单测。磁盘读写（读 package.json、写 tag、改 CHANGELOG）
 * 一律由 scripts/release.cjs 与 CI 承担，本模块只产出「给定输入应得到什么版本字符串」。
 *
 * 版本语义约定（宽松，不强制 semver 规范，见用户范围选择）：
 * - 版本形态：X.Y.Z（可选带 `-prerelease` 后缀，如 2.0.0-alpha / 2.0.0-alpha.1）。
 * - major/minor/patch bump：对数值核心做进位，并**丢弃 prerelease 后缀**（即视为一次干净发布）：
 *   2.0.0-alpha + patch -> 2.0.1；2.0.0 + minor -> 2.1.0。
 * - prerelease bump：保留数值核心，递增 prerelease 计数：
 *   2.0.0 -> 2.0.0-alpha.0；2.0.0-alpha -> 2.0.0-alpha.1；2.0.0-alpha.1 -> 2.0.0-alpha.2。
 */

/** 宽松版本正则：X.Y.Z + 可选 -a.b.c（prerelease 段仅允许 [0-9A-Za-z.-]） */
const VERSION_RE = /^(\d+)\.(\d+)\.(\d+)(?:-([0-9A-Za-z.-]+))?$/

/**
 * 解析版本字符串。
 * @returns {{major:number, minor:number, patch:number, prerelease:string|null}}
 * @throws 当输入非字符串或无法解析时抛 RangeError（调用方据此给出友好错误）
 */
function parseVersion(version) {
  if (typeof version !== 'string') throw new RangeError(`版本须为字符串，收到：${typeof version}`)
  const m = VERSION_RE.exec(version.trim())
  if (!m) throw new RangeError(`无法解析版本号：${version}（期望 X.Y.Z[-prerelease]）`)
  return {
    major: Number(m[1]),
    minor: Number(m[2]),
    patch: Number(m[3]),
    prerelease: m[4] ?? null,
  }
}

/** 将解析结果格式化为版本字符串 */
function formatVersion(v) {
  const core = `${v.major}.${v.minor}.${v.patch}`
  return v.prerelease ? `${core}-${v.prerelease}` : core
}

/**
 * 按 part 做核心进位（major/minor/patch），并丢弃 prerelease 后缀（干净发布语义）。
 * @param {string} version 当前版本
 * @param {'major'|'minor'|'patch'} part
 */
function bumpVersion(version, part) {
  if (part !== 'major' && part !== 'minor' && part !== 'patch') {
    throw new RangeError(`bumpVersion part 须为 major/minor/patch，收到：${part}`)
  }
  const v = parseVersion(version)
  if (part === 'major') return formatVersion({ major: v.major + 1, minor: 0, patch: 0, prerelease: null })
  if (part === 'minor') return formatVersion({ major: v.major, minor: v.minor + 1, patch: 0, prerelease: null })
  return formatVersion({ major: v.major, minor: v.minor, patch: v.patch + 1, prerelease: null })
}

/**
 * 递增 prerelease 计数（保留数值核心）。
 * - 无后缀：X.Y.Z -> X.Y.Z-{tag}.0
 * - 有后缀：末段为纯数字则 +1，否则整体追加 .1（等价于 2.0.0-alpha -> 2.0.0-alpha.1）
 * @param {string} version
 * @param {string} [tag='alpha']
 */
function nextPrerelease(version, tag = 'alpha') {
  const v = parseVersion(version)
  if (!v.prerelease) return formatVersion({ ...v, prerelease: `${tag}.0` })
  const segs = v.prerelease.split('.')
  const last = segs[segs.length - 1]
  if (Number.isFinite(Number(last)) && last !== '') {
    segs[segs.length - 1] = String(Number(last) + 1)
    return formatVersion({ ...v, prerelease: segs.join('.') })
  }
  return formatVersion({ ...v, prerelease: `${v.prerelease}.1` })
}

/**
 * 宽松校验：是否为「可解析的版本」形态（不强制 semver 严格规范，如允许 2.0.0-alpha.1）。
 * @returns {boolean}
 */
function isVersionString(version) {
  return typeof version === 'string' && VERSION_RE.test(version.trim())
}

/** 比较两个核心版本（忽略 prerelease）的大小：-1 / 0 / 1 */
function compareVersion(a, b) {
  const pa = parseVersion(a)
  const pb = parseVersion(b)
  if (pa.major !== pb.major) return pa.major < pb.major ? -1 : 1
  if (pa.minor !== pb.minor) return pa.minor < pb.minor ? -1 : 1
  if (pa.patch !== pb.patch) return pa.patch < pb.patch ? -1 : 1
  // 核心相同：有 prerelease 的排在稳定版之前（semver 惯例：1.0.0-alpha < 1.0.0）
  if (pa.prerelease && !pb.prerelease) return -1
  if (!pa.prerelease && pb.prerelease) return 1
  return 0
}

module.exports = {
  parseVersion,
  formatVersion,
  bumpVersion,
  nextPrerelease,
  isVersionString,
  compareVersion,
}
