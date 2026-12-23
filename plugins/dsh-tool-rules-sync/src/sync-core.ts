/**
 * @file sync-core.ts
 * @description 实现公共规则区块标记、差异对比（diff）、安全同步（dryRun + 自动备份）的核心纯逻辑。
 * 主要对外接口：BLOCK_START、BLOCK_END、wrapManagedBlock、extractManagedBlock、applyManagedBlock、computeDiffs、syncTargets。
 * 所属层级：核心业务逻辑层（与 dsh / Cordis 解耦，便于单元测试）。
 */

import fs from 'node:fs'
import path from 'node:path'
import type {
  CollectedTargetRule,
  ResolvedTarget,
  SaveMasterResult,
  SyncItemResult,
  TargetDiff,
} from './types.ts'

/** 受管同步区块的起始标记。 */
export const BLOCK_START = '<!-- dsh-rules-sync:start -->'
/** 受管同步区块的结束标记。 */
export const BLOCK_END = '<!-- dsh-rules-sync:end -->'

/**
 * 统一换行符并去除首尾多余空行，避免 CRLF/LF 差异导致误判为“未同步”。
 * @param text - 原始文本。
 * @returns 归一化后的文本。
 */
export function normalizeText(text: string): string {
  return text.replace(/\r\n/g, '\n').trim()
}

/**
 * 将主规则正文包装为带起止标记的受管区块。
 * @param masterContent - 主规则全文。
 * @returns 带区块标记的 Markdown 文本。
 */
export function wrapManagedBlock(masterContent: string): string {
  const body = normalizeText(masterContent)
  return `${BLOCK_START}\n${body}\n${BLOCK_END}`
}

/**
 * 从目标文件内容中提取受管区块正文。
 * @param content - 目标文件全文。
 * @returns 找到起止标记时返回区块内部正文，否则返回 null。
 */
export function extractManagedBlock(content: string): string | null {
  const normalized = content.replace(/\r\n/g, '\n')
  const startIdx = normalized.indexOf(BLOCK_START)
  if (startIdx === -1) return null
  const endIdx = normalized.indexOf(BLOCK_END, startIdx + BLOCK_START.length)
  if (endIdx === -1) return null
  return normalized.slice(startIdx + BLOCK_START.length, endIdx).trim()
}

/**
 * 去除受管同步区块后返回剩余文本，用于分离“公共规则”与“工具专属规则”。
 * @param content - 目标文件全文。
 * @returns 去掉受管区块后的归一化文本。
 */
export function stripManagedBlock(content: string): string {
  const normalized = content.replace(/\r\n/g, '\n')
  const startIdx = normalized.indexOf(BLOCK_START)
  const endIdx = startIdx === -1 ? -1 : normalized.indexOf(BLOCK_END, startIdx + BLOCK_START.length)
  if (startIdx === -1 || endIdx === -1) {
    return normalized.trim()
  }
  const before = normalized.slice(0, startIdx).trimEnd()
  const after = normalized.slice(endIdx + BLOCK_END.length).trimStart()
  return [before, after].filter(Boolean).join('\n\n').trim()
}

/**
 * 收集所有已检测到目标的规则原文及区块拆解结果，供 dsh 中的 AI 进行语义去重、冲突检测与合并。
 * @param targets - 已解析的目标列表。
 * @returns 收集结果数组。
 */
export function collectTargetContents(targets: ResolvedTarget[]): CollectedTargetRule[] {
  return targets.map((target): CollectedTargetRule => {
    if (!target.path || !target.exists) {
      return {
        id: target.id,
        label: target.label,
        path: target.path,
        source: target.source,
        exists: target.exists,
      }
    }

    const raw = fs.readFileSync(target.path, 'utf8')
    const fullContent = raw.replace(/\r\n/g, '\n')
    return {
      id: target.id,
      label: target.label,
      path: target.path,
      source: target.source,
      exists: true,
      sizeBytes: target.sizeBytes,
      mtimeIso: target.mtimeIso,
      fullContent,
      managedBlock: extractManagedBlock(fullContent),
      unmanagedContent: stripManagedBlock(fullContent),
    }
  })
}

