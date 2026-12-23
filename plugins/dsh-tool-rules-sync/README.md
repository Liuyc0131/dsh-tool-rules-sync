# dsh-tool-rules-sync

面向 **DeepSeek Harness (`dsh`)** 的多 AI 全局规则同步插件，聚焦打通本机 **Codex / Antigravity (Gemini) / DSH** 三个全局规则文件。

## 特点
- **单插件、零重依赖**：不装额外模型、不搭私有服务、不需要浏览器登录态。
- **4 级路径发现（缺省优先 + 有界兜底扫描）**：
  1. 用户显式指定（`cordis.patch.yml` 或工具参数）；
  2. 环境变量（`CODEX_HOME`、`GEMINI_HOME`、`DSH_HOME`）与跨平台缺省路径（`~/.codex/AGENTS.md`、`~/.gemini/GEMINI.md`、`~/.dsh/AGENTS.md`）；
  3. 常见配置根目录浅层兜底扫描（不扫全盘）；
  4. 仍未命中则标记 `not_detected`，提示用户指定路径。
- **安全同步**：
  - 使用 `<!-- dsh-rules-sync:start -->` / `<!-- dsh-rules-sync:end -->` 受管区块，**保留各工具自己的专属规则**；
  - `rules_sync` 默认 `dryRun: true` 先预览；
  - 写入前自动生成带时间戳的 `.bak` 备份。

## 注册的 `dsh` 工具
- `rules_scan`：扫描本机或指定路径中的目标规则文件。
- `rules_collect`：只读收集各目标规则全文，并自动拆解 `managedBlock` / `unmanagedContent`，供 `dsh` 当前对话的 AI 做语义去重、冲突检测与合并。
- `rules_save_master`：将经用户确认的合并结果写入唯一真源 `rules-master.md`（默认 `dryRun: true`，覆盖前自动 `.bak` 备份）。
- `rules_diff`：对比主规则与各目标文件差异（`in_sync` / `outdated` / `missing_block` / `missing_file` / `not_detected`）。
- `rules_sync`：同步主规则至目标受管区块（支持 `dryRun` 与 `createMissing`）。

## 挂载示例（`cordis.patch.yml`）
```yaml
- id: tool-rules-sync
  name: '@local/dsh-tool-rules-sync'
  config:
    masterPath: ~/.dsh/rules-master.md
    backup: true
    enableFallbackScan: true
    maxScanDepth: 2
```

## 快速验证
```bash
node --test tests/rules-sync.mjs
```

也可直接指定 `examples/` 目录演示隔离验收：
- 主规则：`examples/rules-master.md`
- 目标：`examples/codex/AGENTS.md`、`examples/gemini/GEMINI.md`、`examples/dsh/AGENTS.md`
