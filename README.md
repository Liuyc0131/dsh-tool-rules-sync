# dsh-tool-rules-sync

面向 **DeepSeek Harness (`dsh`)** 的多 AI 全局规则同步插件，用于在 **Codex**、**Antigravity (Gemini)** 与 **DSH** 之间同步公共全局规则，同时保留各工具自己的专属规则。

- **在线展示网站**：https://liuyc0131.github.io/dsh-tool-rules-sync/（已开启 GitHub Pages）
- **演示 PPT**：[docs/dsh-tool-rules-sync.pptx](docs/dsh-tool-rules-sync.pptx)
- **项目介绍视频**：[docs/dsh-tool-rules-sync.mp4](docs/dsh-tool-rules-sync.mp4)（1920×1080，105 秒）
- **架构学习笔记**：[notes/dsh-study-notes.md](notes/dsh-study-notes.md)

---

## 背景

同时使用多个 AI 编程工具时，它们各自读取独立的全局规则文件：

- Codex：`~/.codex/AGENTS.md`
- Antigravity (Gemini)：`~/.gemini/GEMINI.md`
- DSH：`~/.dsh/AGENTS.md`

新规则往往只写进当前正在用的那个工具，切换后容易遗漏、重复或产生格式冲突。本插件把规则文件查找、受管区块局部替换、默认预览与写入前备份固定下来，并直接复用 `dsh` 当前对话的模型完成语义去重与冲突提示。

---

## 主要功能

- **零运行时外部依赖**：不安装额外模型、不依赖后端服务，仅声明 `inject = ['tools']`。
- **4 级路径发现**：显式指定 → 环境变量（`CODEX_HOME` / `GEMINI_HOME` / `DSH_HOME`）与跨平台缺省目录 → 常见配置根目录浅层兜底扫描 → 未找到时明确提示。
- **5 个读写分离工具**：
  - `rules_scan`（只读）：查找三个工具的全局规则文件
  - `rules_collect`（只读）：读取全文，并拆出受管区块与区块外专属内容
  - `rules_save_master`（写入）：保存用户确认后的公共规则到 `rules-master.md`
  - `rules_diff`（只读）：比较主文件与三个目标文件的差异状态
  - `rules_sync`（写入）：仅更新 `<!-- dsh-rules-sync:start/end -->` 标记区间，保留外部专属规则
- **安全保障**：写入操作默认 `dryRun: true` 先预览，正式覆盖前自动生成带时间戳的 `.bak` 备份；无标记文件在末尾追加，不覆盖原有内容。

---

## 目录结构

```text
.
├── plugins/dsh-tool-rules-sync/   # 插件源码、构建产物与示例
│   ├── package.json               # 插件元信息与 dsh.bundle.patch 声明
│   ├── cordis.patch.yml           # Bundle 挂载配置
│   ├── scripts/build.mjs          # 零依赖构建脚本（src/*.ts -> lib/*.js）
│   ├── src/                       # TypeScript 源码
│   ├── lib/                       # 编译产物（可直接加载）
│   ├── examples/                  # 隔离示例文件
│   └── tests/rules-sync.mjs       # 单元测试
├── docs/
│   ├── index.html                 # 作品展示网站（GitHub Pages 入口）
│   ├── dsh-tool-rules-sync.pptx   # 项目介绍 PPT（12 页）
│   └── dsh-tool-rules-sync.mp4    # 项目介绍视频（1080P）
└── notes/
    └── dsh-study-notes.md         # DSH 与 Cordis 架构学习笔记
```

---

## 安装与使用

1. **直接添加（推荐）**：打开桌面版 `dsh` 插件管理界面，添加本地目录 `plugins/dsh-tool-rules-sync`。
2. **手动构建与测试**：
   ```bash
   cd plugins/dsh-tool-rules-sync
   node scripts/build.mjs
   node --test tests/rules-sync.mjs
   ```
3. **对话调用**：重启 `dsh` 后无需记忆工具名，直接说“同步我的全局规则”或“检查几个 AI 的全局规则是否一致”。

---

## 许可

[MIT License](https://opensource.org/licenses/MIT)
