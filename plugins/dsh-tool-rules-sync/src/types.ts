/**
 * @file types.ts
 * @description 定义多 AI 全局规则同步插件（dsh-tool-rules-sync）的数据结构与契约类型。
 * 主要对外导出：TargetId、DiscoverySource、ResolvedTarget、TargetDiff、SyncItemResult、SyncConfig。
 * 所属层级：插件核心类型层。
 */

/** 支持同步的目标 AI 工具标识。 */
export type TargetId = 'codex' | 'antigravity' | 'dsh'

/** 规则文件路径的发现来源（按优先级从高到低）。 */
export type DiscoverySource = 'explicit' | 'env' | 'default' | 'scan' | 'missing'

/** 插件配置中每个目标工具的显式路径覆盖映射。 */
export interface TargetPathOverrides {
  /** Codex 全局规则文件路径覆盖（例如自定义 AGENTS.md）。 */
  codex?: string
  /** Antigravity / Gemini 全局规则文件路径覆盖（例如自定义 GEMINI.md）。 */
  antigravity?: string
  /** DSH 全局规则文件路径覆盖（例如自定义 AGENTS.md）。 */
  dsh?: string
}

/** 路径解析后的单个目标状态。 */
export interface ResolvedTarget {
  /** 目标工具标识。 */
  id: TargetId
  /** 目标工具的展示名称。 */
  label: string
  /** 期望的默认文件名（用于兜底扫描匹配）。 */
  fileName: string
  /** 解析得到的绝对路径；未找到时为 null。 */
  path: string | null
  /** 该文件当前是否存在于磁盘上。 */
  exists: boolean
  /** 命中来源（explicit / env / default / scan / missing）。 */
  source: DiscoverySource
  /** 若文件存在，记录字节数。 */
  sizeBytes?: number
  /** 若文件存在，记录最后修改时间的 ISO 字符串。 */
  mtimeIso?: string
}

/** 单个目标与唯一真源主规则对比后的差异状态。 */
export type DiffStatus =
  | 'in_sync'
  | 'missing_file'
  | 'missing_block'
  | 'outdated'
  | 'not_detected'

/** 单个目标的差异对比结果。 */
export interface TargetDiff {
  /** 目标工具标识。 */
  id: TargetId
  /** 目标展示名称。 */
  label: string
  /** 解析到的路径；未检测到时为 null。 */
  path: string | null
  /** 发现来源。 */
  source: DiscoverySource
  /** 差异状态。 */
  status: DiffStatus
  /** 人类可读的简要说明。 */
  summary: string
}

/** 单个目标执行同步后的结果。 */
export interface SyncItemResult {
  /** 目标工具标识。 */
  id: TargetId
  /** 解析到的路径；未检测到时为 null。 */
  path: string | null
  /** 实际执行的动作。 */
  action: 'updated' | 'created' | 'skipped' | 'dry_run_update' | 'dry_run_create'
  /** 若创建了备份文件，记录备份绝对路径。 */
  backupPath?: string
  /** 结果说明。 */
  message: string
}

/** rules_collect 收集到的单个目标规则原文与结构拆解，供 AI 进行语义合并。 */
export interface CollectedTargetRule {
  /** 目标工具标识。 */
  id: TargetId
  /** 目标展示名称。 */
  label: string
  /** 解析到的路径；未检测到时为 null。 */
  path: string | null
  /** 发现来源。 */
  source: DiscoverySource
  /** 文件是否存在。 */
  exists: boolean
  /** 文件字节数（存在时提供）。 */
  sizeBytes?: number
  /** 文件最后修改时间 ISO 字符串（存在时提供）。 */
  mtimeIso?: string
  /** 文件全文（归一化为 LF）。 */
  fullContent?: string
  /** 若已有受管同步区块，单独提取其正文。 */
  managedBlock?: string | null
  /** 去除受管区块后剩余的工具专属内容（供 AI 区分“公共规则”与“专属规则”）。 */
  unmanagedContent?: string
}

/** rules_save_master 写入唯一真源主规则的结果。 */
export interface SaveMasterResult {
  /** 唯一真源主规则绝对路径。 */
  path: string
  /** 执行动作。 */
  action: 'created' | 'updated' | 'skipped' | 'dry_run_create' | 'dry_run_update'
  /** 若更新前创建了备份，记录备份绝对路径。 */
  backupPath?: string
  /** 结果说明。 */
  message: string
}

/** 插件运行时配置（对应 schemastery Config schema）。 */
export interface PluginConfig {
  /** 唯一真源主规则文件路径（默认 ~/.dsh/rules-master.md）。 */
  masterPath: string
  /** 可选：各目标工具的显式路径覆盖。 */
  targets: TargetPathOverrides
  /** 写入目标文件前是否自动创建 .bak 备份（默认 true）。 */
  backup: boolean
  /** 缺省目录未命中时，是否启用有限范围兜底扫描（默认 true）。 */
  enableFallbackScan: boolean
  /** 兜底扫描最大目录深度（默认 2，禁止全盘扫描）。 */
  maxScanDepth: number
}
