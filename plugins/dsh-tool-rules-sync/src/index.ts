/**
 * @file index.ts
 * @description dsh-tool-rules-sync 插件入口：采用零运行时外部依赖的标准 JSON Schema 工具定义，
 * 向 `ctx.tools` 注册 rules_scan、rules_collect、rules_save_master、rules_diff、rules_sync 五个工具，
 * 用于打通 Codex、Antigravity (Gemini) 与 DSH 的全局规则文件。
 * 主要对外导出：name、inject、apply。
 * 所属层级：dsh 插件接入层。
 */

import fs from 'node:fs'
import {
  expandUserPath,
  resolveAllTargets,
  resolveDefaultMasterPath,
} from './resolver.ts'
import {
  collectTargetContents,
  computeDiffs,
  saveMasterRule,
  syncTargets,
} from './sync-core.ts'
import type { PluginConfig, TargetPathOverrides } from './types.ts'

/** 插件注册名称。 */
export const name = 'tool-rules-sync'

/** 声明依赖的 Cordis 服务：只需工具注册表 ctx.tools。 */
export const inject = ['tools']

/**
 * 归一化运行时配置，允许 cordis.patch.yml 中只传空对象 `{}` 或部分字段。
 * @param rawConfig - 外部传入的原始配置。
 * @returns 补齐默认值后的完整配置。
 */
function normalizeConfig(rawConfig?: Partial<PluginConfig>): PluginConfig {
  const maxDepth = typeof rawConfig?.maxScanDepth === 'number'
    ? Math.max(1, Math.min(Math.floor(rawConfig.maxScanDepth), 4))
    : 2

  return {
    masterPath: typeof rawConfig?.masterPath === 'string' && rawConfig.masterPath.trim().length > 0
      ? rawConfig.masterPath
      : resolveDefaultMasterPath(),
    targets: {
      codex: typeof rawConfig?.targets?.codex === 'string' ? rawConfig.targets.codex : undefined,
      antigravity: typeof rawConfig?.targets?.antigravity === 'string' ? rawConfig.targets.antigravity : undefined,
      dsh: typeof rawConfig?.targets?.dsh === 'string' ? rawConfig.targets.dsh : undefined,
    },
    backup: typeof rawConfig?.backup === 'boolean' ? rawConfig.backup : true,
    enableFallbackScan: typeof rawConfig?.enableFallbackScan === 'boolean' ? rawConfig.enableFallbackScan : true,
    maxScanDepth: maxDepth,
  }
}

/**
 * 读取唯一真源主规则文件；不存在时抛出清晰的错误提示用户。
 * @param masterPath - 主规则文件路径（支持 ~ 展开）。
 * @returns 绝对路径与文件内容。
 */
function readMasterRule(masterPath: string): { path: string; content: string } {
  const resolved = expandUserPath(masterPath)
  if (!fs.existsSync(resolved)) {
    throw new Error(`主规则文件不存在: ${resolved}，请先创建或先调用 rules_save_master`)
  }
  return {
    path: resolved,
    content: fs.readFileSync(resolved, 'utf8'),
  }
}

/**
 * 合并配置层与单次工具调用层的目标路径覆盖参数。
 * @param base - 插件默认配置中的覆盖项。
 * @param callOverrides - 模型在工具调用时传入的临时覆盖项。
 * @returns 合并后的覆盖映射。
 */
function mergeOverrides(
  base: TargetPathOverrides,
  callOverrides?: TargetPathOverrides,
): TargetPathOverrides {
  return {
    codex: callOverrides?.codex ?? base.codex,
    antigravity: callOverrides?.antigravity ?? base.antigravity,
    dsh: callOverrides?.dsh ?? base.dsh,
  }
}

/** 三个目标工具路径覆写参数的公共 JSON Schema 定义。 */
const TARGET_OVERRIDE_PROPERTIES = {
  codexPath: {
    type: 'string',
    description: 'Optional explicit path override for Codex AGENTS.md.',
  },
  antigravityPath: {
    type: 'string',
    description: 'Optional explicit path override for Antigravity (Gemini) GEMINI.md.',
  },
  dshPath: {
    type: 'string',
    description: 'Optional explicit path override for DSH AGENTS.md.',
  },
}

/**
 * 插件运行时最小 Context 约束（避免强制依赖仓库未构建的 dsh TS 声明包）。
 */
interface MinimalContext {
  tools: {
    register(tool: Record<string, unknown>): unknown
  }
}

/**
 * 插件激活函数：向 `ctx.tools` 注册 5 个规则同步工具。
 * @param ctx - 持有 `tools` 服务的 Cordis 上下文。
 * @param rawConfig - 可选的插件配置。
 */
