/**
 * @file resolver.ts
 * @description 实现“显式指定 → 环境变量 + 缺省目录 → 有界兜底扫描 → 未检测到”的 4 级路径发现逻辑。
 * 主要对外接口：TARGET_SPECS、resolveDefaultMasterPath、resolveTarget、resolveAllTargets。
 * 所属层级：路径发现与环境适配层。
 */

import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import type { ResolvedTarget, TargetId, TargetPathOverrides } from './types.ts'

/** 单个目标工具的静态查找规格。 */
export interface TargetSpec {
  /** 工具标识。 */
  id: TargetId
  /** 展示名称。 */
  label: string
  /** 全局规则文件名。 */
  fileName: string
  /** 对应的自定义根目录环境变量名（若存在则优先读取）。 */
  envVar?: string
  /** 相对于用户主目录（os.homedir()）的默认子目录。 */
  defaultDirParts: string[]
  /** 兜底扫描时用于识别该工具目录的关键词（小写）。 */
  dirKeywords: string[]
}

/** 三大同步目标的跨平台查找规格。 */
export const TARGET_SPECS: readonly TargetSpec[] = [
  {
    id: 'codex',
    label: 'Codex',
    fileName: 'AGENTS.md',
    envVar: 'CODEX_HOME',
    defaultDirParts: ['.codex'],
    dirKeywords: ['codex'],
  },
  {
    id: 'antigravity',
    label: 'Antigravity (Gemini)',
    fileName: 'GEMINI.md',
    envVar: 'GEMINI_HOME',
    defaultDirParts: ['.gemini'],
    dirKeywords: ['gemini', 'antigravity'],
  },
  {
    id: 'dsh',
    label: 'DSH',
    fileName: 'AGENTS.md',
    envVar: 'DSH_HOME',
    defaultDirParts: ['.dsh'],
    dirKeywords: ['dsh', 'deepseek-harness'],
  },
] as const

/** 跳过兜底扫描的高噪声/无关目录名集合。 */
const SKIP_SCAN_DIRS = new Set([
  'node_modules',
  '.git',
  'cache',
  'caches',
  'temp',
  'tmp',
  'downloads',
  'desktop',
  'documents',
  'pictures',
  'videos',
  'music',
])

/**
 * 计算唯一真源主规则文件的默认路径（跨平台）。
 * @returns `~/.dsh/rules-master.md` 的绝对路径。
 */
export function resolveDefaultMasterPath(): string {
  return path.join(os.homedir(), '.dsh', 'rules-master.md')
}

/**
 * 将包含 `~` 的路径展开为绝对路径。
 * @param inputPath - 原始输入路径。
 * @returns 规范化后的绝对路径。
 */
export function expandUserPath(inputPath: string): string {
  const trimmed = inputPath.trim()
  if (trimmed === '~') return os.homedir()
  if (trimmed.startsWith('~/') || trimmed.startsWith('~\\')) {
    return path.join(os.homedir(), trimmed.slice(2))
  }
  return path.resolve(trimmed)
}

/**
 * 安全读取文件元信息，避免权限错误中断整个扫描流程。
 * @param filePath - 目标文件路径。
 * @returns 存在时返回大小与修改时间，否则返回 null。
 */
function safeStatFile(filePath: string): { sizeBytes: number; mtimeIso: string } | null {
  try {
    const stat = fs.statSync(filePath)
    if (!stat.isFile()) return null
    return {
      sizeBytes: stat.size,
      mtimeIso: stat.mtime.toISOString(),
    }
  } catch {
    return null
  }
}

/**
 * 获取有限范围兜底扫描的候选根目录列表（只包含常见配置根目录）。
 * @returns 去重且存在的根目录列表。
 */
function getScanRoots(): string[] {
  const home = os.homedir()
  const rawRoots = [
    home,
    path.join(home, '.config'),
    process.env.APPDATA ?? '',
    process.env.LOCALAPPDATA ?? '',
  ]
  const unique = new Set<string>()
  for (const root of rawRoots) {
    if (!root) continue
    try {
      if (fs.existsSync(root) && fs.statSync(root).isDirectory()) {
        unique.add(path.resolve(root))
      }
    } catch {
      // 忽略无权访问或失效的环境变量目录
    }
  }
  return [...unique]
}

/**
 * 在指定根目录内按最大深度做浅层查找，匹配“目录名含工具关键词 + 目标文件名”。
 * @param root - 起始根目录。
 * @param spec - 工具查找规格。
 * @param maxDepth - 最大递归深度（>= 1）。
 * @returns 命中的第一个绝对路径，未找到返回 null。
 */
