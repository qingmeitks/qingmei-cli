# 更新日志 (Changelog)

<p align="center">
  <a href="CHANGELOG.md">English</a> | <b>简体中文</b>
</p>

---

本文档记录 **青袂 (Qingmei CLI)** 的所有重要版本演进与变更历史。

版本号严格遵循 [语义化版本 2.0.0 (Semantic Versioning)](https://semver.org/lang/zh-CN/) 规范。

---

## [0.1.8] - 2026-12-30

### 新增特性 (Added)
- **全局与分层项目 `AGENTS.md` 支持（`src/core/context/instructions.ts`）**：
  - 新增 `<QINGMEI_HOME>`（默认 `~/.qingmei/`）全局指令发现，采用互斥优先级：`AGENTS.override.md` > `AGENTS.md` > `agents.md` > `AGENTS.markdown` > 旧版 `QINGMEI.md`（命中首个非空文件即止）。
  - 新增项目级分层 `AGENTS.md` / `AGENTS.override.md` 发现，从最近的 Git 根目录（普通仓库或 worktree 文件）逐级向下加载至 `cwd`，越靠近当前目录优先级越高。
  - 基于 `dev:ino` 与规范路径去重（兼容符号链接、硬链接及大小写不敏感文件系统），忽略目录及空文件，并共享 64 KiB UTF-8 安全字节预算。
  - 暴露 `ContextManager.getLoadedInstructions()` 与 `QingmeiAgent.getLoadedInstructions()` 接口，并补充单元测试套件（`test/unit/instructions.test.ts`）。

### 优化与修复 (Changed & Fixed)
- **全局指令改为按需手动创建（不再默认生成）**：
  - 移除 `ensureQingmeiEnvironment()` 中自动生成默认 `~/.qingmei/QINGMEI.md` 的逻辑；全局 `AGENTS.md` 与 `QINGMEI.md` 均不再自动创建，并同步更新 E2E 用例 `P2-1` 与 `P3-6`。
- **README 表格渲染修复**：
  - 转义 README 斜杠命令表格中的竖线字符，修复 Markdown 表格解析显示。

---

## [0.1.7] - 2026-12-30

### 新增特性 (Added)
- **工作区强隔离本地全自动 E2E 测试套件（`npm run test:e2e`）**：
  - 新增 `scripts/e2e/run.mjs`、`scripts/e2e/mock_llm.mjs` 与 `scripts/e2e/pty_driver.py`，零新增 npm 依赖。
  - 实现 4 层硬隔离：工作区内 `.e2e-tmp/` 临时根目录、全量环境变量囚禁（`HOME`、`QINGMEI_HOME`、`TMPDIR`、`XDG_*`、`GIT_CONFIG_GLOBAL`、npm 缓存/日志）、macOS `sandbox-exec` 内核级写沙箱，以及运行前后宿主机 `~/.qingmei` 完整性校验。
  - 覆盖 `npm pack` 白名单审计、非交互子命令、Headless/CI（`-p`、`--json`、管道、`429` 重试）、安全沙箱红线（路径穿越、软链接逃逸、灾难性命令硬拦截、SSRF）、核心工具与 CRLF 换行保留、PTY 交互式 Diff 弹窗/`/undo`、多会话切换以及 `v0.1.6` 会话韧性（`byInode` 移动自动追随、worktree 隔离、`SIGTERM` 崩溃恢复与启动提示）。
- **CLI `thinkingEffort` 配置支持**：
  - `qingmei config set` 与 `qingmei config get` 新增 `thinkingEffort`（`off | low | medium | high`）读写及参数校验。
- **标准 `GIT_CEILING_DIRECTORIES` 支持**：
  - `src/core/session/workspace_index.ts` 的 `resolveWorkspaceRoot()` 支持按 `GIT_CEILING_DIRECTORIES` 终止向上 `.git` 查找。

### 优化与修复 (Changed & Fixed)
- **补齐动态 `QINGMEI_HOME` 路径解析与 MCP 原子写入**：
  - 修复 `src/cli/commands/config.ts`、`src/cli/commands/mcp.ts` 与 `src/mcp/manager.ts` 中残留的静态 `CONFIG_PATH`、`MCP_CONFIG_PATH`、`QINGMEI_HOME` 引用，统一改用 `getConfigPath()`、`getMcpConfigPath()`、`getQingmeiHome()`。
  - `MCPManager.saveConfig()` 改为使用 `atomicWriteFileSync` 原子写入 `mcp.json`。
- **单元测试全局隔离**：
  - 新增 `test/setup.ts` 并在 `vitest.config.ts` 注册 `setupFiles`，每个测试进程独立隔离 `QINGMEI_HOME` 并在 `afterAll` 清理，杜绝 `npm test` 写入宿主机 `~/.qingmei/sessions/`。
  - 为 `test/unit/multi_session_pool.test.ts` 补充 `afterAll` 清理，并新增 MCP/Config 动态路径、`thinkingEffort` 与 `GIT_CEILING_DIRECTORIES` 回归单测。
- **npm 包体精简**：
  - 从 npm `files` 白名单移除 `DESIGN.md` 与 `DESIGN.zh-CN.md`（GitHub 仓库内保留），同步 CLI 版本号至 `0.1.7`。

---

## [0.1.6] - 2026-12-29

### 新增特性 (Added)
- **弹性工作区会话索引与旧版无损原地纳管**：
  - 新增 `src/core/session/workspace_index.ts`，维护 `<QINGMEI_HOME>/sessions/workspaces.json` 双哈希索引（`byPath` + `byInode`，基于 `bigint` stat 存十进制字符串防 64 位精度截断），实现常规打开与同盘目录移动/重命名的 O(1) 自动追随。
  - 引入三重防误绑校验（旧路径已消失、`birthtimeMs` 差值 ≤ 1000ms、零子进程读取 `.git/config` `origin` 指纹不冲突），并自动跳过 `dev=0`/`ino=0` 虚拟/网络文件系统。
  - 基于最近 `.git` 目录（clone）或 pointer 文件（worktree）划定副本根，确保同一仓库多份 clone 与多个 worktree 严格隔离，同时同副本内根目录与子目录共享会话。
  - 实现首次升级一次性只读扫描原地纳管：保留原 `<16位hash>` 目录与 `sess_*.json` 文件原封不动，冲突条目全部保留不丢失，支持 100% 无损回退旧版本。
- **REPL 跨工作区恢复与孤儿工作区管理命令**：
  - 扩展 `/resume --all` 支持跨工作区浏览并恢复会话，孤儿路径标注 `[missing]` 置顶，发生路径迁移时在提示中注明来源路径。
  - 新增 `/sessions relink` 交互式合并其他/孤儿工作区快照至当前目录（同 ID 冲突保留 `updatedAt` 较新者）并清理旧索引项。
  - 新增 `/sessions prune` 强制采用多选弹窗展示完整原路径并二次确认，防止误删暂时未挂载的外接盘项目会话。
- **统一动态 `QINGMEI_HOME` 路径解析**：
  - 在 `src/config/defaults.ts` 新增 `getSessionsDir()`、`getSkillsDir()`、`getExportDir()`、`getGlobalInstructionsPath()`，并更新 `ensureQingmeiEnvironment()` 与会话存储/导出路径，确保 `QINGMEI_HOME` 覆盖全局生效（支持按需 `QINGMEI_HOME=./.qingmei`）。
- **中断检查点、异常退出兜底与启动恢复提示**：
  - `SessionSnapshot` 与 `SessionManager` 新增可选字段 `lastState?: 'idle' | 'running' | 'interrupted' | 'error'`（100% 向后兼容旧快照）。
  - `SessionInstance.run()` 新增 Step 级原子检查点：收到用户输入与每批 ReAct 工具结果回填后落盘为 `'running'`，正常结束落盘为 `'idle'`，取消或报错时自动闭合悬空 `tool_calls` 并落盘为 `'interrupted'` / `'error'`。
  - 新增 `MultiSessionPool.saveAllNonEmptySessions()` 与 REPL 异常信号兜底（`SIGTERM`、`SIGHUP`、`uncaughtException`），退出时统一保存所有非空活跃/后台会话并恢复终端 Raw Mode 与光标；`/exit` 同步改为保存全部非空会话。
  - 新增轻量 `getLatestSessionSnapshot()` / `findRecentInterruptedSnapshot()`，启动时默认开启干净新会话，仅当工作区最新快照为 24 小时内的 `'running'` 或 `'interrupted'` 时输出一行非侵入恢复提示。

### 优化与修复 (Changed & Fixed)
- **磁盘读写与缓存优化**：
  - 将 `resolutionCache` 查表前置至 `resolveWorkspaceRoot(cwd)` 之前，缓存命中时跳过重复 `realpathSync` 与向上遍历 `.git`。
  - 新增基于 `mtimeMs` 校验的单槽只读 `parsedIndexCache`，同时 `mutateWorkspaceIndex` 写入前仍强制 `{ bypassCache: true }` 读盘保障多终端并发安全。
  - 为已存在但未登记的目录增加只读负缓存，避免重复穿透扫描。
  - 消除 `loadSessionSnapshot`（按别名回退）与 `handleResumeSession`（交互选择及指定 ID）中的同一快照二次读盘与解析。
  - 消除 `pruneWorkspacesByIds` 的 N+1 读索引与 `relinkWorkspaceSessions` 的重复 `resolveWorkspace` 调用。
  - `closeSession()` 与 `/exit` 退出守卫对空会话（`messages.length === 0`）跳过自动落盘，守住惰性登记原则（显式 `/save` 不受影响）。
- **文档与版本同步**：
  - 同步更新 `DESIGN.zh-CN.md`、`DESIGN.md`、`README.zh-CN.md` 与 `README.md` 中的存储结构与命令说明；同步 CLI 版本号至 `0.1.6`。

---

## [0.1.5] - 2026-12-17

### 新增特性 (Added)
- **交互式 Diff 预览确认弹窗与 `/undo` 文件变更回滚**：
  - 新增 `src/core/diff.ts` 与 `src/core/undo.ts`：`[interactive]` 模式下执行 `edit_file`/`write_file` 前，弹出居中可滚动彩色 Diff 确认弹窗（`diff_confirm`，支持 `Up/Down`/`PageUp/PageDown` 滚动预览上下文行号与红删绿增内容）。
  - 会话级独立变更栈 `FileChangeTracker` 记录每次文件修改，新增 `/undo`、`/undo <n>`、`/undo list` 一键回滚修改或删除新建文件。
- **LLM 语义级智能上下文压缩 (Smart Compaction)**：
  - 新增 `compactDialogueHistoryWithLLM`，在触发自动 Checkpoint 压缩或手动执行 `/compact` 时由模型低成本（关闭思考）提炼结构化工作记忆，异常时自动降级为规则抽取；`/compact` 新增动态 Spinner 与模式标注（`[Smart LLM]` / `[Heuristic fallback]`）。
- **Token 费用估算与 Prompt Cache 省钱账单**：
  - 新增 `src/core/stats/pricing.ts` 覆盖 10 大官方厂商参考费率表，按轮精确核算预估费用与缓存节省金额，并在单轮末尾指标、`/usage`、`/stats` 与退出总结卡片中展示。
- **核心编码工具集扩展与加固**：
  - 新增 `edit_file`（精确增量替换、唯一匹配校验、`replaceAll`、CRLF 保留、紧凑 Diff 预览）、`grep_search`（字面量/正则、`glob` 过滤、`contextLines`、自动跳过 `node_modules`/`.git`/二进制文件）与 `find_files`（glob 与子串查找）。
  - 加固 `read_file`（二进制检测、5MB 单文件上限与 64KB 按行截断）、`list_dir`（补全 1~5 层递归 `maxDepth` 遍历）及 `run_command`（透传 `AbortSignal` 即时中断子进程、超时提示与 UTF-8 字节安全截断）。
- **非交互 Headless / CI 自动化模式**：
  - 新增 `-p/--prompt <text>`、`--json`、`--mode`、`--model`、`--provider`、`--effort` 顶层 CLI 参数，支持管道标准输入与结构化 JSON 输出。
- **多会话并发写保护与原子持久化**：
  - `ToolDispatcher` 新增按规范路径隔离的异步互斥锁（Per-File Mutex），串行化多会话对同一文件的并发写入。
  - 新增 `atomicWriteFileSync`（临时文件 + `fs.renameSync`），加固 `config.json`、会话快照与 Markdown 导出的写入原子性。

### 安全加固 (Security)
- **路径沙箱防符号链接逃逸**：`isPathContained` 与 `isWorkspaceTrusted` 改用 `resolveCanonicalPath`（递归解析最近祖先 `fs.realpathSync`），彻底拦截工作区内软链接逃逸。
- **Shell 命令风险分级**：新增 `assessShellCommandRisk`，所有模式下硬拦截灾难性命令（`rm -rf /`、Fork 炸弹、`mkfs`、`dd of=/dev/...`），高危命令（`sudo`、`curl | bash`、`git push --force` 等）禁止通过会话宽泛授权跳过，新增按命令前缀细粒度授权 `approveCommandPrefix`。
- **`fetch_url` SSRF 防护**：仅允许 `http:`/`https:`，拦截回环/私网/云元数据地址及私网 DNS 解析，逐跳校验重定向（最多 3 跳）。
- **MCP 最小权限原则与凭据权限**：MCP 工具优先遵循 `annotations.readOnlyHint` / `destructiveHint`，未知外部工具默认归类为 `mutating`；`~/.qingmei/config.json` 强制设置 `0o600` 权限。

### 体验优化与修复 (Changed & Fixed)
- **ReAct 推理引擎与 Prompt Cache 优化**：
  - 单步多个只读（`safe`）工具自动并发执行并按原序回填；新增自适应重复工具调用死循环检测与 `maxSteps` 优雅收尾总结。
  - 上下文压缩改为面向 Prompt Cache 的 Checkpoint 策略（低于阈值时保持历史前缀严格不可变），修复压缩切分可能孤立 `role: 'tool'` 消息以及未提取 `args.path` 的问题。
- **`LLMClient` 协议容错与修复**：
  - 新增 `429`/`5xx`/网络抖动指数退避重试（支持 `AbortSignal`）与兼容端点参数自动降级（`stream_options`、`reasoning_effort`、`thinking_config`、`temperature`）。
  - 修正现代推理模型 `supportsTools` 元数据推断，修复 `chat()` 丢失 `toolCalls` 的问题。
- **代码模块化与一致性**：
  - 将 `src/cli/ui/prompt.ts`（原 1,587 行）模块化拆分为 `layout.ts`、`suggestions.ts`、`modals.ts`、`viewport_renderer.ts` 与协调器 `prompt.ts`（100% 向后兼容导出）。
  - 从 `src/cli/repl.ts` 抽离 `src/cli/commands/slash_router.ts` 与 `src/cli/ui/terminal.ts`；对齐默认导出目录为 `~/.qingmei/export/` 并移除导出 Markdown 中的 Emoji；同步 CLI 版本号至 `0.1.5`。

---

## [0.1.4] - 2026-12-17

### 新增特性 (Added)
- **新增三大官方厂商预设（Moonshot / Kimi、MiniMax、腾讯混元 HY）**：
  - **Moonshot / Kimi (`moonshot`)**：预设 `kimi-k3.1-pro`（默认）、`kimi-k3.1-pro-highspeed`、`kimi-k3`（1M 上下文、支持推理与工具），通过 `MOONSHOT_API_KEY` / `MOONSHOT_BASE_URL` 配置。
  - **MiniMax (`minimax`)**：预设 `MiniMax-M4`（默认）、`MiniMax-M4-Highspeed`（1M 上下文、支持推理与工具），通过 `MINIMAX_API_KEY` / `MINIMAX_BASE_URL` 配置。
  - **Hunyuan / 腾讯混元 (`hunyuan`)**：通过 TokenHub（`https://tokenhub.tencentmaas.com/v1`）预设 `hy4`（默认）、`hy4-flash`（1M 上下文、支持推理与工具），通过 `HUNYUAN_API_KEY` / `HUNYUAN_BASE_URL` 配置。

### 体验优化 (Changed)
- **全量主流厂商模型预设迭代升级**：
  - **DeepSeek (`deepseek`)**：默认模型切换为 `deepseek-flash`，保留 `deepseek-v4-pro`（1M 上下文、支持推理与工具）。
  - **Google Gemini (`gemini`)**：全面升级至 Gemini 4 系列 — `gemini-4-neon`（默认）、`gemini-4-carbon`、`gemini-4-hydrogen`（移除旧版 3.x 预设）。
  - **OpenAI (`openai`)**：升级至 GPT-6.3 / 6.2 系列 — `gpt-6.3-astra`（默认）、`gpt-6.2-astra`、`gpt-6.2-sol`（移除旧版 5.x 预设）。
  - **Anthropic Claude (`anthropic`)**：升级至 Claude 5 系列 — `claude-sonnet-5-5`（默认）、`claude-opus-5-5`、`claude-fable-5-2`、`claude-haiku-5-5`（移除旧版 4.6 预设）。
  - **GLM / 智谱 AI (`glm`)**：升级至 GLM-5 系列 — `GLM-5.4`（默认）、`GLM-5.3-Flash`、`GLM-5.3`、`GLM-5`（移除 `GLM-5.2`）。
  - **Grok / xAI (`grok`)**：新增 `grok-4.7`（默认），保留 `grok-4.6`、`grok-4.5`（500k 上下文、支持推理与工具）及 `grok-4.3`（1M 上下文）。
  - **Qwen / 通义千问 (`qwen`)**：新增 `qwen4-max` 作为默认模型，保留 `qwen3.8-max`、`qwen3.8-flash`、`qwen3.7-max`、`qwen3.7-plus`、`qwen3.7-flash`。
- **模型元数据推导与探针更新**：
  - 同步更新 `LLMClient` 中的上下文窗口识别、推理能力判定与连通性探针默认模型，全面覆盖 10 大官方预设厂商。

---

## [0.1.3] - 2026-09-03

### 新增特性 (Added)
- **新增 Anthropic Claude 厂商预设**：
  - 正式支持 Anthropic Claude，通过 OpenAI 兼容接口接入（`https://api.anthropic.com/v1`）。
  - 预设 `claude-sonnet-4-6`（默认，1M 上下文、支持推理与工具）与 `claude-opus-4-6`（1M 上下文、支持推理与工具）。
  - 通过 `ANTHROPIC_API_KEY` / `ANTHROPIC_BASE_URL` 配置。
- **新增 Gemini 3.8 Flash 预设**：
  - 新增 `gemini-3.8-flash` 并设为 Google Gemini 默认模型（1M 上下文、支持推理与工具）。
- **新增通义千问 qwen3.7-max 预设**：
  - Qwen / DashScope 预设模型列表新增 `qwen3.7-max`（1M 上下文、支持推理与工具）。
- **系统设计文档**：
  - 发布 `DESIGN.md` 与 `DESIGN.zh-CN.md`，包含完整架构图、厂商预设矩阵与组件规范。

### 体验优化 (Changed)
- **Google Gemini 预设精简**：
  - 移除已过时的 `gemini-3.5-flash` 与 `gemini-3.5-flash-lite` 预设。当前预设列表：`gemini-3.8-flash`、`gemini-3.7-flash`、`gemini-3.6-flash`、`gemini-3.1-pro-preview`。
  - 默认 Gemini 模型由 `gemini-3.7-flash` 升级为 `gemini-3.8-flash`。

---

## [0.1.2] - 2026-08-28

### 新增特性 (Added)
- **Token 消耗与 Prompt Cache（KV Cache）命中率统计体系 (`/usage` 与 `/stats`)**：
  - 深度支持主流大模型服务端 KV Cache / Prompt Cache 命中指标实时采集（适配 OpenAI `prompt_tokens_details.cached_tokens`、DeepSeek `prompt_cache_hit_tokens` 等）。
  - 单轮生成低侵入式极简纯文本指标展示（如 `[1.4s | in: 1,200 (cached: 1,000, 83.3%) | out: 300]`），实时呈现耗时、输入 Token、缓存命中 Token 与命中率、输出/思考 Token。
  - 新增专用指令 `/usage`：展示当前会话详细 Token 账单结构、缓存命中利用率与节省统计。
  - 新增专用指令 `/stats`：展示会话全景活动诊断（交互时长、轮次、工具调用成功率矩阵与 Token 汇总）。
- **退出总结 UI 重构 (Redesigned Exit Summary UI)**：
  - 退出程序（`/exit` 或 `/quit`）时，采用与顶部标题栏一致的青色 `QINGMEI` 点阵文字图标与版本号 `v0.1.1`。
  - 结构化分行清晰排版：按 `Duration:`, `Turns:`, `Input:`, `Output:`, `Total:` 清晰列出会话总量。
  - 严格保持无 Emoji 的纯文字极简设计，空会话（0 Token 请求）保持静默不污染终端。
- **扩展 GLM、Grok 与通义千问 (Qwen) 官方预设模型体系**：
  - **GLM / 智谱 AI (`glm`)**：预设 `GLM-5.3-Flash`（默认，支持思考与工具）、`GLM-5.3`、`GLM-5.2`（全量 1M 上下文）。
  - **Grok / xAI (`grok`)**：预设 `grok-4.6`（默认，支持思考与工具）、`grok-4.5`（支持思考与工具）、`grok-4.3`（全量 1M 上下文）。
  - **Qwen / DashScope 通义千问 (`qwen`)**：预设 `qwen3.8-max`（默认，支持思考与工具）、`qwen3.8-flash`（支持思考与工具）、`qwen3.7-plus`、`qwen3.7-flash`（全量 1M 上下文）。

---

## [0.1.1] - 2026-08-28

### 新增特性 (Added)
- **视口历史内容滚动浏览**：
  - `Shift + Up` / `Shift + Down`：平滑上下滚动浏览终端主视口对话历史。
  - 滚动至历史区域时，视口底部显示清晰的高亮指示徽章 (`▲ Scrolled back N lines [X-Y/Total] (Shift+Down to return)`)。
- **生成中断与停止回答**：
  - 在模型思考与流式回答生成过程中，按 `Esc` 或 `Ctrl+C` 可随时安全终止生成，不退出 CLI。
- **悬浮模态框与会话快照批量删除**：
  - 全新居中悬浮半透明覆盖层（Overlay Modal），提供更好的确认与多选体验。
  - `/delete` 会话快照批量删除支持（支持多选模态框、ID/前缀/后缀匹配以及 `/delete all`）。
- **运行时元认知与模型信息注入**：
  - 将当前 Provider、当前模型详情与已配置可选模型列表注入 System Prompt，禁止盲目扫描工作区代码查找 CLI 模型配置。

### 变更优化 (Changed)
- **快捷键职责清晰划分**：
  - `Up` / `Down` 方向键严格专属用于输入舱的历史命令回溯与候选项切换。
  - 退出程序严格限定为通过指令 `/exit`（或 `/quit`）执行，避免 `Ctrl+C` / `Ctrl+D` 误触退出。
- **API Key 持久化与测试沙箱隔离**：
  - 单元测试全面使用临时沙箱隔离，杜绝测试数据覆盖 `~/.qingmei/config.json` 真实密钥的问题。
  - 确保文件配置与环境变量的即时同步。

### 缺陷修复 (Fixed)
- **终端缩放残影与异常字符消除**：
  - 追加 `\x1b[J` 清屏指令并在窗口尺寸变化（`resize`）时清空屏幕缓冲区，彻底解决终端缩小时底部状态栏重复显示的问题。
  - 移除鼠标移动追踪转义码，杜绝输入舱自动录入 `34;61;30M...` 等坐标碎片。
- **LLM 流式结束事件与消息清洗**：
  - 补全 `LLMClient.chatStream` 流式末尾的 `done` 事件分发，确保工具调用结果与回答稳定写入视口。
  - 清洗空 Assistant 消息，杜绝 `400 Bad Request` 异常。

---

## [0.1.0] - 2026-08-22

### 新增特性 (Added)
- **多会话并发执行与切换引擎 (`MultiSessionPool`)**：
  - 单 Workspace 下支持多个平铺平行会话，各会话内存状态完全隔离。
  - 支持后台非阻塞异步执行：后台会话执行复杂任务的同时，可无缝切入前台会话进行对话与交互。
  - 每个会话独享独立的上下文管理器、终端历史缓冲区、未提交草稿与 `AbortController` 任务中断信号。
  - 输入框为空时按 `Tab` 键可一键快速轮巡切换活动会话。
- **顶层全单词直接指令集 (Zero Short-Flags)**：
  - `/new [name]`：新建并切入新会话。
  - `/switch [id]`：切换活动会话（无参调用时弹出居中选择模态框）。
  - `/sessions`：查看当前内存中所有活跃会话及磁盘存档快照。
  - `/rename [name]`：重命名当前活动会话。
  - `/close [id]`：关闭并释放指定会话内存（自动安全平跳至相邻会话）。
  - `/save [name]`：保存当前会话快照至 `~/.qingmei/sessions/<ws-hash>/`。
  - `/resume [id]`：从磁盘恢复/唤醒历史会话。
  - `/delete [id]`：从磁盘删除指定会话快照（支持 ID、名称、前缀、后缀及 `/delete all`）。
  - `/export [id]`：导出会话对话记录为 Markdown 报告。
- **自适应双层状态栏**：
  - **Line 1 (指标栏)**：Token 实时使用量 (`[1.8k/1M (<0.1%)]`)、运行模式 `[interactive]`、模型 `[gemini-3.7-flash]`、`[1M]` 规格徽章、推理强度 `[high]` 与未信任警告。
  - **Line 2 (会话栏 + 路径)**：智能适配三种宽度模式：
    - *标准模式 (1~4 个会话)*：`[#1 (running)] [#2]* [#3] | ~/path`
    - *紧凑模式 (4~6 个会话)*：`[#1 (running)] [#2] [#3] [#4]* [#5] | ~/path`
    - *超宽折叠聚合模式 (>6 个会话或窄屏)*：`#5* [running] (8 sessions: 2 running, 6 ready) | ~/path`
- **API Key 动态管理与智能降级 (`/key` 与 `/model`)**：
  - 独立 `/key` 密钥管理中心：支持查看所有已支持厂商的脱敏 Key（如 `sk-****3f9a`）、轻量连通性探活与错误诊断排查建议。
  - 参数化快速更新（`/key deepseek sk-xxxx`）与一键删除解绑（`/key rm deepseek`）。
  - **运行时客户端热重载**：修改当前活动厂商的 Key 时，即刻热重载 `LLMClient`，无需重启进程，且 100% 保持会话上下文与历史记忆。
  - **`/model` 流程就地管理**：在选择已配置厂商时，支持直接选择模型、修改 Key 或删除 Key。
  - **删除 Key 智能降级**：删除当前活动厂商的 Key 时，自动探测并引导平滑切换至其他已配置厂商模型。
- **扩展 Google Gemini 预设模型库**：
  - 完整预设并支持 `gemini-3.5-flash`、`gemini-3.5-flash-lite`、`gemini-3.6-flash`、`gemini-3.7-flash` 与 `gemini-3.1-pro-preview`（全量 1M+ 上下文）。
- **新增 OpenAI GPT-5.x 官方预设模型**：
  - 正式开放 OpenAI 厂商，预设 `gpt-5.6-sol`、`gpt-5.6-terra`、`gpt-5.6-luna`、`gpt-5.5`（全量 1M 上下文、支持推理与工具）与 `gpt-5.4-mini`（1M 上下文、支持工具）。
- **退出拦截守卫 (Exit Guard)**：
  - 输入 `/quit` 或 `/exit` 时，若检测到后台仍有 `[running]` 或 `[waiting]` 状态的会话，主动弹出居中警告模态框，防止误关闭未完成任务。

### 体验优化 (Changed)
- **纯文字极简 UI 重构 (Zero Icons)**：
  - 全界面 100% 剔除所有 Emoji 与装饰性图标，统一采用高密度纯文字状态徽章 (`[running]`, `[ready]`, `[waiting]`, `[done]`, `[error]`)。
- **纯粹视口清屏 (`/clear`)**：
  - `/clear` 回归纯粹清屏职责：仅清空终端视觉历史，**完整保留当前会话的上下文记忆与 Token 状态**。
- **输入流单管道归一化**：
  - 重构 `TuiPrompt` 底层输入流水线，彻底消除中文输入法中英切换与剪贴板粘贴导致的字符重复输入问题。

---

## [0.0.1] - 2026-08-21

### 新增特性 (Added)
- **青袂 (Qingmei CLI) 首次开源发布**。
- **自主 ReAct Agent 推理引擎**：
  - 多步工具调用与思维链 (Thinking/Reasoning) 实时流式解析。
  - 推理强度分级控制：`off`, `low`, `medium`, `high`。
  - 内置死循环检测与自我纠错机制。
- **全屏边框一体式 TUI**：
  - 全屏铺满终端宽高，外框舒适留白，顶部呈现 ASCII 字符画标题。
  - 平滑滚动历史视口（支持鼠标滚轮与键盘翻页，无冗余滚动条）。
  - 悬浮式斜杠指令补全浮层（零布局挤压）。
- **4 级安全防御模式**：
  - `[interactive]`：读工具自动放行，写/执行工具需人工确认。
  - `[auto]`：全自主执行模式。
  - `[readonly]`：严格只读分析模式，物理拦截写文件与命令执行。
  - `[chat]`：纯对话模式，移除全部 Tool Schema，零 Token 开销极速响应。
- **工作区信任与路径沙箱**：
  - 首次打开未信任工作区时主动拦截引导。
  - 路径沙箱防逃逸机制，物理拦截穿越工作区根目录的写操作。
- **Model Context Protocol (MCP) 深度集成**：
  - 原生支持基于 `stdio` 进程沙箱与 `sse` 远程端点的 MCP 协议工具。
  - 自动命名空间隔离 (`mcp__<server>__<tool>`)。
- **Skill 技能扩展体系**：
  - 标准 `SKILL.md` 解析器与全局 `~/.qingmei/skills/` 技能仓库。
- **1M+ 超大上下文感知**：
  - DeepSeek 与 Google Gemini 官方预设模型深度适配。
- **零工作区污染**：
  - 100% 配置文件、会话快照与缓存数据集中存放于全局 `~/.qingmei/`。