/**
 * 将 AI 语义合并并经用户确认后的公共规则写入唯一真源 `rules-master.md`。
 * 默认 `dryRun=true` 仅预览；更新已有文件前自动创建带时间戳的 `.bak` 备份。
 * @param masterPath - 主规则文件绝对路径。
 * @param content - 待写入的公共规则正文。
 * @param options - 写入选项。
 * @returns 写入结果。
 */
export function saveMasterRule(
  masterPath: string,
  content: string,
  options: { dryRun?: boolean; backup?: boolean } = {},
): SaveMasterResult {
  const dryRun = options.dryRun ?? true
  const backup = options.backup ?? true
  const nextText = `${normalizeText(content)}\n`
  const exists = fs.existsSync(masterPath)

  if (!exists) {
    if (dryRun) {
      return {
        path: masterPath,
        action: 'dry_run_create',
        message: `[预览] 将创建唯一真源主规则文件：${masterPath}`,
      }
    }
    fs.mkdirSync(path.dirname(masterPath), { recursive: true })
    fs.writeFileSync(masterPath, nextText, 'utf8')
    return {
      path: masterPath,
      action: 'created',
      message: `已创建唯一真源主规则文件：${masterPath}`,
    }
  }

  const currentText = `${normalizeText(fs.readFileSync(masterPath, 'utf8'))}\n`
  if (currentText === nextText) {
    return {
      path: masterPath,
      action: 'skipped',
      message: '主规则内容未发生变化，无需写入',
    }
  }

  if (dryRun) {
    return {
      path: masterPath,
      action: 'dry_run_update',
      message: `[预览] 将更新唯一真源主规则文件（更新前将备份）：${masterPath}`,
    }
  }

  let backupPath: string | undefined
  if (backup) {
    backupPath = buildBackupPath(masterPath)
    fs.copyFileSync(masterPath, backupPath)
  }

  fs.writeFileSync(masterPath, nextText, 'utf8')
  return {
    path: masterPath,
    action: 'updated',
    backupPath,
    message: backupPath ? `已更新主规则并备份至 ${backupPath}` : '已更新主规则（未开启备份）',
  }
}

/**
 * 将主规则合并到目标文件内容中：
 * - 若已有受管区块，仅替换区块内部内容，保留区块外的工具专属规则；
 * - 若尚无受管区块，则在文件末尾追加区块，避免覆盖用户原有内容。
 * @param existingContent - 目标文件原有内容。
 * @param masterContent - 主规则内容。
 * @returns 合并后的新文件内容。
 */
export function applyManagedBlock(existingContent: string, masterContent: string): string {
  const block = wrapManagedBlock(masterContent)
  const normalized = existingContent.replace(/\r\n/g, '\n')
  const startIdx = normalized.indexOf(BLOCK_START)
  const endIdx = startIdx === -1 ? -1 : normalized.indexOf(BLOCK_END, startIdx + BLOCK_START.length)

  if (startIdx !== -1 && endIdx !== -1) {
    const before = normalized.slice(0, startIdx)
    const after = normalized.slice(endIdx + BLOCK_END.length)
    return `${before}${block}${after}`
  }

  const trimmed = normalized.trimEnd()
  return trimmed.length === 0 ? `${block}\n` : `${trimmed}\n\n${block}\n`
}

/**
 * 生成带时间戳的备份文件名，避免覆盖历史备份。
 * @param targetPath - 目标文件路径。
 * @returns 同目录下的 `.bak` 备份路径。
 */
function buildBackupPath(targetPath: string): string {
  const stamp = new Date().toISOString().replace(/[:.]/g, '-')
  return `${targetPath}.${stamp}.bak`
}

/**
 * 对比主规则与各目标文件的同步状态。
 * @param masterContent - 主规则全文。
 * @param targets - 已解析的目标列表。
 * @returns 各目标的差异摘要列表。
 */
