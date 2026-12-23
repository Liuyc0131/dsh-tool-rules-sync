# DeepSeek Harness (`dsh`) 架构与插件开发笔记

> 本文整理了 **DeepSeek Harness (`dsh`)** 的核心架构、`Cordis` 插件内核与插件开发实践，并记录了 `dsh-tool-rules-sync` 插件的设计要点。

---

## 1. 参考资料与开源仓库

- **官方主仓库（`deepseek-harness`）**：https://github.com/deepseek-ai/deepseek-harness
- **插件元框架（`cordis`）**：https://github.com/cordiverse/cordis
- **社区源码笔记（`dsh-notes`）**：https://github.com/DragonChenCL/dsh-notes
- **深度架构剖析（`deepseek-harness-deep-dive`）**：https://github.com/xiaonancs/deepseek-harness-deep-dive
- **开发历史与工程演进分析（`DSH-dev-history-analysis`）**：https://github.com/sysfox/DSH-dev-history-analysis

---

## 2. 技术栈与分层架构

### 2.1 技术栈
- **主力语言**：TypeScript（ESM），运行于 Node.js 之上，采用 `pnpm` Monorepo 组织。
- **构建工具**：`tsx`、`tsc-compat`、`tsdown`。
- **端侧形态**：Host（后端运行时）、Web 前端、Desktop 桌面端。
- **原生扩展（`native/system/`）**：Node 原生 Addon，提供 Landlock 沙箱启动器与 POSIX `flock` 文件锁等底层能力。

### 2.2 四层结构
`dsh` 的核心理念是 **Everything is a Plugin（一切皆插件）**——变的是上层策略与业务实现，不变的是底层机制、外壳与契约。

```text
+-------------------------------------------------------+
|  业务插件（AgentLoop / Sessions / Tools / LLM / ...）  |  <- 可变（策略/实现）
+-------------------------------------------------------+
|  Cordis 微内核（Context / Service / Fiber / Events）   |  <- 不变（机制）
+-------------------------------------------------------+
|  Host 宿主进程壳（进程入口 / 装配启动 / 生命周期）      |  <- 不变（外壳）
+-------------------------------------------------------+
|  Node.js 运行时 + native/system/ 原生 Addon            |  <- 不变（底座）
+-------------------------------------------------------+
```

- **Host** 是 `dsh` 编写的宿主进程外壳，负责拉起 Node.js 进程、实例化 `Cordis`、按 Profile / Bundle + Patch 叠加配置并启动插件（启动时校验激活状态，失败即报错回滚）。
- **分层关系**：`Host` 之上运行 `Cordis` 微内核，`Cordis` 之上挂载各类业务插件。

---

## 3. `Cordis` 插件元框架

- **定位**：主打“时空可组合性（spatiotemporal composability）”的 TypeScript 插件元框架，核心能力是动态依赖注入与可逆副作用（revertible effects）。
- **起源**：最初源自跨平台聊天机器人框架 **Koishi**（由石一凡 / Yifan Shi，GitHub `@Shigma` 创建）。为解决大量插件动态热卸载、重配置时的监听器残留与状态不一致问题，核心运行时被抽离为 `Cordis`，后被 `dsh` 引入作为底层内核。
- **四个核心原语**：
  1. **`Context`**：带层级作用域的容器句柄。
  2. **`Service`**：抽象接口与依赖注入（DI），模块按需声明依赖服务。
  3. **`Fiber / Effect`**：类似 C++ 的 RAII / ScopeGuard，卸载插件时自动清理其注册的监听器、定时器等副作用。
  4. **`Event System`**：类似观察者 / 信号槽，用于跨模块解耦通信。
- **运行环境**：`Cordis` 核心本身是纯 JS/TS、运行时无关的，可在 Node.js 或浏览器中运行；而 `dsh` 的 Host 端因依赖文件系统、子进程和原生 Addon，固定运行在 Node.js 之上。

---

## 4. 三个核心模块（C++ 工程视角类比）

1. **`AgentLoop`（`packages/core/agent-loop`）≈ Reactor / 主循环**
   - 本身也是可替换的插件，通过 DI 消费 `agents`、`sessions`、`llm`、`tools`、`systemPrompt`。
   - 核心概念：`Inbox`（输入事件队列）、`Turn`（一次完整请求轮次）、`Step`（单次“推理 → 工具调用”步骤）。
2. **`Sessions`（`packages/core/sessions`）≈ WAL 日志 + 物化视图**
   - 底层采用 Append-only（只追加）事件日志，`messages[]` 是从事件流实时投影（Projection）出来的视图，天然支持追溯、重放、分叉（Fork）与崩溃恢复。
3. **`Tools`（`packages/core/tools`）≈ 责任链 + 乱序执行 / 有序提交**
   - 五阶段流水线 + Guard 权限守卫（默认 Fail-closed）。
   - 无依赖的工具调用可并发异步执行，结果按原始请求顺序写回会话日志。

---

## 5. 插件接入机制

### 5.1 Plugin 与 Tool 的关系
- **Plugin（插件）**：打包、加载、配置与生命周期管理单位（类似 `.dll` / `.so`）。
- **Tool（工具）**：插件通过 `ctx.tools.register(...)` 暴露给大模型的单个可调用函数。一个插件可注册多个工具（例如读写分离）。

### 5.2 声明依赖与对接方式
- **按需声明 `inject`**：用到哪个 `ctx.<service>` 就声明哪个，例如 `export const inject = ['tools', 'sessionProjections']`。
- **开发期提示**：提供服务的包通过 TypeScript 模块合并将服务签名挂到 `Context` 类型上；在 `peerDependencies` 中声明依赖（或 `import type {} from '...'`）即可获得补全与类型检查。
- **配置挂载**：通过 `cordis.patch.yml` / Profile 声明启用，无需修改主程序代码。
- **官方简单插件参考**：`packages/todo/tool-todo`（仅包含 `src/index.ts`、`src/types.ts`、`src/reminder.ts`、`src/client.ts`）。

---

## 6. 实践项目：`dsh-tool-rules-sync`

- **目标**：在 Codex（`~/.codex/AGENTS.md`）、Antigravity / Gemini（`~/.gemini/GEMINI.md`）与 DSH（`~/.dsh/AGENTS.md`）之间同步公共全局规则，同时保留各工具自己的专属规则。
- **设计要点**：
  1. **零运行时外部依赖**：使用标准 JSON Schema 向 `ctx.tools` 注册工具，附带 `cordis.patch.yml` Bundle 声明。
  2. **4 级路径发现**：用户显式指定 → 环境变量（`CODEX_HOME` / `GEMINI_HOME` / `DSH_HOME`）与跨平台缺省目录 → 常见配置根目录浅层兜底扫描 → 未命中返回 `not_detected`。
  3. **5 个读写分离工具**：
     - 只读：`rules_scan`、`rules_collect`（拆解 `managedBlock` / `unmanagedContent`）、`rules_diff`
     - 写入（默认 `dryRun: true` 预览，正式覆盖前自动 `.bak` 备份）：`rules_save_master`、`rules_sync`
  4. **受管区块非破坏性合并**：通过 `<!-- dsh-rules-sync:start -->` 与 `<!-- dsh-rules-sync:end -->` 隔离公共规则；已有标记只替换内部，无标记则在末尾追加不覆盖原文，已一致则跳过写入。
  5. **分工思路**：由 `dsh` 当前对话中的大模型负责语义去重、冲突识别与分类建议；由插件工具负责确定性的文件定位、区块替换、预览与备份。
