/**
 * @file rules-sync.mjs
 * @description 零依赖自测脚本：验证路径发现、差异对比、dryRun 预览、区块替换（保留专属内容）与备份功能。
 * 运行方式：node --test tests/rules-sync.mjs
 */

import assert from 'node:assert/strict'
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import test from 'node:test'
import { resolveTarget, TARGET_SPECS } from '../src/resolver.ts'
import {
  applyManagedBlock,
  BLOCK_END,
  BLOCK_START,
  collectTargetContents,
  computeDiffs,
  extractManagedBlock,
  saveMasterRule,
  syncTargets,
} from '../src/sync-core.ts'

test('applyManagedBlock 仅替换受管区块并保留区块外专属规则', () => {
  const original = [
    '# Codex',
    BLOCK_START,
    '- 旧规则',
    BLOCK_END,
    '',
    '## 专属规则',
    '- 保留我',
  ].join('\n')

  const updated = applyManagedBlock(original, '- 新规则A\n- 新规则B')
  assert.equal(extractManagedBlock(updated), '- 新规则A\n- 新规则B')
  assert.match(updated, /## 专属规则\n- 保留我/)
})

test('applyManagedBlock 在无标记文件末尾追加且不覆盖原有内容', () => {
  const original = '# Gemini 原有内容\n- 别覆盖我\n'
  const updated = applyManagedBlock(original, '- 公共规则')
  assert.match(updated, /^# Gemini 原有内容\n- 别覆盖我/)
  assert.equal(extractManagedBlock(updated), '- 公共规则')
})

test('完整闭环：scan -> diff -> dryRun -> sync(含备份) -> 再次 diff 全部 in_sync', () => {
  const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'dsh-rules-sync-test-'))
  try {
    const masterPath = path.join(tmpDir, 'rules-master.md')
    const codexPath = path.join(tmpDir, 'codex', 'AGENTS.md')
    const geminiPath = path.join(tmpDir, 'gemini', 'GEMINI.md')
    const dshPath = path.join(tmpDir, 'dsh', 'AGENTS.md')

    fs.mkdirSync(path.dirname(codexPath), { recursive: true })
    fs.mkdirSync(path.dirname(geminiPath), { recursive: true })
    fs.mkdirSync(path.dirname(dshPath), { recursive: true })

    const masterContent = '- 规则 1\n- 规则 2\n'
    fs.writeFileSync(masterPath, masterContent, 'utf8')
    fs.writeFileSync(codexPath, `${BLOCK_START}\n- 旧规则\n${BLOCK_END}\n\n## Codex 专属\n- 保留\n`, 'utf8')
    fs.writeFileSync(geminiPath, '# Gemini 原本内容\n', 'utf8')
    fs.writeFileSync(dshPath, `${BLOCK_START}\n- 规则 1\n- 规则 2\n${BLOCK_END}\n`, 'utf8')

    const overrides = { codex: codexPath, antigravity: geminiPath, dsh: dshPath }
    const targets = TARGET_SPECS.map(spec => resolveTarget(spec, overrides[spec.id], { enableFallbackScan: false }))

    // 1. 初始 diff 应准确识别 outdated / missing_block / in_sync
    const beforeDiffs = computeDiffs(masterContent, targets)
    assert.equal(beforeDiffs.find(d => d.id === 'codex')?.status, 'outdated')
    assert.equal(beforeDiffs.find(d => d.id === 'antigravity')?.status, 'missing_block')
    assert.equal(beforeDiffs.find(d => d.id === 'dsh')?.status, 'in_sync')

    // 2. dryRun 默认不改写磁盘文件
    const dryResults = syncTargets(masterContent, targets, { dryRun: true, backup: true })
    assert.equal(dryResults.find(r => r.id === 'codex')?.action, 'dry_run_update')
    assert.equal(extractManagedBlock(fs.readFileSync(codexPath, 'utf8')), '- 旧规则')

    // 3. 正式同步：更新两个文件、跳过已同步文件，并生成 .bak 备份
    const realResults = syncTargets(masterContent, targets, { dryRun: false, backup: true })
    assert.equal(realResults.find(r => r.id === 'codex')?.action, 'updated')
    assert.equal(realResults.find(r => r.id === 'antigravity')?.action, 'updated')
    assert.equal(realResults.find(r => r.id === 'dsh')?.action, 'skipped')
    assert.ok(realResults.find(r => r.id === 'codex')?.backupPath)
    assert.ok(fs.existsSync(realResults.find(r => r.id === 'codex').backupPath))

    // 4. 专属内容保留校验
    assert.match(fs.readFileSync(codexPath, 'utf8'), /## Codex 专属\n- 保留/)
    assert.match(fs.readFileSync(geminiPath, 'utf8'), /^# Gemini 原本内容/)

    // 5. 再次 diff 全部应为 in_sync
    const afterDiffs = computeDiffs(masterContent, targets)
    assert.ok(afterDiffs.every(d => d.status === 'in_sync'))
  } finally {
    // 测试脚本清理：本测试只验证逻辑，不调用 rm/rmdir；若需清理临时目录请通过回收站手动处理
  }
})

test('语义合并辅助链路：collectTargetContents 拆解区块 + saveMasterRule 支持预览与备份', () => {
  const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'dsh-rules-sync-collect-'))
  try {
    const masterPath = path.join(tmpDir, 'rules-master.md')
    const codexPath = path.join(tmpDir, 'codex', 'AGENTS.md')
    fs.mkdirSync(path.dirname(codexPath), { recursive: true })
    fs.writeFileSync(
      codexPath,
      `# Codex\n\n${BLOCK_START}\n- 公共规则旧\n${BLOCK_END}\n\n## Codex 专属\n- 仅限 Codex\n`,
      'utf8',
    )

    const target = resolveTarget(TARGET_SPECS[0], codexPath, { enableFallbackScan: false })
    const collected = collectTargetContents([target])
    assert.equal(collected.length, 1)
    assert.equal(collected[0].managedBlock, '- 公共规则旧')
    assert.match(collected[0].unmanagedContent, /## Codex 专属\n- 仅限 Codex/)
    assert.doesNotMatch(collected[0].unmanagedContent, /公共规则旧/)

    // 首次预览创建，不实际落盘
    const dryCreate = saveMasterRule(masterPath, '- 合并规则 A\n', { dryRun: true, backup: true })
    assert.equal(dryCreate.action, 'dry_run_create')
    assert.equal(fs.existsSync(masterPath), false)

    // 正式创建
    const created = saveMasterRule(masterPath, '- 合并规则 A\n', { dryRun: false, backup: true })
    assert.equal(created.action, 'created')
    assert.equal(fs.existsSync(masterPath), true)

    // 内容相同应 skipped
    const skipped = saveMasterRule(masterPath, '- 合并规则 A\n', { dryRun: false, backup: true })
    assert.equal(skipped.action, 'skipped')

    // 正式更新应生成 .bak 备份
    const updated = saveMasterRule(masterPath, '- 合并规则 A\n- 合并规则 B\n', { dryRun: false, backup: true })
    assert.equal(updated.action, 'updated')
    assert.ok(updated.backupPath && fs.existsSync(updated.backupPath))
  } finally {
    // 测试脚本清理：不调用 rm/rmdir；如需清理临时目录请移入回收站
  }
})