export function apply(ctx: MinimalContext, rawConfig?: Partial<PluginConfig>): void {
  const config = normalizeConfig(rawConfig)
  const scanOptions = {
    enableFallbackScan: config.enableFallbackScan,
    maxScanDepth: config.maxScanDepth,
  }

  // 1. rules_scan：扫描本机或指定目录中的 Codex / Antigravity / DSH 全局规则文件
  ctx.tools.register({
    name: 'rules_scan',
    description:
      'Scan local global rule files for Codex, Antigravity (Gemini), and DSH using '
      + 'explicit override -> env var -> default path -> bounded fallback scan.',
    parameters: {
      type: 'object',
      additionalProperties: false,
      properties: { ...TARGET_OVERRIDE_PROPERTIES },
    },
    output: {
      schema: { type: 'object', additionalProperties: true },
      render: (_args: unknown, value: { masterPath: string; masterExists: boolean; targets: Array<{ label: string; source: string; path: string | null }> }) => {
        const lines = [
          `主规则文件: ${value.masterPath} (${value.masterExists ? '已存在' : '不存在'})`,
          ...value.targets.map(t => `- ${t.label}: [${t.source}] ${t.path ?? '未检测到'}`),
        ]
        return [{ type: 'text', text: lines.join('\n') }]
      },
    },
    async execute(args: Record<string, unknown> = {}) {
      const overrides = mergeOverrides(config.targets, {
        codex: typeof args.codexPath === 'string' ? args.codexPath : undefined,
        antigravity: typeof args.antigravityPath === 'string' ? args.antigravityPath : undefined,
        dsh: typeof args.dshPath === 'string' ? args.dshPath : undefined,
      })
      const masterPath = expandUserPath(config.masterPath)
      const targets = resolveAllTargets(overrides, scanOptions)
      return {
        masterPath,
        masterExists: fs.existsSync(masterPath),
        targets,
      }
    },
  })

  // 2. rules_collect：只读收集三份规则全文及区块拆解结果，供当前对话中的 AI 做语义去重、冲突检测与合并
  ctx.tools.register({
    name: 'rules_collect',
    description:
      'Read-only: collect full contents (plus managedBlock/unmanagedContent splits) of Codex, '
      + 'Antigravity (Gemini), and DSH global rule files so the AI can semantically merge shared rules.',
    parameters: {
      type: 'object',
      additionalProperties: false,
      properties: { ...TARGET_OVERRIDE_PROPERTIES },
    },
    output: {
      schema: { type: 'object', additionalProperties: true },
      render: (_args: unknown, value: { masterPath: string; collected: Array<{ label: string; exists: boolean; sizeBytes?: number }> }) => {
        const lines = [
          `已收集 ${value.collected.filter(c => c.exists).length}/${value.collected.length} 份规则文件（目标主规则: ${value.masterPath}）：`,
          ...value.collected.map(c => `- ${c.label}: ${c.exists ? `${c.sizeBytes ?? 0} B` : '未检测到'}`),
        ]
        return [{ type: 'text', text: lines.join('\n') }]
      },
    },
    async execute(args: Record<string, unknown> = {}) {
      const overrides = mergeOverrides(config.targets, {
        codex: typeof args.codexPath === 'string' ? args.codexPath : undefined,
        antigravity: typeof args.antigravityPath === 'string' ? args.antigravityPath : undefined,
        dsh: typeof args.dshPath === 'string' ? args.dshPath : undefined,
      })
      const targets = resolveAllTargets(overrides, scanOptions)
      const collected = collectTargetContents(targets)
      return {
        masterPath: expandUserPath(config.masterPath),
        collected,
      }
    },
  })

  // 3. rules_save_master：将 AI 合并并经用户确认的公共规则写入唯一真源 rules-master.md（默认 dryRun=true）
  ctx.tools.register({
    name: 'rules_save_master',
    description:
      'Save the user-confirmed merged shared rules into the master rules markdown file. '
      + 'Defaults to dryRun=true for preview; creates a timestamped .bak backup before overwriting.',
    parameters: {
      type: 'object',
      additionalProperties: false,
      required: ['content'],
      properties: {
        content: {
          type: 'string',
          description: 'The final merged shared rules markdown content.',
        },
        masterPath: {
          type: 'string',
          description: 'Optional override for the master rules markdown file path.',
        },
        dryRun: {
          type: 'boolean',
          description: 'Preview changes without writing. Defaults to true.',
        },
      },
    },
    output: {
      schema: { type: 'object', additionalProperties: true },
      render: (_args: unknown, value: { action: string; message: string }) => [
        { type: 'text', text: `[${value.action}] ${value.message}` },
      ],
    },
    async execute(args: Record<string, unknown> = {}) {
      if (typeof args.content !== 'string' || args.content.trim().length === 0) {
        throw new Error('rules_save_master requires a non-empty string "content" argument')
      }
      const targetMasterPath = expandUserPath(
        typeof args.masterPath === 'string' ? args.masterPath : config.masterPath,
      )
      return saveMasterRule(targetMasterPath, args.content, {
        dryRun: typeof args.dryRun === 'boolean' ? args.dryRun : true,
        backup: config.backup,
      })
    },
  })

  // 4. rules_diff：以唯一真源主规则为准，对比各目标的同步状态
  ctx.tools.register({
    name: 'rules_diff',
    description:
      'Compare the master rules file against Codex, Antigravity (Gemini), and DSH global rule files '
      + 'and report which targets are in sync, outdated, missing block markers, or not detected.',
    parameters: {
      type: 'object',
      additionalProperties: false,
      properties: {
        masterPath: {
          type: 'string',
          description: 'Optional override for the master rules markdown file.',
        },
        ...TARGET_OVERRIDE_PROPERTIES,
      },
    },
    output: {
      schema: { type: 'object', additionalProperties: true },
      render: (_args: unknown, value: { masterPath: string; diffs: Array<{ label: string; status: string; summary: string }> }) => {
        const lines = [
          `主规则: ${value.masterPath}`,
          ...value.diffs.map(d => `- ${d.label} [${d.status}]: ${d.summary}`),
        ]
        return [{ type: 'text', text: lines.join('\n') }]
      },
    },
    async execute(args: Record<string, unknown> = {}) {
      const master = readMasterRule(
        typeof args.masterPath === 'string' ? args.masterPath : config.masterPath,
      )
      const overrides = mergeOverrides(config.targets, {
        codex: typeof args.codexPath === 'string' ? args.codexPath : undefined,
        antigravity: typeof args.antigravityPath === 'string' ? args.antigravityPath : undefined,
        dsh: typeof args.dshPath === 'string' ? args.dshPath : undefined,
      })
      const targets = resolveAllTargets(overrides, scanOptions)
      const diffs = computeDiffs(master.content, targets)
      return {
        masterPath: master.path,
        diffs,
      }
    },
  })

  // 5. rules_sync：将主规则同步进各目标的受管区块（默认 dryRun=true 预览，写入前自动备份）
  ctx.tools.register({
    name: 'rules_sync',
    description:
      'Sync the master rules file into the managed block of Codex, Antigravity (Gemini), and DSH '
      + 'global rule files. Defaults to dryRun=true for preview; preserves tool-specific content outside markers.',
    parameters: {
      type: 'object',
      additionalProperties: false,
      properties: {
        masterPath: {
          type: 'string',
          description: 'Optional override for the master rules markdown file.',
        },
        ...TARGET_OVERRIDE_PROPERTIES,
        dryRun: {
          type: 'boolean',
          description: 'Preview changes without writing files. Defaults to true.',
        },
        createMissing: {
          type: 'boolean',
          description: 'Create missing target files when explicit paths are given. Defaults to false.',
        },
      },
    },
    output: {
      schema: { type: 'object', additionalProperties: true },
      render: (_args: unknown, value: { dryRun: boolean; results: Array<{ id: string; action: string; message: string }> }) => {
        const lines = [
          `同步模式: ${value.dryRun ? '预览 (dryRun=true)' : '正式写入'}`,
          ...value.results.map(r => `- ${r.id} [${r.action}]: ${r.message}`),
        ]
        return [{ type: 'text', text: lines.join('\n') }]
      },
    },
    async execute(args: Record<string, unknown> = {}) {
      const master = readMasterRule(
        typeof args.masterPath === 'string' ? args.masterPath : config.masterPath,
      )
      const overrides = mergeOverrides(config.targets, {
        codex: typeof args.codexPath === 'string' ? args.codexPath : undefined,
        antigravity: typeof args.antigravityPath === 'string' ? args.antigravityPath : undefined,
        dsh: typeof args.dshPath === 'string' ? args.dshPath : undefined,
      })
      const targets = resolveAllTargets(overrides, scanOptions)
      const dryRun = typeof args.dryRun === 'boolean' ? args.dryRun : true
      const createMissing = typeof args.createMissing === 'boolean' ? args.createMissing : false
      const results = syncTargets(master.content, targets, {
        dryRun,
        backup: config.backup,
        createMissing,
      })
      return {
        masterPath: master.path,
        dryRun,
        results,
      }
    },
  })
}