export function computeDiffs(masterContent: string, targets: ResolvedTarget[]): TargetDiff[] {
  const expectedBody = normalizeText(masterContent)

  return targets.map((target): TargetDiff => {
    if (!target.path) {
      return {
        id: target.id,
        label: target.label,
        path: null,
        source: target.source,
        status: 'not_detected',
        summary: `未检测到 ${target.label} 的全局规则文件，可通过配置显式指定路径`,
      }
    }

    if (!target.exists) {
      return {
        id: target.id,
        label: target.label,
        path: target.path,
        source: target.source,
        status: 'missing_file',
        summary: `目标文件尚不存在（${target.path}）`,
      }
    }

    const content = fs.readFileSync(target.path, 'utf8')
    const currentBody = extractManagedBlock(content)
    if (currentBody === null) {
      return {
        id: target.id,
        label: target.label,
        path: target.path,
        source: target.source,
        status: 'missing_block',
        summary: '文件存在，但尚未包含受管同步区块标记（sync 时将追加，不覆盖原有内容）',
      }
    }

    if (currentBody !== expectedBody) {
      return {
        id: target.id,
        label: target.label,
        path: target.path,
        source: target.source,
        status: 'outdated',
        summary: '受管同步区块与主规则不一致，需要更新',
      }
    }

    return {
      id: target.id,
      label: target.label,
      path: target.path,
      source: target.source,
      status: 'in_sync',
      summary: '已与主规则保持一致',
    }
  })
}

/**
 * 执行目标同步操作（默认 dryRun=true 仅预览；写入前自动创建 .bak 备份）。
 * @param masterContent - 主规则全文。
 * @param targets - 已解析的目标列表。
 * @param options - 同步选项。
 * @returns 每个目标的处理结果列表。
 */
export function syncTargets(
  masterContent: string,
  targets: ResolvedTarget[],
  options: { dryRun?: boolean; backup?: boolean; createMissing?: boolean } = {},
): SyncItemResult[] {
  const dryRun = options.dryRun ?? true
  const backup = options.backup ?? true
  const createMissing = options.createMissing ?? false
  const expectedBody = normalizeText(masterContent)

  return targets.map((target): SyncItemResult => {
    if (!target.path) {
      return {
        id: target.id,
        path: null,
        action: 'skipped',
        message: '未检测到目标文件，已跳过（请显式指定路径）',
      }
    }

    // 文件不存在：仅在 createMissing=true 时创建
    if (!target.exists) {
      if (!createMissing) {
        return {
          id: target.id,
          path: target.path,
          action: 'skipped',
          message: '目标文件不存在且 createMissing=false，已跳过',
        }
      }
      if (dryRun) {
        return {
          id: target.id,
          path: target.path,
          action: 'dry_run_create',
          message: `[预览] 将创建文件并写入受管规则区块：${target.path}`,
        }
      }
      fs.mkdirSync(path.dirname(target.path), { recursive: true })
      fs.writeFileSync(target.path, `${wrapManagedBlock(masterContent)}\n`, 'utf8')
      return {
        id: target.id,
        path: target.path,
        action: 'created',
        message: `已创建目标文件并写入受管规则区块`,
      }
    }

    const existing = fs.readFileSync(target.path, 'utf8')
    const currentBody = extractManagedBlock(existing)
    if (currentBody === expectedBody) {
      return {
        id: target.id,
        path: target.path,
        action: 'skipped',
        message: '已是最新状态，无需写入',
      }
    }

    const nextContent = applyManagedBlock(existing, masterContent)
    if (dryRun) {
      return {
        id: target.id,
        path: target.path,
        action: 'dry_run_update',
        message: currentBody === null
          ? `[预览] 将在文件末尾追加受管规则区块（保留原有内容）`
          : `[预览] 将更新受管规则区块（保留区块外专属内容）`,
      }
    }

    // 写入前创建备份文件，确保可回滚
    let backupPath: string | undefined
    if (backup) {
      backupPath = buildBackupPath(target.path)
      fs.copyFileSync(target.path, backupPath)
    }

    fs.writeFileSync(target.path, nextContent, 'utf8')
    return {
      id: target.id,
      path: target.path,
      action: 'updated',
      backupPath,
      message: backupPath ? `已更新并备份至 ${backupPath}` : '已更新（未开启备份）',
    }
  })
}
