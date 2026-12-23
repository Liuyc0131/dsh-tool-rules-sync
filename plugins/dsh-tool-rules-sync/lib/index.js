import fs from 'node:fs';
import { expandUserPath, resolveAllTargets, resolveDefaultMasterPath } from './resolver.js';
import { collectTargetContents, computeDiffs, saveMasterRule, syncTargets } from './sync-core.js';
export const name = 'tool-rules-sync';
export const inject = [
    'tools'
];
function normalizeConfig(rawConfig) {
    const maxDepth = typeof rawConfig?.maxScanDepth === 'number' ? Math.max(1, Math.min(Math.floor(rawConfig.maxScanDepth), 4)) : 2;
    return {
        masterPath: typeof rawConfig?.masterPath === 'string' && rawConfig.masterPath.trim().length > 0 ? rawConfig.masterPath : resolveDefaultMasterPath(),
        targets: {
            codex: typeof rawConfig?.targets?.codex === 'string' ? rawConfig.targets.codex : undefined,
            antigravity: typeof rawConfig?.targets?.antigravity === 'string' ? rawConfig.targets.antigravity : undefined,
            dsh: typeof rawConfig?.targets?.dsh === 'string' ? rawConfig.targets.dsh : undefined
        },
        backup: typeof rawConfig?.backup === 'boolean' ? rawConfig.backup : true,
        enableFallbackScan: typeof rawConfig?.enableFallbackScan === 'boolean' ? rawConfig.enableFallbackScan : true,
        maxScanDepth: maxDepth
    };
}
function readMasterRule(masterPath) {
    const resolved = expandUserPath(masterPath);
    if (!fs.existsSync(resolved)) {
        throw new Error(`主规则文件不存在: ${resolved}，请先创建或先调用 rules_save_master`);
    }
    return {
        path: resolved,
        content: fs.readFileSync(resolved, 'utf8')
    };
}
function mergeOverrides(base, callOverrides) {
    return {
        codex: callOverrides?.codex ?? base.codex,
        antigravity: callOverrides?.antigravity ?? base.antigravity,
        dsh: callOverrides?.dsh ?? base.dsh
    };
}
const TARGET_OVERRIDE_PROPERTIES = {
    codexPath: {
        type: 'string',
        description: 'Optional explicit path override for Codex AGENTS.md.'
    },
    antigravityPath: {
        type: 'string',
        description: 'Optional explicit path override for Antigravity (Gemini) GEMINI.md.'
    },
    dshPath: {
        type: 'string',
        description: 'Optional explicit path override for DSH AGENTS.md.'
    }
};
export function apply(ctx, rawConfig) {
    const config = normalizeConfig(rawConfig);
    const scanOptions = {
        enableFallbackScan: config.enableFallbackScan,
        maxScanDepth: config.maxScanDepth
    };
    ctx.tools.register({
        name: 'rules_scan',
        description: 'Scan local global rule files for Codex, Antigravity (Gemini), and DSH using ' + 'explicit override -> env var -> default path -> bounded fallback scan.',
        parameters: {
            type: 'object',
            additionalProperties: false,
            properties: {
                ...TARGET_OVERRIDE_PROPERTIES
            }
        },
        output: {
            schema: {
                type: 'object',
                additionalProperties: true
            },
            render: (_args, value)=>{
                const lines = [
                    `主规则文件: ${value.masterPath} (${value.masterExists ? '已存在' : '不存在'})`,
                    ...value.targets.map((t)=>`- ${t.label}: [${t.source}] ${t.path ?? '未检测到'}`)
                ];
                return [
                    {
                        type: 'text',
                        text: lines.join('\n')
                    }
                ];
            }
        },
        async execute (args = {}) {
            const overrides = mergeOverrides(config.targets, {
                codex: typeof args.codexPath === 'string' ? args.codexPath : undefined,
                antigravity: typeof args.antigravityPath === 'string' ? args.antigravityPath : undefined,
                dsh: typeof args.dshPath === 'string' ? args.dshPath : undefined
            });
            const masterPath = expandUserPath(config.masterPath);
            const targets = resolveAllTargets(overrides, scanOptions);
            return {
                masterPath,
                masterExists: fs.existsSync(masterPath),
                targets
            };
        }
    });
    ctx.tools.register({
        name: 'rules_collect',
        description: 'Read-only: collect full contents (plus managedBlock/unmanagedContent splits) of Codex, ' + 'Antigravity (Gemini), and DSH global rule files so the AI can semantically merge shared rules.',
        parameters: {
            type: 'object',
            additionalProperties: false,
            properties: {
                ...TARGET_OVERRIDE_PROPERTIES
            }
        },
        output: {
            schema: {
                type: 'object',
                additionalProperties: true
            },
            render: (_args, value)=>{
                const lines = [
                    `已收集 ${value.collected.filter((c)=>c.exists).length}/${value.collected.length} 份规则文件（目标主规则: ${value.masterPath}）：`,
                    ...value.collected.map((c)=>`- ${c.label}: ${c.exists ? `${c.sizeBytes ?? 0} B` : '未检测到'}`)
                ];
                return [
                    {
                        type: 'text',
                        text: lines.join('\n')
                    }
                ];
            }
        },
        async execute (args = {}) {
            const overrides = mergeOverrides(config.targets, {
                codex: typeof args.codexPath === 'string' ? args.codexPath : undefined,
                antigravity: typeof args.antigravityPath === 'string' ? args.antigravityPath : undefined,
                dsh: typeof args.dshPath === 'string' ? args.dshPath : undefined
            });
            const targets = resolveAllTargets(overrides, scanOptions);
            const collected = collectTargetContents(targets);
            return {
                masterPath: expandUserPath(config.masterPath),
                collected
            };
        }
    });
    ctx.tools.register({
        name: 'rules_save_master',
        description: 'Save the user-confirmed merged shared rules into the master rules markdown file. ' + 'Defaults to dryRun=true for preview; creates a timestamped .bak backup before overwriting.',
        parameters: {
            type: 'object',
            additionalProperties: false,
            required: [
                'content'
            ],
            properties: {
                content: {
                    type: 'string',
                    description: 'The final merged shared rules markdown content.'
                },
                masterPath: {
                    type: 'string',
                    description: 'Optional override for the master rules markdown file path.'
                },
                dryRun: {
                    type: 'boolean',
                    description: 'Preview changes without writing. Defaults to true.'
                }
            }
        },
        output: {
            schema: {
                type: 'object',
                additionalProperties: true
            },
            render: (_args, value)=>[
                    {
                        type: 'text',
                        text: `[${value.action}] ${value.message}`
                    }
                ]
        },
        async execute (args = {}) {
            if (typeof args.content !== 'string' || args.content.trim().length === 0) {
                throw new Error('rules_save_master requires a non-empty string "content" argument');
            }
            const targetMasterPath = expandUserPath(typeof args.masterPath === 'string' ? args.masterPath : config.masterPath);
            return saveMasterRule(targetMasterPath, args.content, {
                dryRun: typeof args.dryRun === 'boolean' ? args.dryRun : true,
                backup: config.backup
            });
        }
    });
    ctx.tools.register({
        name: 'rules_diff',
        description: 'Compare the master rules file against Codex, Antigravity (Gemini), and DSH global rule files ' + 'and report which targets are in sync, outdated, missing block markers, or not detected.',
        parameters: {
            type: 'object',
            additionalProperties: false,
            properties: {
                masterPath: {
                    type: 'string',
                    description: 'Optional override for the master rules markdown file.'
                },
                ...TARGET_OVERRIDE_PROPERTIES
            }
        },
        output: {
            schema: {
                type: 'object',
                additionalProperties: true
            },
            render: (_args, value)=>{
                const lines = [
                    `主规则: ${value.masterPath}`,
                    ...value.diffs.map((d)=>`- ${d.label} [${d.status}]: ${d.summary}`)
                ];
                return [
                    {
                        type: 'text',
                        text: lines.join('\n')
                    }
                ];
            }
        },
        async execute (args = {}) {
            const master = readMasterRule(typeof args.masterPath === 'string' ? args.masterPath : config.masterPath);
            const overrides = mergeOverrides(config.targets, {
                codex: typeof args.codexPath === 'string' ? args.codexPath : undefined,
                antigravity: typeof args.antigravityPath === 'string' ? args.antigravityPath : undefined,
                dsh: typeof args.dshPath === 'string' ? args.dshPath : undefined
            });
            const targets = resolveAllTargets(overrides, scanOptions);
            const diffs = computeDiffs(master.content, targets);
            return {
                masterPath: master.path,
                diffs
            };
        }
    });
    ctx.tools.register({
        name: 'rules_sync',
        description: 'Sync the master rules file into the managed block of Codex, Antigravity (Gemini), and DSH ' + 'global rule files. Defaults to dryRun=true for preview; preserves tool-specific content outside markers.',
        parameters: {
            type: 'object',
            additionalProperties: false,
            properties: {
                masterPath: {
                    type: 'string',
                    description: 'Optional override for the master rules markdown file.'
                },
                ...TARGET_OVERRIDE_PROPERTIES,
                dryRun: {
                    type: 'boolean',
                    description: 'Preview changes without writing files. Defaults to true.'
                },
                createMissing: {
                    type: 'boolean',
                    description: 'Create missing target files when explicit paths are given. Defaults to false.'
                }
            }
        },
        output: {
            schema: {
                type: 'object',
                additionalProperties: true
            },
            render: (_args, value)=>{
                const lines = [
                    `同步模式: ${value.dryRun ? '预览 (dryRun=true)' : '正式写入'}`,
                    ...value.results.map((r)=>`- ${r.id} [${r.action}]: ${r.message}`)
                ];
                return [
                    {
                        type: 'text',
                        text: lines.join('\n')
                    }
                ];
            }
        },
        async execute (args = {}) {
            const master = readMasterRule(typeof args.masterPath === 'string' ? args.masterPath : config.masterPath);
            const overrides = mergeOverrides(config.targets, {
                codex: typeof args.codexPath === 'string' ? args.codexPath : undefined,
                antigravity: typeof args.antigravityPath === 'string' ? args.antigravityPath : undefined,
                dsh: typeof args.dshPath === 'string' ? args.dshPath : undefined
            });
            const targets = resolveAllTargets(overrides, scanOptions);
            const dryRun = typeof args.dryRun === 'boolean' ? args.dryRun : true;
            const createMissing = typeof args.createMissing === 'boolean' ? args.createMissing : false;
            const results = syncTargets(master.content, targets, {
                dryRun,
                backup: config.backup,
                createMissing
            });
            return {
                masterPath: master.path,
                dryRun,
                results
            };
        }
    });
}
