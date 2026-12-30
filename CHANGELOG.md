# Changelog

<p align="center">
  <b>English</b> | <a href="CHANGELOG.zh-CN.md">简体中文</a>
</p>

---

All notable changes to **Qingmei (青袂) CLI** will be documented in this file.

The format is based on [Keep a Changelog](https://keepachangelog.com/en/1.0.0/),
and this project adheres to [Semantic Versioning](https://semver.org/spec/v2.0.0.html).

---

## [0.1.8] - 2026-12-30

### Added
- **Global & Hierarchical Project `AGENTS.md` Support (`src/core/context/instructions.ts`)**:
  - Added global instruction discovery under `<QINGMEI_HOME>` (`~/.qingmei/`) with exclusive precedence (`AGENTS.override.md` > `AGENTS.md` > `agents.md` > `AGENTS.markdown` > legacy `QINGMEI.md`).
  - Added hierarchical project `AGENTS.md` / `AGENTS.override.md` discovery from the nearest Git root (clone directory or worktree file) down to `cwd`, with closer files taking precedence.
  - Added `dev:ino` + canonical path deduplication (safe on symlinks, hardlinks, and case-insensitive filesystems), non-regular file resilience, and a shared 64 KiB UTF-8-safe byte budget.
  - Exposed `ContextManager.getLoadedInstructions()` and `QingmeiAgent.getLoadedInstructions()` APIs along with unit test coverage (`test/unit/instructions.test.ts`).

### Changed & Fixed
- **Opt-In Global Instructions (No Auto-Generation)**:
  - Removed automatic creation of default `~/.qingmei/QINGMEI.md` in `ensureQingmeiEnvironment()`. Both global `AGENTS.md` and `QINGMEI.md` are now strictly opt-in, and E2E tests `P2-1` and `P3-6` were updated accordingly.
- **README Table Formatting**:
  - Escaped pipe characters in README slash command tables for clean Markdown rendering.

---

## [0.1.7] - 2026-12-30

### Added
- **Workspace-Jailed Local Automated E2E Suite (`npm run test:e2e`)**:
  - Added `scripts/e2e/run.mjs`, `scripts/e2e/mock_llm.mjs`, and `scripts/e2e/pty_driver.py` with zero new npm dependencies.
  - Enforced 4 hard containment layers: workspace-only `.e2e-tmp/` temp root, full environment jailing (`HOME`, `QINGMEI_HOME`, `TMPDIR`, `XDG_*`, `GIT_CONFIG_GLOBAL`, npm cache/logs), macOS `sandbox-exec` kernel write jail, and pre/post host `~/.qingmei` integrity verification.
  - Covers `npm pack` tarball whitelist audit, CLI subcommands, Headless/CI mode (`-p`, `--json`, piped stdin, `429` retry), security red lines (path traversal, symlink escape, catastrophic shell block, SSRF), built-in tools & CRLF preservation, interactive PTY Diff/Undo, multi-session switching, and `v0.1.6` session resilience (`byInode` rename rebind, worktree isolation, `SIGTERM` crash recovery & startup resume notice).
- **CLI `thinkingEffort` Config Support**:
  - Added `thinkingEffort` (`off | low | medium | high`) with validation to `qingmei config set` and `qingmei config get`.
- **Standard `GIT_CEILING_DIRECTORIES` Support**:
  - Updated `resolveWorkspaceRoot()` in `src/core/session/workspace_index.ts` to stop upward `.git` traversal at `GIT_CEILING_DIRECTORIES` boundaries.

### Changed & Fixed
- **Completed Dynamic `QINGMEI_HOME` Path Resolution & Atomic MCP Writes**:
  - Replaced remaining static `CONFIG_PATH`, `MCP_CONFIG_PATH`, and `QINGMEI_HOME` references in `src/cli/commands/config.ts`, `src/cli/commands/mcp.ts`, and `src/mcp/manager.ts` with dynamic `getConfigPath()`, `getMcpConfigPath()`, and `getQingmeiHome()`.
  - Updated `MCPManager.saveConfig()` to write `mcp.json` atomically via `atomicWriteFileSync`.
- **Global Unit Test Home Isolation**:
  - Added `test/setup.ts` (registered in `vitest.config.ts`) to isolate `QINGMEI_HOME` per Vitest worker and clean it up in `afterAll`, preventing `npm test` from writing to the host `~/.qingmei/sessions/`.
  - Added `afterAll` temp directory cleanup in `test/unit/multi_session_pool.test.ts` and regression unit tests for dynamic MCP/config paths, `thinkingEffort`, and `GIT_CEILING_DIRECTORIES`.
- **Slimmer npm Package**:
  - Excluded `DESIGN.md` and `DESIGN.zh-CN.md` from the npm package `files` whitelist (retained in GitHub) and bumped CLI version to `0.1.7`.

---

## [0.1.6] - 2026-12-29

### Added
- **Resilient Workspace Session Index & Lossless Legacy Adoption**:
  - Added `src/core/session/workspace_index.ts` managing `<QINGMEI_HOME>/sessions/workspaces.json` with dual-hash `byPath` and `byInode` (`bigint` stat) indexes for O(1) lookup and automatic same-filesystem move/rename rebinding.
  - Added triple anti-false-positive guards for inode auto-rebind (old path must be gone, `birthtimeMs` consistency within 1000ms, and non-conflicting zero-subprocess `.git/config` `origin` fingerprint) while safely skipping `dev=0`/`ino=0` virtual filesystems.
  - Enforced strict per-copy isolation across separate Git clones and worktrees (resolving copy root via the nearest `.git` directory or worktree pointer file) while unifying root and subdirectories within the same copy.
  - Implemented one-time read-only legacy adoption: existing `<16-char-hash>` directories and `sess_*.json` files are indexed in-place without renaming or rewriting, preserving root/subdir collision entries and enabling 100% lossless rollback.
- **REPL Cross-Workspace & Orphan Management Commands**:
  - Extended `/resume` with `--all` (`/resume --all`) to browse and resume snapshots across all workspaces, prioritizing missing-path orphans with `[missing]` badges and displaying source path notices when migrated.
  - Added `/sessions relink` to interactively merge another/orphan workspace's snapshots into the current workspace (preserving newer duplicates on same-ID conflict) and clean up the old index entry.
  - Added `/sessions prune` using a mandatory multiselect modal showing full original paths plus a confirmation modal to safely remove deleted-workspace sessions without accidentally deleting unmounted external drives.
- **Unified Dynamic `QINGMEI_HOME` Path Resolution**:
  - Added `getSessionsDir()`, `getSkillsDir()`, `getExportDir()`, and `getGlobalInstructionsPath()` in `src/config/defaults.ts` and updated `ensureQingmeiEnvironment()` and session storage/export paths so `QINGMEI_HOME` overrides apply consistently (including optional local storage via `QINGMEI_HOME=./.qingmei`).
- **Interruption Checkpoints, Crash Exit Guards & Recovery Hint**:
  - Added optional `lastState?: 'idle' | 'running' | 'interrupted' | 'error'` to `SessionSnapshot` and `SessionManager` (100% backwards compatible).
  - Added Step-level atomic checkpoints in `SessionInstance.run()` (saving `'running'` after user input and after each completed ReAct tool batch, `'idle'` on completion, and closing dangling `tool_calls` before saving `'interrupted'` / `'error'` on cancel or failure).
  - Added `MultiSessionPool.saveAllNonEmptySessions()` and REPL process exit guards (`SIGTERM`, `SIGHUP`, `uncaughtException`) to persist all non-empty active and background sessions and restore terminal raw mode / cursor visibility on abnormal termination; `/exit` now also saves all non-empty sessions.
  - Added lightweight `getLatestSessionSnapshot()` / `findRecentInterruptedSnapshot()` and a non-invasive startup notice in `repl.ts` when the latest workspace snapshot ended as `'running'` or `'interrupted'` within 24 hours.

### Changed & Fixed
- **Disk I/O & Caching Optimizations**:
  - Moved `resolutionCache` lookup ahead of `resolveWorkspaceRoot(cwd)` to skip redundant `realpathSync` calls and upward `.git` traversals on cache hits.
  - Added a single-slot `mtimeMs`-validated `parsedIndexCache` for read-only index queries while keeping `{ bypassCache: true }` read-modify-write safety inside `mutateWorkspaceIndex`.
  - Added negative caching for existing unregistered directories on read-only lookups to eliminate repeated cache-miss scans.
  - Eliminated duplicate snapshot reads/parses in `loadSessionSnapshot` (alias fallback) and `handleResumeSession` (interactive selection and direct-ID lookup).
  - Eliminated N+1 `workspaces.json` reads in `pruneWorkspacesByIds` and duplicate `resolveWorkspace` calls in `relinkWorkspaceSessions`.
  - Skipped auto-save on empty sessions (`messages.length === 0`) during `closeSession()` and `/exit` to keep lazy workspace registration intact (explicit `/save` remains unchanged).
- **Docs & Tests**:
  - Synced `DESIGN.md`, `DESIGN.zh-CN.md`, `README.md`, and `README.zh-CN.md` with the resilient workspace storage layout and new slash commands; bumped CLI version to `0.1.6`.

---

## [0.1.5] - 2026-12-17

### Added
- **Interactive Diff Preview Modal & `/undo` File Rollback**:
  - Added `src/core/diff.ts` and `src/core/undo.ts`: in `[interactive]` mode, `edit_file` and `write_file` open a centered scrollable `diff_confirm` modal (`Up/Down`/`PageUp/PageDown`) showing line numbers, surrounding context, and colorized additions/deletions before applying changes.
  - Added per-session `FileChangeTracker` undo stack and `/undo`, `/undo <n>`, `/undo list` slash commands to restore modified files or remove newly created files.
- **LLM-Driven Smart Compaction**:
  - Added `compactDialogueHistoryWithLLM` for auto-checkpoint and `/compact` summarization (runs with `thinkingEffort: 'off'` and automatically falls back to heuristic extraction on error); upgraded `/compact` with a live spinner and `[Smart LLM]` / `[Heuristic fallback]` indicator.
- **Token Cost Estimation & Prompt Cache Savings**:
  - Added `src/core/stats/pricing.ts` covering all 10 official providers, accumulating per-turn estimated cost and cache savings across model switches and surfacing them in per-turn summaries, `/usage`, `/stats`, and the exit summary card.
- **Expanded & Hardened Built-in Coding Toolset**:
  - Added `edit_file` (exact unique replacement, `replaceAll`, CRLF preservation, compact diff preview), `grep_search` (literal/regex, `glob` filter, `contextLines`, skips `node_modules`/`.git`/binary files), and `find_files` (glob & substring search).
  - Hardened `read_file` (binary detection, 5MB cap, 64KB line-boundary truncation), `list_dir` (recursive `maxDepth` 1-5), and `run_command` (`AbortSignal` subprocess cancellation, timeout reporting, UTF-8 byte-safe truncation).
- **Headless / CI Automation Mode**:
  - Added root CLI flags `-p/--prompt <text>`, `--json`, `--mode`, `--model`, `--provider`, and `--effort` with piped stdin support and structured JSON output.
- **Per-File Concurrent Write Lock & Atomic Persistence**:
  - Added canonical per-file async mutex locking in `ToolDispatcher` to serialize concurrent multi-session mutations targeting the same file.
  - Added `atomicWriteFileSync` (temp file + `fs.renameSync`) for crash-safe persistence of `config.json`, session snapshots, and Markdown exports.

### Security
- **Anti-Symlink Escape Path Sandboxing**: Upgraded `isPathContained` and `isWorkspaceTrusted` to resolve canonical real paths via `resolveCanonicalPath`, blocking symlink escape attacks.
- **Shell Command Risk Guard & Granular Approvals**: Added `assessShellCommandRisk` to hard-block catastrophic commands (`rm -rf /`, fork bombs, `mkfs`, `dd of=/dev/...`) across all modes, prevent high-risk commands (`sudo`, `curl | bash`, `git push --force`, etc.) from bypassing confirmation, and support prefix-level approvals (`approveCommandPrefix`).
- **`fetch_url` SSRF Protection**: Restricted to `http:`/`https:`, blocked loopback/private/link-local/cloud-metadata hosts and DNS resolutions, and added per-hop redirect validation (max 3 hops).
- **MCP Least-Privilege & Credential Permissions**: Honored MCP `annotations.readOnlyHint` / `destructiveHint`, defaulted unknown external MCP tools to `mutating`, and enforced `0o600` permissions on `~/.qingmei/config.json`.

### Changed & Fixed
- **ReAct Engine & Prompt Cache Stability**:
  - Added concurrent execution for batches of read-only (`safe`) tool calls, adaptive repetitive loop detection, and graceful tool-less `maxSteps` wrap-up summaries.
  - Switched auto-compaction to cache-friendly Checkpoint compaction (keeping prefixes immutable below threshold), fixed tool-call boundary splitting to prevent orphaned `role: 'tool'` messages, and fixed `args.path` extraction in structured memory.
- **`LLMClient` Protocol Resilience & Fixes**:
  - Added exponential backoff retries for `429`/`5xx`/network errors (abortable via `AbortSignal`) and automatic parameter degradation (`stream_options`, `reasoning_effort`, `thinking_config`, `temperature`).
  - Fixed `supportsTools` inference for modern reasoning models and fixed `chat()` dropping `toolCalls`.
- **Modularization & Consistency**:
  - Modularized `src/cli/ui/prompt.ts` (1,587 lines) into `layout.ts`, `suggestions.ts`, `modals.ts`, `viewport_renderer.ts`, and a slim coordinator `prompt.ts` (100% backward-compatible exports).
  - Extracted `src/cli/commands/slash_router.ts` and `src/cli/ui/terminal.ts` from `src/cli/repl.ts`; aligned default export path to `~/.qingmei/export/` with zero-emoji Markdown headings; synced CLI `--version` to `0.1.5`.

---

## [0.1.4] - 2026-12-17

### Added
- **New Official Providers (Moonshot / Kimi, MiniMax, Tencent Hunyuan)**:
  - **Moonshot / Kimi (`moonshot`)**: Presets `kimi-k3.1-pro` (default), `kimi-k3.1-pro-highspeed`, and `kimi-k3` (1M context, tools + reasoning). Configure via `MOONSHOT_API_KEY` / `MOONSHOT_BASE_URL`.
  - **MiniMax (`minimax`)**: Presets `MiniMax-M4` (default) and `MiniMax-M4-Highspeed` (1M context, tools + reasoning). Configure via `MINIMAX_API_KEY` / `MINIMAX_BASE_URL`.
  - **Hunyuan / Tencent HY (`hunyuan`)**: Presets `hy4` (default) and `hy4-flash` (1M context, tools + reasoning) via TokenHub (`https://tokenhub.tencentmaas.com/v1`). Configure via `HUNYUAN_API_KEY` / `HUNYUAN_BASE_URL`.

### Changed
- **Comprehensive Model Preset Refresh Across All Providers**:
  - **DeepSeek (`deepseek`)**: Switched default model to `deepseek-flash` alongside `deepseek-v4-pro` (1M context, tools + reasoning).
  - **Google Gemini (`gemini`)**: Upgraded to Gemini 4 lineup — `gemini-4-neon` (default), `gemini-4-carbon`, and `gemini-4-hydrogen` (removed legacy 3.x presets).
  - **OpenAI (`openai`)**: Upgraded to GPT-6.3 / 6.2 lineup — `gpt-6.3-astra` (default), `gpt-6.2-astra`, and `gpt-6.2-sol` (removed legacy 5.x presets).
  - **Anthropic Claude (`anthropic`)**: Upgraded to Claude 5 lineup — `claude-sonnet-5-5` (default), `claude-opus-5-5`, `claude-fable-5-2`, and `claude-haiku-5-5` (removed legacy 4.6 presets).
  - **GLM / Zhipu AI (`glm`)**: Upgraded to GLM-5 lineup — `GLM-5.4` (default), `GLM-5.3-Flash`, `GLM-5.3`, and `GLM-5` (removed `GLM-5.2`).
  - **Grok / xAI (`grok`)**: Added `grok-4.7` (default) alongside `grok-4.6`, `grok-4.5` (500k context, tools + reasoning), and `grok-4.3` (1M context).
  - **Qwen / DashScope (`qwen`)**: Added `qwen4-max` as default alongside `qwen3.8-max`, `qwen3.8-flash`, `qwen3.7-max`, `qwen3.7-plus`, and `qwen3.7-flash`.
- **Dynamic Metadata Inference & Connection Probe**:
  - Updated `parseModelMetadataFromId` and `probeConnection` defaults in `LLMClient` to accurately infer context windows and reasoning support for all newly added provider families.

---

## [0.1.3] - 2026-09-03

### Added
- **Anthropic Claude Provider (New)**:
  - Official support for Anthropic Claude via OpenAI-compatible endpoint (`https://api.anthropic.com/v1`).
  - Presets: `claude-sonnet-4-6` (default, 1M context, tools + reasoning) and `claude-opus-4-6` (1M context, tools + reasoning).
  - Configure via `ANTHROPIC_API_KEY` / `ANTHROPIC_BASE_URL`.
- **Gemini 3.8 Flash Preset**:
  - Added `gemini-3.8-flash` as the new default Google Gemini model (1M context, tools + reasoning).
- **Qwen 3.7 Max Preset**:
  - Added `qwen3.7-max` (1M context, tools + reasoning) to the Qwen / DashScope preset lineup.
- **System Design Documents**:
  - Published `DESIGN.md` and `DESIGN.zh-CN.md` with full architecture diagrams, provider matrix, and component specifications.

### Changed
- **Google Gemini Preset Cleanup**:
  - Removed deprecated `gemini-3.5-flash` and `gemini-3.5-flash-lite` presets. Active preset lineup: `gemini-3.8-flash`, `gemini-3.7-flash`, `gemini-3.6-flash`, `gemini-3.1-pro-preview`.
  - Updated default Gemini model from `gemini-3.7-flash` to `gemini-3.8-flash`.

---

## [0.1.2] - 2026-08-28

### Added
- **LLM Prompt Cache Hit Rate & Token Usage Tracker (`/usage` & `/stats`)**:
  - Integrated real-time server-side KV Cache / Prompt Cache metrics collection across major providers (OpenAI `prompt_tokens_details.cached_tokens`, DeepSeek `prompt_cache_hit_tokens`, Anthropic / Gemini).
  - Low-intrusion per-turn text metrics displayed beneath assistant replies (e.g. `[1.4s | in: 1,200 (cached: 1,000, 83.3%) | out: 300]`).
  - `/usage`: Dedicated command to view session token consumption, cache hit rate percentage, and savings breakdown.
  - `/stats`: Comprehensive session activity diagnostics, interaction duration, turns, and tool invocation success/failure matrix.
- **Redesigned Multi-Line Exit Summary UI**:
  - Replaced single-line termination output with a structured multi-line card featuring the cyan `QINGMEI` block wordmark logo, version badge, and aligned field statistics (`Duration:`, `Turns:`, `Input:`, `Output:`, `Total:`).
  - Zero-emoji, pure text design with automatic silence on empty (0 request) sessions.
- **Official Model Presets for GLM, Grok, and Qwen**:
  - **GLM / Zhipu AI (`glm`)**: Added presets for `GLM-5.3-Flash` (default, tools + reasoning), `GLM-5.3`, and `GLM-5.2` (all 1M context).
  - **Grok / xAI (`grok`)**: Added presets for `grok-4.6` (default, tools + reasoning), `grok-4.5` (tools + reasoning), and `grok-4.3` (all 1M context).
  - **Qwen / DashScope (`qwen`)**: Added presets for `qwen3.8-max` (default, tools + reasoning), `qwen3.8-flash` (tools + reasoning), `qwen3.7-plus`, and `qwen3.7-flash` (all 1M context).

---

## [0.1.1] - 2026-08-28

### Added
- **Dedicated Viewport History Scrolling**:
  - `Shift + Up` / `Shift + Down`: Smoothly scroll through dialogue history in the main TUI viewport.
  - Visible scroll indicator badge rendered at the bottom of the viewport showing line count and return hint (`▲ Scrolled back N lines [X-Y/Total] (Shift+Down to return)`).
- **Generation Interrupt & Abort**:
  - Press `Esc` or `Ctrl+C` at any time during active stream generation to safely stop the LLM response without exiting the CLI.
- **Floating Modal Overlays & Batch Deletion**:
  - Centered floating overlays for confirmation and multi-selection dialogs.
  - Multi-session batch deletion support with `/delete` (interactive modal selection, ID/prefix/suffix matching, and `/delete all`).
- **Runtime Metadata Context Injection**:
  - Injected active provider, active model, context window, and model catalog directly into the system prompt to eliminate redundant workspace scans when querying runtime status.

### Changed
- **Navigation & Hotkey Clarification**:
  - `Up` / `Down` arrow keys are strictly dedicated to input box command history and dropdown autocomplete navigation.
  - Exiting the CLI is now strictly performed via `/exit` (or `/quit`), removing accidental termination from `Ctrl+C` / `Ctrl+D`.
- **API Key Persistence & Isolation**:
  - Isolated test environments to prevent overwriting user configuration files in `~/.qingmei/config.json`.
  - Immediate synchronization between file configuration and active environment variables.

### Fixed
- **Terminal Resize & Display Artifacts**:
  - Added screen erasure sequence `\x1b[J` to prevent residual duplicate status bar lines when resizing the terminal window.
  - Cleaned up mouse motion tracking sequences to eliminate random character injection (`34;61;30M...`) in the prompt input dock.
- **LLM Stream Done Event & Message Sanitization**:
  - Added `done` event emission in `LLMClient.chatStream` to ensure tool call results and assistant replies are accurately persisted in conversation history.
  - Sanitized empty assistant messages to prevent `400 Bad Request` API errors.

---

## [0.1.0] - 2026-08-22

### Added
- **Multi-Session Concurrency Engine (`MultiSessionPool`)**:
  - Support multiple flat, in-memory parallel sessions under a single workspace.
  - Non-blocking background task execution: run intensive tasks in background sessions while seamlessly interacting with foreground sessions.
  - Independent context managers, visual history buffers, draft buffers, and `AbortController` cancellation signals per session.
  - Press `Tab` on empty input to quickly cycle through open sessions.
- **Top-Level Direct Commands (Zero Short-Flags)**:
  - `/new [name]`: Create and switch to a new session.
  - `/switch [id]`: Switch active session (interactive selector modal when called without arguments).
  - `/sessions`: List all active in-memory sessions and saved workspace snapshots on disk.
  - `/rename [name]`: Rename the active session.
  - `/close [id]`: Close and release session memory (auto-fallback to adjacent session).
  - `/save [name]`: Persist active session snapshot to `~/.qingmei/sessions/<ws-hash>/`.
  - `/resume [id]`: Restore and wake saved session snapshot into active memory.
  - `/delete [id]`: Delete saved snapshot file (supports ID, name, prefix, suffix, and `/delete all`).
  - `/export [id]`: Export session conversation to Markdown report.
- **Adaptive Dual-Line Status Bar**:
  - **Line 1 (Metrics)**: Token usage (`[1.8k/1M (<0.1%)]`), security mode `[interactive]`, active model `[gemini-3.7-flash]`, `[1M]` badge, and reasoning effort `[high]`.
  - **Line 2 (Adaptive Sessions + Path)**: Dynamically scales across 3 layouts:
    - *Standard Mode (1~4 sessions)*: `[#1 (running)] [#2]* [#3] | ~/path`
    - *Compact Mode (4~6 sessions)*: `[#1 (running)] [#2] [#3] [#4]* [#5] | ~/path`
    - *Ultra-Wide Collapsed Mode (>6 sessions or narrow width)*: `#5* [running] (8 sessions: 2 running, 6 ready) | ~/path`
- **API Key Management & Smart Fallback (`/key` & `/model`)**:
  - Dedicated `/key` management center with masked key previews (`sk-****3f9a`), connectivity probes, and error diagnosis.
  - Parameterized updates (`/key deepseek sk-xxxx`) and direct removals (`/key rm deepseek`).
  - **Runtime Client Hot-Reloading**: update active provider keys without process restarts or losing context history.
  - **In-Flow Management in `/model`**: easily update or unbind credentials directly when selecting configured providers.
  - **Smart Post-Remove Fallback**: guided auto-switch to alternative configured providers when the active key is removed.
- **Expanded Google Gemini Model Presets**:
  - Added official presets for `gemini-3.5-flash`, `gemini-3.5-flash-lite`, `gemini-3.6-flash`, `gemini-3.7-flash`, and `gemini-3.1-pro-preview` (all supporting 1M+ context window).
- **Curated OpenAI GPT-5.x Model Presets**:
  - Enabled OpenAI provider with presets for `gpt-5.6-sol`, `gpt-5.6-terra`, `gpt-5.6-luna`, `gpt-5.5` (1M context, tools + reasoning), and `gpt-5.4-mini` (1M context, tools).
- **Exit Guard**:
  - Intercepts `/quit` and `/exit` if background sessions are still active (`[running]` or `[waiting]`), prompting a confirmation warning before force termination.

### Changed
- **Zero Icons UI Redesign**:
  - 100% removed all Emojis and decorative symbols across the entire UI in favor of high-density pure text status badges (`[running]`, `[ready]`, `[waiting]`, `[done]`, `[error]`).
- **Pure Viewport `/clear`**:
  - Reformed `/clear` to clear only the screen viewport while preserving current session conversation memory, token accounting, and context state.
- **Input Pipeline Deduplication**:
  - Single-stream architecture in `TuiPrompt` unifying terminal raw mode, Chinese IME composition commits, and bracketed paste handling without duplication.

---

## [0.0.1] - 2026-08-21

### Added
- **Initial Open Source Release of Qingmei CLI**.
- **Autonomous ReAct Agent Engine**:
  - Multi-step tool use loop with streaming reasoning / thinking tokens.
  - Configurable reasoning effort: `off`, `low`, `medium`, `high`.
  - Built-in loop detection and auto-recovery.
- **Integrated Boxed TUI**:
  - Full-screen terminal layout with comfortable padding and ASCII title art.
  - Smooth operation history viewport with mouse wheel and keyboard scrolling (zero scrollbars).
  - Floating slash command suggestion overlay with fuzzy matching.
- **4-Tier Security Spectrum**:
  - `[interactive]`: Read-only tools execute automatically; write/shell tools require confirmation.
  - `[auto]`: Fully autonomous execution with zero confirmation prompts.
  - `[readonly]`: Strictly read-only analysis; file modifications and command executions are blocked.
  - `[chat]`: Pure conversation mode with zero tool schemas and ultra-low token latency.
- **Workspace Trust & Sandboxing**:
  - Interactive trust prompt on opening unfamiliar repositories.
  - Path containment sandboxing blocking filesystem traversal outside the workspace root.
- **Model Context Protocol (MCP)**:
  - Native stdio process sandboxing and remote SSE transport integration.
  - Automatic namespace isolation (`mcp__<server>__<tool>`).
- **Skill Extension Engine**:
  - Standard `SKILL.md` parser with global registry in `~/.qingmei/skills/`.
- **1M+ Context Awareness**:
  - Curated presets for DeepSeek (`deepseek-v4-flash`, `deepseek-v4-pro`) and Google Gemini (`gemini-3.7-flash`, `gemini-3.5-flash-lite`, `gemini-3.1-pro-preview`).
- **Zero Workspace Pollution**:
  - 100% configuration, session snapshots, and cache isolated under global `~/.qingmei/`.
