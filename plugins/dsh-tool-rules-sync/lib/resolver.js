import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
export const TARGET_SPECS = [
    {
        id: 'codex',
        label: 'Codex',
        fileName: 'AGENTS.md',
        envVar: 'CODEX_HOME',
        defaultDirParts: [
            '.codex'
        ],
        dirKeywords: [
            'codex'
        ]
    },
    {
        id: 'antigravity',
        label: 'Antigravity (Gemini)',
        fileName: 'GEMINI.md',
        envVar: 'GEMINI_HOME',
        defaultDirParts: [
            '.gemini'
        ],
        dirKeywords: [
            'gemini',
            'antigravity'
        ]
    },
    {
        id: 'dsh',
        label: 'DSH',
        fileName: 'AGENTS.md',
        envVar: 'DSH_HOME',
        defaultDirParts: [
            '.dsh'
        ],
        dirKeywords: [
            'dsh',
            'deepseek-harness'
        ]
    }
];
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
    'music'
]);
export function resolveDefaultMasterPath() {
    return path.join(os.homedir(), '.dsh', 'rules-master.md');
}
export function expandUserPath(inputPath) {
    const trimmed = inputPath.trim();
    if (trimmed === '~') return os.homedir();
    if (trimmed.startsWith('~/') || trimmed.startsWith('~\\')) {
        return path.join(os.homedir(), trimmed.slice(2));
    }
    return path.resolve(trimmed);
}
function safeStatFile(filePath) {
    try {
        const stat = fs.statSync(filePath);
        if (!stat.isFile()) return null;
        return {
            sizeBytes: stat.size,
            mtimeIso: stat.mtime.toISOString()
        };
    } catch  {
        return null;
    }
}
function getScanRoots() {
    const home = os.homedir();
    const rawRoots = [
        home,
        path.join(home, '.config'),
        process.env.APPDATA ?? '',
        process.env.LOCALAPPDATA ?? ''
    ];
    const unique = new Set();
    for (const root of rawRoots){
        if (!root) continue;
        try {
            if (fs.existsSync(root) && fs.statSync(root).isDirectory()) {
                unique.add(path.resolve(root));
            }
        } catch  {}
    }
    return [
        ...unique
    ];
}
function shallowFindRuleFile(root, spec, maxDepth) {
    const targetFileLower = spec.fileName.toLowerCase();
    const queue = [
        {
            dir: root,
            depth: 0
        }
    ];
    while(queue.length > 0){
        const current = queue.shift();
        let entries;
        try {
            entries = fs.readdirSync(current.dir, {
                withFileTypes: true
            });
        } catch  {
            continue;
        }
        const dirNameLower = path.basename(current.dir).toLowerCase();
        const isToolDir = spec.dirKeywords.some((keyword)=>dirNameLower.includes(keyword));
        for (const entry of entries){
            if (entry.isFile() && isToolDir && entry.name.toLowerCase() === targetFileLower) {
                return path.join(current.dir, entry.name);
            }
            if (entry.isDirectory() && current.depth < maxDepth && !SKIP_SCAN_DIRS.has(entry.name.toLowerCase())) {
                queue.push({
                    dir: path.join(current.dir, entry.name),
                    depth: current.depth + 1
                });
            }
        }
    }
    return null;
}
export function resolveTarget(spec, overridePath, options = {}) {
    if (overridePath && overridePath.trim().length > 0) {
        const resolved = expandUserPath(overridePath);
        const meta = safeStatFile(resolved);
        return {
            id: spec.id,
            label: spec.label,
            fileName: spec.fileName,
            path: resolved,
            exists: meta !== null,
            source: 'explicit',
            ...meta ?? {}
        };
    }
    if (spec.envVar) {
        const envDir = process.env[spec.envVar];
        if (envDir && envDir.trim().length > 0) {
            const envCandidate = path.join(expandUserPath(envDir), spec.fileName);
            const meta = safeStatFile(envCandidate);
            if (meta) {
                return {
                    id: spec.id,
                    label: spec.label,
                    fileName: spec.fileName,
                    path: envCandidate,
                    exists: true,
                    source: 'env',
                    ...meta
                };
            }
        }
    }
    const defaultCandidate = path.join(os.homedir(), ...spec.defaultDirParts, spec.fileName);
    const defaultMeta = safeStatFile(defaultCandidate);
    if (defaultMeta) {
        return {
            id: spec.id,
            label: spec.label,
            fileName: spec.fileName,
            path: defaultCandidate,
            exists: true,
            source: 'default',
            ...defaultMeta
        };
    }
    const enableScan = options.enableFallbackScan ?? true;
    const maxDepth = Math.max(1, Math.min(options.maxScanDepth ?? 2, 4));
    if (enableScan) {
        for (const root of getScanRoots()){
            const found = shallowFindRuleFile(root, spec, maxDepth);
            if (found) {
                const meta = safeStatFile(found);
                if (meta) {
                    return {
                        id: spec.id,
                        label: spec.label,
                        fileName: spec.fileName,
                        path: found,
                        exists: true,
                        source: 'scan',
                        ...meta
                    };
                }
            }
        }
    }
    return {
        id: spec.id,
        label: spec.label,
        fileName: spec.fileName,
        path: null,
        exists: false,
        source: 'missing'
    };
}
export function resolveAllTargets(overrides = {}, options = {}) {
    return TARGET_SPECS.map((spec)=>resolveTarget(spec, overrides[spec.id], options));
}
