import fs from 'node:fs';
import path from 'node:path';
export const BLOCK_START = '<!-- dsh-rules-sync:start -->';
export const BLOCK_END = '<!-- dsh-rules-sync:end -->';
export function normalizeText(text) {
    return text.replace(/\r\n/g, '\n').trim();
}
export function wrapManagedBlock(masterContent) {
    const body = normalizeText(masterContent);
    return `${BLOCK_START}\n${body}\n${BLOCK_END}`;
}
export function extractManagedBlock(content) {
    const normalized = content.replace(/\r\n/g, '\n');
    const startIdx = normalized.indexOf(BLOCK_START);
    if (startIdx === -1) return null;
    const endIdx = normalized.indexOf(BLOCK_END, startIdx + BLOCK_START.length);
    if (endIdx === -1) return null;
    return normalized.slice(startIdx + BLOCK_START.length, endIdx).trim();
}
export function stripManagedBlock(content) {
    const normalized = content.replace(/\r\n/g, '\n');
    const startIdx = normalized.indexOf(BLOCK_START);
    const endIdx = startIdx === -1 ? -1 : normalized.indexOf(BLOCK_END, startIdx + BLOCK_START.length);
    if (startIdx === -1 || endIdx === -1) {
        return normalized.trim();
    }
    const before = normalized.slice(0, startIdx).trimEnd();
    const after = normalized.slice(endIdx + BLOCK_END.length).trimStart();
    return [
        before,
        after
    ].filter(Boolean).join('\n\n').trim();
}
export function collectTargetContents(targets) {
    return targets.map((target)=>{
        if (!target.path || !target.exists) {
            return {
                id: target.id,
                label: target.label,
                path: target.path,
                source: target.source,
                exists: target.exists
            };
        }
        const raw = fs.readFileSync(target.path, 'utf8');
        const fullContent = raw.replace(/\r\n/g, '\n');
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
            unmanagedContent: stripManagedBlock(fullContent)
        };
    });
}
export function saveMasterRule(masterPath, content, options = {}) {
    const dryRun = options.dryRun ?? true;
    const backup = options.backup ?? true;
    const nextText = `${normalizeText(content)}\n`;
    const exists = fs.existsSync(masterPath);
    if (!exists) {
        if (dryRun) {
            return {
                path: masterPath,
                action: 'dry_run_create',
                message: `[预览] 将创建唯一真源主规则文件：${masterPath}`
            };
        }
        fs.mkdirSync(path.dirname(masterPath), {
            recursive: true
        });
        fs.writeFileSync(masterPath, nextText, 'utf8');
        return {
            path: masterPath,
            action: 'created',
            message: `已创建唯一真源主规则文件：${masterPath}`
        };
    }
    const currentText = `${normalizeText(fs.readFileSync(masterPath, 'utf8'))}\n`;
    if (currentText === nextText) {
        return {
            path: masterPath,
            action: 'skipped',
            message: '主规则内容未发生变化，无需写入'
        };
    }
    if (dryRun) {
        return {
            path: masterPath,
            action: 'dry_run_update',
            message: `[预览] 将更新唯一真源主规则文件（更新前将备份）：${masterPath}`
        };
    }
    let backupPath;
    if (backup) {
        backupPath = buildBackupPath(masterPath);
        fs.copyFileSync(masterPath, backupPath);
    }
    fs.writeFileSync(masterPath, nextText, 'utf8');
    return {
        path: masterPath,
        action: 'updated',
        backupPath,
        message: backupPath ? `已更新主规则并备份至 ${backupPath}` : '已更新主规则（未开启备份）'
    };
}
export function applyManagedBlock(existingContent, masterContent) {
    const block = wrapManagedBlock(masterContent);
    const normalized = existingContent.replace(/\r\n/g, '\n');
    const startIdx = normalized.indexOf(BLOCK_START);
    const endIdx = startIdx === -1 ? -1 : normalized.indexOf(BLOCK_END, startIdx + BLOCK_START.length);
    if (startIdx !== -1 && endIdx !== -1) {
        const before = normalized.slice(0, startIdx);
        const after = normalized.slice(endIdx + BLOCK_END.length);
        return `${before}${block}${after}`;
    }
    const trimmed = normalized.trimEnd();
    return trimmed.length === 0 ? `${block}\n` : `${trimmed}\n\n${block}\n`;
}
function buildBackupPath(targetPath) {
    const stamp = new Date().toISOString().replace(/[:.]/g, '-');
    return `${targetPath}.${stamp}.bak`;
}
export function computeDiffs(masterContent, targets) {
    const expectedBody = normalizeText(masterContent);
    return targets.map((target)=>{
        if (!target.path) {
            return {
                id: target.id,
                label: target.label,
                path: null,
                source: target.source,
                status: 'not_detected',
                summary: `未检测到 ${target.label} 的全局规则文件，可通过配置显式指定路径`
            };
        }
        if (!target.exists) {
            return {
                id: target.id,
                label: target.label,
                path: target.path,
                source: target.source,
                status: 'missing_file',
                summary: `目标文件尚不存在（${target.path}）`
            };
        }
        const content = fs.readFileSync(target.path, 'utf8');
        const currentBody = extractManagedBlock(content);
        if (currentBody === null) {
            return {
                id: target.id,
                label: target.label,
                path: target.path,
                source: target.source,
                status: 'missing_block',
                summary: '文件存在，但尚未包含受管同步区块标记（sync 时将追加，不覆盖原有内容）'
            };
        }
        if (currentBody !== expectedBody) {
            return {
                id: target.id,
                label: target.label,
                path: target.path,
                source: target.source,
                status: 'outdated',
                summary: '受管同步区块与主规则不一致，需要更新'
            };
        }
        return {
            id: target.id,
            label: target.label,
            path: target.path,
            source: target.source,
            status: 'in_sync',
            summary: '已与主规则保持一致'
        };
    });
}
export function syncTargets(masterContent, targets, options = {}) {
    const dryRun = options.dryRun ?? true;
    const backup = options.backup ?? true;
    const createMissing = options.createMissing ?? false;
    const expectedBody = normalizeText(masterContent);
    return targets.map((target)=>{
        if (!target.path) {
            return {
                id: target.id,
                path: null,
                action: 'skipped',
                message: '未检测到目标文件，已跳过（请显式指定路径）'
            };
        }
        if (!target.exists) {
            if (!createMissing) {
                return {
                    id: target.id,
                    path: target.path,
                    action: 'skipped',
                    message: '目标文件不存在且 createMissing=false，已跳过'
                };
            }
            if (dryRun) {
                return {
                    id: target.id,
                    path: target.path,
                    action: 'dry_run_create',
                    message: `[预览] 将创建文件并写入受管规则区块：${target.path}`
                };
            }
            fs.mkdirSync(path.dirname(target.path), {
                recursive: true
            });
            fs.writeFileSync(target.path, `${wrapManagedBlock(masterContent)}\n`, 'utf8');
            return {
                id: target.id,
                path: target.path,
                action: 'created',
                message: `已创建目标文件并写入受管规则区块`
            };
        }
        const existing = fs.readFileSync(target.path, 'utf8');
        const currentBody = extractManagedBlock(existing);
        if (currentBody === expectedBody) {
            return {
                id: target.id,
                path: target.path,
                action: 'skipped',
                message: '已是最新状态，无需写入'
            };
        }
        const nextContent = applyManagedBlock(existing, masterContent);
        if (dryRun) {
            return {
                id: target.id,
                path: target.path,
                action: 'dry_run_update',
                message: currentBody === null ? `[预览] 将在文件末尾追加受管规则区块（保留原有内容）` : `[预览] 将更新受管规则区块（保留区块外专属内容）`
            };
        }
        let backupPath;
        if (backup) {
            backupPath = buildBackupPath(target.path);
            fs.copyFileSync(target.path, backupPath);
        }
        fs.writeFileSync(target.path, nextContent, 'utf8');
        return {
            id: target.id,
            path: target.path,
            action: 'updated',
            backupPath,
            message: backupPath ? `已更新并备份至 ${backupPath}` : '已更新（未开启备份）'
        };
    });
}