function shallowFindRuleFile(root: string, spec: TargetSpec, maxDepth: number): string | null {
  const targetFileLower = spec.fileName.toLowerCase()
  const queue: Array<{ dir: string; depth: number }> = [{ dir: root, depth: 0 }]

  while (queue.length > 0) {
    const current = queue.shift()!
    let entries: fs.Dirent[]
    try {
      entries = fs.readdirSync(current.dir, { withFileTypes: true })
    } catch {
      continue
    }

    const dirNameLower = path.basename(current.dir).toLowerCase()
    const isToolDir = spec.dirKeywords.some(keyword => dirNameLower.includes(keyword))

    for (const entry of entries) {
      if (entry.isFile() && isToolDir && entry.name.toLowerCase() === targetFileLower) {
        return path.join(current.dir, entry.name)
      }
      if (
        entry.isDirectory()
        && current.depth < maxDepth
        && !SKIP_SCAN_DIRS.has(entry.name.toLowerCase())
      ) {
        queue.push({ dir: path.join(current.dir, entry.name), depth: current.depth + 1 })
      }
    }
  }
  return null
}

/**
 * 解析单个 AI 工具的全局规则文件路径（4 级优先级：显式 → 环境变量 → 缺省目录 → 有界兜底扫描）。
 * @param spec - 目标工具规格。
 * @param overridePath - 可选的显式覆盖路径。
 * @param options - 扫描选项（是否开启兜底扫描、最大深度）。
 * @returns 解析后的目标状态对象。
 */
export function resolveTarget(
  spec: TargetSpec,
  overridePath?: string,
  options: { enableFallbackScan?: boolean; maxScanDepth?: number } = {},
): ResolvedTarget {
  // 1. 显式指定（最高优先级）：无论文件是否已存在，均尊重用户指定路径
  if (overridePath && overridePath.trim().length > 0) {
    const resolved = expandUserPath(overridePath)
    const meta = safeStatFile(resolved)
    return {
      id: spec.id,
      label: spec.label,
      fileName: spec.fileName,
      path: resolved,
      exists: meta !== null,
      source: 'explicit',
      ...(meta ?? {}),
    }
  }

  // 2. 环境变量指定的自定义根目录
  if (spec.envVar) {
    const envDir = process.env[spec.envVar]
    if (envDir && envDir.trim().length > 0) {
      const envCandidate = path.join(expandUserPath(envDir), spec.fileName)
      const meta = safeStatFile(envCandidate)
      if (meta) {
        return {
          id: spec.id,
          label: spec.label,
          fileName: spec.fileName,
          path: envCandidate,
          exists: true,
          source: 'env',
          ...meta,
        }
      }
    }
  }

  // 3. 跨平台缺省目录（~/.codex/AGENTS.md 等）
  const defaultCandidate = path.join(os.homedir(), ...spec.defaultDirParts, spec.fileName)
  const defaultMeta = safeStatFile(defaultCandidate)
  if (defaultMeta) {
    return {
      id: spec.id,
      label: spec.label,
      fileName: spec.fileName,
      path: defaultCandidate,
      exists: true,
      source: 'default',
      ...defaultMeta,
    }
  }

  // 4. 缺省未命中时，按需执行有限范围兜底扫描（不扫全盘，避免误命中项目级文件）
  const enableScan = options.enableFallbackScan ?? true
  const maxDepth = Math.max(1, Math.min(options.maxScanDepth ?? 2, 4))
  if (enableScan) {
    for (const root of getScanRoots()) {
      const found = shallowFindRuleFile(root, spec, maxDepth)
      if (found) {
        const meta = safeStatFile(found)
        if (meta) {
          return {
            id: spec.id,
            label: spec.label,
            fileName: spec.fileName,
            path: found,
            exists: true,
            source: 'scan',
            ...meta,
          }
        }
      }
    }
  }

  // 仍未命中：返回 missing，路径置空以便调用方提示用户手动指定或在缺省位置新建
  return {
    id: spec.id,
    label: spec.label,
    fileName: spec.fileName,
    path: null,
    exists: false,
    source: 'missing',
  }
}

/**
 * 解析全部目标 AI 工具的全局规则文件路径。
 * @param overrides - 可选的显式路径覆盖映射。
 * @param options - 扫描选项。
 * @returns 所有目标的解析状态数组。
 */
export function resolveAllTargets(
  overrides: TargetPathOverrides = {},
  options: { enableFallbackScan?: boolean; maxScanDepth?: number } = {},
): ResolvedTarget[] {
  return TARGET_SPECS.map(spec => resolveTarget(spec, overrides[spec.id], options))
}
