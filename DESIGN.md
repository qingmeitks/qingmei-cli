# Qingmei (青袂) - System Architecture & Design Document

<p align="center">
  <b>English</b> | <a href="DESIGN.zh-CN.md">简体中文</a> | <a href="README.md">README</a> | <a href="CHANGELOG.md">Changelog</a>
</p>

---

This document provides a comprehensive technical overview of **Qingmei (青袂) CLI**'s system architecture, core engineering sub-systems, security model, and terminal design philosophy.

---

## 1. System Positioning & Design Philosophy

### 1.1 Vision
Qingmei (青袂) is an open-source, modern, modular, and high-density autonomous AI Agent Command Line Interface (CLI) built with TypeScript and Node.js. It is designed to provide software engineers with an ultra-focused, responsive, secure, and **zero-workspace-pollution** programming and reasoning companion.

### 1.2 Core Design Principles

1. **Zero-Config Launch (Instant REPL)**:
   Launching the CLI requires only typing `qingmei`. Unconfigured installations trigger an intuitive, zero-latency setup wizard that probes connectivity and selects recommended model presets without cumbersome flags.
2. **Zero Workspace Pollution**:
   All user configuration files, session memory snapshots, prompt caching metrics, MCP configurations, and global directives are strictly stored under `~/.qingmei/`. The user's active codebase repository is never polluted with tool-specific configuration artifacts.
3. **Autonomous ReAct Reasoning Loop**:
   Multi-step autonomous tool use loop with streaming thought/reasoning chains, adaptive infinite loop detection, and reflective self-healing.
4. **Multi-Session Concurrency Pool**:
   Flat parallel multi-session pool supporting non-blocking background asynchronous execution and rapid `Tab` hotkey switching within a single workspace.
5. **Zero Icons & High-Density Minimalist TUI**:
   100% free of Emojis and decorative symbols. Pure-text status badges (`[running]`, `[ready]`, `[waiting]`, `[done]`, `[error]`) maintain a professional, high-density terminal interface.
6. **Defense-in-Depth & Sandboxing**:
   A 4-tier security mode spectrum combined with an interactive workspace trust gateway and physical path sandboxing intercepts arbitrary file overwrites and command injection.
7. **Server-Side KV Cache Awareness**:
   Native collection of server-side Prompt Cache metrics across multiple LLM providers, providing low-intrusion per-turn status lines and diagnostic usage reports.

---

## 2. Overall System Architecture

Qingmei CLI features a decoupled, layered architecture divided into: **Terminal Presentation (TUI)**, **Multi-Session Control (MultiSessionPool)**, **Agent Reasoning Core (QingmeiAgent)**, **Tool Dispatch & Security Sandbox**, **Activity & Token Tracker (SessionTracker)**, and **Multi-Provider LLM Client (LLMClient)**.

```text
┌────────────────────────────────────────────────────────────────────────┐
│                      Qingmei CLI (Integrated Boxed TUI)                │
│  ┌──────────────────────────────────────────────────────────────────┐  │
│  │ Top Header: Block-letter Wordmark Logo + CLI Version Badge       │  │
│  ├──────────────────────────────────────────────────────────────────┤  │
│  │ Operation History Viewport                                       │  │
│  │  - Streaming dialogue history rendering                          │  │
│  │  - Centered Floating Overlay Modals                              │  │
│  │  - Floating Slash Command Auto-Completion Overlay                │  │
│  │  - Dedicated Viewport Scrolling Indicator (Shift + Up/Down)      │  │
│  ├──────────────────────────────────────────────────────────────────┤  │
│  │ Input Dock: > Prompt line (IME composition normalized)           │  │
│  │ Status Bar Line 1: [1.2k/1M] [interactive] [qwen3.8-max] [1M] ...│  │
│  │ Status Bar Line 2: Adaptive Session Badges + Workspace Path      │  │
│  └──────────────────────────────────────────────────────────────────┘  │
└───────────────────────────────────┬────────────────────────────────────┘
                                    │
┌───────────────────────────────────▼────────────────────────────────────┐
│                  MultiSessionPool (Flat Concurrency Engine)            │
│  ┌─────────────────────────┐  ┌─────────────────────────────────────┐  │
│  │ SessionInstance #1      │  │ SessionInstance #2 (Background)    │  │
│  │ [ready] - Local Memory  │  │ [running] - Async non-blocking loop │  │
│  │ Viewport History Buffer │  │ Independent AbortController Signal  │  │
│  │ Local SessionTracker    │  │ Uncommitted Input Draft Buffer      │  │
│  └─────────────────────────┘  └─────────────────────────────────────┘  │
└───────────────────────────────────┬────────────────────────────────────┘
                                    │
┌───────────────────────────────────▼────────────────────────────────────┐
│                  QingmeiAgent (Core ReAct Reasoning Engine)            │
│  ┌──────────────────┐  ┌───────────────────┐  ┌─────────────────────┐  │
│  │ ContextManager   │  │  SessionStorage   │  │   SecurityGuard     │  │
│  │ 3-Layer Prompt   │  │  Flat Snapshots   │  │   4-Tier Modes      │  │
│  │ 1M Context Window│  │  ~/.qingmei/sess/ │  │   Trust & Sandboxing│  │
│  │ Compaction Engine│  │                   │  │                     │  │
│  └──────────────────┘  └───────────────────┘  └─────────────────────┘  │
└───────────────────────────────────┬────────────────────────────────────┘
                                    │
┌───────────────────────────────────▼────────────────────────────────────┐
│                    ToolDispatcher (Tool Dispatch Engine)               │
│  ┌─────────────────────────┐  ┌────────────────┐  ┌─────────────────┐  │
│  │ Built-in 8 Core Tools   │  │ MCP Tools      │  │ Skill Ext.      │  │
│  │ read/write/edit/grep/   │  │ (stdio / sse)  │  │ (SKILL.md spec) │  │
│  │ find/list/exec/fetch    │  │ Least-Privilege│  │                 │  │
│  └─────────────────────────┘  └────────────────┘  └─────────────────┘  │
│  - Per-File Canonical Mutation Lock | Parallel Read-Only Tool Batches  │
└───────────────────────────────────┬────────────────────────────────────┘
                                    │
┌───────────────────────────────────▼────────────────────────────────────┐
│               SessionTracker (Prompt Cache & Token Accounting)         │
│  - Real-time server-side KV Cache / Prompt Cache hit rate accounting   │
│  - Input / Output / Reasoning Token tracking                           │
│  - Tool invocation frequency, success rate, and latency diagnostics    │
│  - Low-intrusion per-turn stats & clean multi-line exit summary        │
└───────────────────────────────────┬────────────────────────────────────┘
                                    │
┌───────────────────────────────────▼────────────────────────────────────┐
│                    LLMClient (Unified OpenAI-Compatible Client)        │
│  ┌──────────────────┐  ┌──────────────────┐  ┌──────────────────────┐  │
│  │ DeepSeek Presets │  │ Google Gemini    │  │ OpenAI Presets       │  │
│  │ deepseek-v4...   │  │ gemini-3.x...    │  │ gpt-5.x...           │  │
│  ├──────────────────┤  ├──────────────────┤  ├──────────────────────┤  │
│  │ GLM / Zhipu AI   │  │ Grok / xAI       │  │ Qwen / DashScope     │  │
│  │ GLM-5.x...       │  │ grok-4.x...      │  │ qwen-3.x...          │  │
│  └──────────────────┘  └──────────────────┘  └──────────────────────┘  │
│  - include_usage | Retry Backoff | Param Degradation | Hot-Reloading   │
└────────────────────────────────────────────────────────────────────────┘
```

---

## 3. Core Subsystems Deep-Dive

### 3.1 Multi-Session Concurrency Engine (MultiSessionPool)

Unlike traditional CLI tools that lock the terminal while executing long-running tasks, Qingmei implements an in-memory parallel session pool:

1. **Flat Storage & Resilient Workspace Isolation**:
   - Snapshot location: `<QINGMEI_HOME>/sessions/<workspace-id>/<sessionId>.json` (default `~/.qingmei/sessions/`), backed by the dual-hash index `workspaces.json` for O(1) path lookup and same-filesystem inode auto-rebind, persisted via **atomic temp-file + `rename`** to prevent corruption on unexpected exit.
   - Copy-root boundary uses the nearest `.git` directory or worktree `.git` pointer file so separate clones and worktrees stay strictly isolated while subdirectories inside the same copy share sessions.
   - Legacy `<16-char-hash>` directories are **adopted in-place without renaming or rewriting**, enabling 100% lossless rollback.
   - Each workspace maps to multiple flat sessions without hierarchical nesting.
   - Each `SessionInstance` encapsulates its own conversation history, viewport buffer, draft input, and an independent `AbortController` propagated down to tools (`run_command`, `grep_search`, `fetch_url`).
   - Shared `ToolDispatcher` enforces a **per-file canonical async mutex** so concurrent sessions mutating the same file serialize safely while mutations to distinct files execute concurrently.
2. **Non-Blocking Background Execution**:
   - Starting a build or test suite in Session A allows switching to Session B immediately to continue working without blocking.
   - Sessions automatically update state: `[ready]` -> `[running]` -> `[ready]` or `[done]`.
   - **Exit Guard**: Executing `/exit` when background tasks are running displays a confirmation dialog to prevent accidental task cancellation.
3. **Full-Word Direct Command Set (Zero Short-Flags)**:
   - `/new [name]`: Create and switch to a new session.
   - `/switch [id]`: Switch session (interactive selector modal or cycle with `Tab` on empty line).
   - `/sessions [relink|prune]`: List in-memory sessions and disk snapshots, or relink/prune workspaces.
   - `/rename [name]`: Rename the active session.
   - `/close [id]`: Close and release memory (smooth fallback to adjacent session).
   - `/save [name]`: Persist snapshot to disk.
   - `/resume [id|--all]`: Restore session snapshot from disk (`--all` searches across all workspaces with `[missing]` orphan badges).
   - `/delete [id]`: Delete snapshot files (supports multi-selection modal and `/delete all`).
   - `/export [id]`: Export session conversation to Markdown report.

### 3.2 Integrated Boxed TUI System

1. **Adaptive Dual-Line Status Bar**:
   - **Line 1 (Metrics)**: Displays real-time context token usage (e.g. `[1.2k/1M (<0.1%)]`), security mode `[interactive]`, active model `[qwen3.8-max]`, `[1M]` badge, reasoning effort `[high]`, and untrusted warning.
   - **Line 2 (Adaptive Session Dock + Path)**:
     - *Standard Mode (1~4 sessions)*: `[#1 (running)] [#2]* [#3] | ~/path`
     - *Compact Mode (4~6 sessions)*: `[#1 (running)] [#2] [#3] [#4]* [#5] | ~/path`
     - *Ultra-Wide Collapsed Mode (>6 sessions or narrow terminal)*: `#5* [running] (8 sessions: 2 running, 6 ready) | ~/path`
2. **Single-Stream Input Pipeline**:
   - Overcomes terminal raw-mode conflicts with Chinese IME composition events and bracketed paste duplication.
   - Multi-line clipboard pastes are recognized and displayed as clean single-line summaries (e.g. `(+4 lines)`).
3. **Decoupled Viewport Scrolling**:
   - `Shift + Up` / `Shift + Down`: Exclusively scrolls dialogue history in the main viewport.
   - Indicator badge appears when scrolled: `▲ Scrolled back N lines [X-Y/Total] (Shift+Down to return)`.
   - `Up` / `Down` arrow keys remain dedicated to command history and auto-complete dropdown selection.
4. **Terminal Resizing, Screen Cleansing & Modular TUI Architecture**:
   - Erases residual rows during resize via `\x1b[J` and triggers full redraws with `\x1b[2J\x1b[3J\x1b[H`.
   - Decomposed into focused UI modules: `layout.ts` (ANSI/CJK width & wrapping), `suggestions.ts` (slash & `@mention` completion), `modals.ts` (`select`/`multiselect`/`confirm`/`diff_confirm`/`text` modals), and `viewport_renderer.ts` (full-screen frame composition), keeping `prompt.ts` focused on state coordination and single-stream input.
5. **Interactive Diff Preview Modal & `/undo` File Rollback**:
   - In `[interactive]` mode, `edit_file` and `write_file` open a centered scrollable `diff_confirm` modal displaying colorized additions/deletions with line numbers and surrounding context (`Up/Down`/`PageUp/PageDown` to scroll before approving or rejecting).
   - Each session maintains an isolated `FileChangeTracker` stack (up to 50 mutations) supporting `/undo`, `/undo <n>`, and `/undo list` to restore modified files or remove newly created files.

### 3.3 Defense-in-Depth & Sandboxing

1. **4-Tier Security Spectrum**:
   - **`[interactive]` (Default)**: Read tools execute automatically; file writes, edits, and shell command executions require explicit user approval.
   - **`[auto]`**: Fully autonomous execution without confirmation prompts.
   - **`[readonly]`**: Physically intercepts file modifications and command execution for safe code inspection.
   - **`[chat]`**: Completely removes tool schemas from System Prompt, eliminating tool token overhead and hallucinated calls.
2. **Workspace Trust Gateway**:
   - Opening an untrusted workspace locks the CLI into restricted read-only mode until explicitly approved.
3. **Canonical Path Sandboxing (Anti-Symlink Escape)**:
   - Resolves the deepest existing ancestor via `fs.realpathSync` and rejoins not-yet-created segments, blocking both directory traversal (`../../etc/passwd`) and symlink escape attacks.
4. **Shell Risk Guard & Granular Approvals**:
   - **Hard-Blocked (`blocked`)**: Catastrophic commands (`rm -rf /`, `rm -rf ~`, fork bombs, `mkfs`, `dd of=/dev/...`) are blocked in every mode including `[auto]`.
   - **High-Risk (`high`)**: `sudo`, `curl/wget | sh`, `git push --force`, `git reset --hard`, `rm -rf`, `chmod 777` are tagged `[HIGH RISK]` and never bypassed by broad session approvals; normal commands support granular prefix approval (`approveCommandPrefix`).
5. **SSRF Protection & Credential File Permissions**:
   - `fetch_url` permits only `http:`/`https:`, blocks loopback/private/link-local/cloud-metadata hosts and DNS resolutions, and re-validates every redirect hop (up to 3).
   - `~/.qingmei/config.json` is atomically written with `0o600` POSIX permissions to protect API keys on shared hosts.

### 3.4 Layered Instructions & Context Engine

1. **3-Layer Directives Composition**:
   - **Global Directives**: Optional (not auto-created) under `~/.qingmei/`; first matching non-empty file wins (`AGENTS.override.md` > `AGENTS.md` > `agents.md` > `AGENTS.markdown` > legacy `QINGMEI.md`).
   - **Workspace Directives**: Hierarchical `AGENTS.md` / `AGENTS.override.md` (plus `agents.md` / `AGENTS.markdown` fallbacks) discovered from the nearest Git root down to `cwd`, with canonical deduplication and a shared 64 KiB UTF-8-safe byte budget.
   - **Dynamic Skill Directives**: `SKILL.md` (activated on-demand).
2. **Runtime Meta-Context Injection**:
   - Injects runtime provider, active model ID, context window limit, slash commands, and available model catalog directly into the System Prompt. Eliminates redundant codebase scans when querying CLI status.
3. **Cache-Friendly Smart Checkpoint Compaction & ReAct Hardening**:
   - Keeps the dialogue prefix strictly immutable below the 60% compaction threshold to maximize server-side Prompt Cache / KV Cache hits.
   - When the threshold is crossed or `/compact` is invoked, runs **LLM-driven Smart Compaction (`compactDialogueHistoryWithLLM`)** along safe tool-call boundaries (never orphaning `role: 'tool'` messages) with thinking disabled for low latency, automatically falling back to heuristic extraction if the LLM request fails.
   - **ReAct Loop Hardening**: Concurrent execution for batches of read-only (`safe`) tool calls with deterministic result ordering, adaptive repetitive loop detection (soft reflection warning + hard stop wrap-up), and graceful tool-less `maxSteps` wrap-up summaries.

### 3.5 Extensibility: MCP & Skill Protocols

1. **Built-in Coding Toolset**:
   - 8 core built-in tools: `read_file` (line ranges, binary detection, 5MB/64KB guards), `write_file`, `edit_file` (exact unique match, `replaceAll`, CRLF preservation, compact diff preview), `grep_search` (literal/regex, glob, context lines), `find_files` (glob/substring), `list_dir` (recursive `maxDepth` 1-5), `run_command` (`AbortSignal` cancellation, timeout & UTF-8 byte-safe truncation), and `fetch_url` (SSRF-protected).
2. **Model Context Protocol (MCP)**:
   - Native integration with MCP Tools, Resources, and Prompts over `stdio` sandboxed sub-processes and remote `sse` endpoints.
   - Isolated namespaces: `mcp__<server>__<tool>`.
   - **Least-Privilege Inference**: Honors MCP `annotations.readOnlyHint` / `destructiveHint` and defaults unknown external tools to `mutating`.
   - Dedicated configuration file at `~/.qingmei/mcp.json`.
3. **Skill Extension System**:
   - Compliant with the standard `SKILL.md` specification with YAML frontmatter.
   - Supports global skills in `~/.qingmei/skills/` and project-local skills.

### 3.6 Prompt Cache & Token Accounting (SessionTracker)

1. **Server-Side KV Cache / Prompt Cache Metrics**:
   - Enables `stream_options: { include_usage: true }` across streaming calls.
   - Normalizes cache hit tokens across providers (OpenAI `prompt_tokens_details.cached_tokens`, DeepSeek `prompt_cache_hit_tokens`, etc.).
2. **Low-Intrusion Per-Turn Summaries & Real-Time Cost Estimation**:
   - Built-in pricing catalog across all 10 official providers (uncached input, cached input, output per 1M tokens) tracks per-turn cost and Prompt Cache savings accurately even when switching models mid-session.
   - `[1.4s | in: 1,200 (cached: 1,000, 83.3%) | out: 300 | ~$0.0012]`
   - `[2.8s | in: 1,820 (cached: 1,400, 76.9%) | out: 450 (reasoning: 320) | ~$0.0024]`
3. **Analysis Commands**:
   - **`/usage`**: Inspects billable token totals, KV Cache hit rate %, estimated session cost, cache savings, and active model rate.
   - **`/stats`**: Full diagnostics including duration, turns, tool success/failure matrix, token breakdown, and estimated cost.
4. **Redesigned Exit Summary**:
   - Outputs the cyan block-letter `QINGMEI` logo, version tag, and multi-line stats (`Duration:`, `Turns:`, `Input:`, `Output:`, `Total:`, `Est. Cost:` with cache savings). Silent on empty sessions.

### 3.7 Dynamic Configuration & Hot-Reloading

1. **`/key` Management Center**:
   - Masked credential previews (`DeepSeek (sk-****3f9a)`), sub-second connectivity probes, and diagnosis recommendations.
2. **Runtime Client Hot-Reloading**:
   - Updating credentials reloads `LLMClient` instantly in memory without restarting or losing dialogue history.
3. **Smart Fallback & Protocol Resilience**:
   - Removing the active provider key prompts an automated, graceful fallback to alternative configured providers.
   - `LLMClient` implements exponential backoff retries for `429`/`5xx`/`529` and transient network errors (abortable via `AbortSignal`), plus automatic parameter degradation when OpenAI-compatible endpoints reject optional fields (`stream_options`, `reasoning_effort`, `thinking_config`, `temperature`).

### 3.8 Headless / CI Automation Mode

Alongside the full-screen interactive TUI, Qingmei provides a non-interactive execution channel (`src/cli/headless.ts`) for scripts and CI/CD pipelines:

- **Invocation**: Triggered via `-p/--prompt <text>`, `--json`, or piped stdin (e.g. `git diff | qingmei -p "Review this diff" --json`).
- **Runtime Overrides**: Supports `--mode`, `--model`, `--provider`, and `--effort`; defaults to `readonly` mode for safety and never blocks waiting for TTY confirmation.
- **Structured Output**: `--json` outputs a clean JSON payload (`ok`, `reply`, `provider`, `model`, `mode`, `durationMs`, `usage`, `toolCalls`, `error`).

---

## 4. End-to-End Execution Sequence

```mermaid
sequenceDiagram
    autonumber
    actor User as User
    participant TUI as TuiPrompt (Boxed TUI)
    participant Pool as MultiSessionPool
    participant Agent as QingmeiAgent
    participant Guard as SecurityGuard
    participant Tools as ToolDispatcher
    participant LLM as LLMClient
    participant Tracker as SessionTracker

    User->>TUI: Enter prompt / task
    TUI->>Pool: Dispatch input to active SessionInstance
    Pool->>Agent: Trigger runLoop(prompt)
    
    loop ReAct Autonomous Reasoning Loop
        Agent->>LLM: Send composed context (3-layer rules + meta-context)
        LLM-->>Agent: Stream reasoning tokens (thinking) and answer
        Agent-->>TUI: Stream output to viewport
        
        opt Model invokes tool
            Agent->>Guard: Verify tool permission & path sandbox
            alt interactive mode and mutating/shell tool
                Guard->>TUI: Prompt confirmation modal
                User-->>TUI: Approve / Reject
                TUI-->>Guard: Confirmation result
            end
            Guard->>Tools: Execute tool (Built-in / MCP / Skill)
            Tools-->>Tracker: Record execution latency & status
            Tools-->>Agent: Return tool execution output
            Agent-->>TUI: Append tool output to viewport history
        end
    end

    LLM-->>Tracker: Return TokenUsage (including KV Cache hit tokens)
    Tracker-->>TUI: Append low-intrusion status line [1.4s | in: ... | out: ...]
    Agent-->>Pool: Update session state to [ready] & persist snapshot
```

---

## 5. Storage Layout (Zero Workspace Pollution)

All persistent files reside within `<QINGMEI_HOME>` (default `~/.qingmei/`, overridable via the `QINGMEI_HOME` environment variable):

```text
~/.qingmei/
├── config.json            # Global settings (provider, model, mode, reasoning effort)
├── mcp.json               # MCP server definitions
├── AGENTS.md              # Optional global AGENTS.md (not auto-created; supports AGENTS.override.md)
├── QINGMEI.md             # Optional legacy global instructions (fallback when AGENTS.* absent)
├── sessions/              # Flat session snapshot repository
│   ├── workspaces.json    # Dual-hash workspace index (byPath + byInode, atomic write)
│   ├── <name>_<8hex>/     # Stable readable ID for newly created workspaces
│   │   ├── sess_xxxx.json # Context memory and state
│   │   └── sess_yyyy.json
│   └── <legacy-16-hash>/  # Legacy dirs kept in-place and adopted losslessly
├── export/                # Markdown session reports
└── skills/                # Global skills registry (SKILL.md)
    └── <skill-name>/
        └── SKILL.md
```

**Resilient Workspace Indexing & Migration**:
- **Per-copy isolation**: Resolves `rootPath` by walking upward to the nearest `.git` entry (clone directory or worktree pointer file), keeping multiple clones and worktrees strictly isolated while unifying root and subdirectories within the same copy.
- **O(1) lookup & same-filesystem auto-rebind**: Normal launches hit `byPath[rootPath]` in O(1). On path miss, `byInode["dev:ino"]` (using `bigint` stat) auto-rebinds moved/renamed directories in O(1) only after passing three anti-false-positive guards: (1) old path no longer exists, (2) `birthtimeMs` matches within 1000ms to prevent inode-reuse collisions, and (3) optional zero-subprocess `gitFingerprint` (`.git/config` `origin` URL) does not conflict. Filesystems reporting `dev=0` or `ino=0` safely skip inode matching.
- **Lazy registration**: Directories and `workspaces.json` entries are created only when saving the first snapshot; read-only queries never pollute the index.
- **Lossless legacy compatibility**: On first upgrade (when `workspaces.json` is absent), a single read-only scan adopts existing directories in-place without moving directories or rewriting `sess_*.json` files. Root/subdir collisions preserve all records so nothing is lost and rollback remains seamless.
- **REPL recovery & cleanup**: Cross-device moves and orphan management stay inside the REPL (`/resume --all`, `/sessions relink`, and `/sessions prune` with mandatory multiselect showing full paths + confirmation modal to protect unmounted external drives).
- **Crash checkpoints & non-invasive recovery**:
  - `SessionSnapshot` carries an optional `lastState` (`'idle' | 'running' | 'interrupted' | 'error'`, backwards compatible): `SessionInstance.run()` atomically checkpoints `'running'` on user message and after each ReAct tool batch, `'idle'` on completion, and closes dangling `tool_calls` before saving `'interrupted'` or `'error'` on abort/failure.
  - `MultiSessionPool.saveAllNonEmptySessions()` persists all non-empty sessions (including background sessions, skipping empty ones) on `/exit` and abnormal exit hooks (`SIGTERM`, `SIGHUP`, `uncaughtException`) while restoring terminal raw mode and cursor visibility.
  - On REPL startup, Qingmei always opens a clean new session and inspects only the single newest snapshot by `mtime`; if it is a `'running'` or `'interrupted'` session within 24 hours, a non-invasive single-line notice suggests `/resume <id>`.

---

## 6. Official Provider & Model Preset Matrix

All official presets support 1M+ context windows with automated Prompt Cache hit tracking:

| Provider | ID | Default Model | Presets | Environment Variables |
| :--- | :--- | :--- | :--- | :--- |
| **DeepSeek** | `deepseek` | `deepseek-flash` | `deepseek-flash`, `deepseek-v4-pro` | `DEEPSEEK_API_KEY`, `DEEPSEEK_BASE_URL` |
| **Google Gemini** | `gemini` | `gemini-4-neon` | `gemini-4-neon`, `gemini-4-carbon`, `gemini-4-hydrogen` | `GEMINI_API_KEY`, `GEMINI_BASE_URL` |
| **Anthropic Claude** | `anthropic` | `claude-sonnet-5-5` | `claude-sonnet-5-5`, `claude-opus-5-5`, `claude-fable-5-2`, `claude-haiku-5-5` | `ANTHROPIC_API_KEY`, `ANTHROPIC_BASE_URL` |
| **OpenAI** | `openai` | `gpt-6.3-astra` | `gpt-6.3-astra`, `gpt-6.2-astra`, `gpt-6.2-sol` | `OPENAI_API_KEY`, `OPENAI_BASE_URL` |
| **GLM / Zhipu AI** | `glm` | `GLM-5.4` | `GLM-5.4`, `GLM-5.3-Flash`, `GLM-5.3`, `GLM-5` | `ZHIPU_API_KEY`, `ZHIPU_BASE_URL` |
| **Grok / xAI** | `grok` | `grok-4.7` | `grok-4.7`, `grok-4.6`, `grok-4.5`, `grok-4.3` | `XAI_API_KEY`, `XAI_BASE_URL` |
| **Qwen / DashScope** | `qwen` | `qwen4-max` | `qwen4-max`, `qwen3.8-max`, `qwen3.8-flash`, `qwen3.7-max`, `qwen3.7-plus`, `qwen3.7-flash` | `DASHSCOPE_API_KEY`, `DASHSCOPE_BASE_URL` |
| **Moonshot / Kimi** | `moonshot` | `kimi-k3.1-pro` | `kimi-k3.1-pro`, `kimi-k3.1-pro-highspeed`, `kimi-k3` | `MOONSHOT_API_KEY`, `MOONSHOT_BASE_URL` |
| **MiniMax** | `minimax` | `MiniMax-M4` | `MiniMax-M4`, `MiniMax-M4-Highspeed` | `MINIMAX_API_KEY`, `MINIMAX_BASE_URL` |
| **Hunyuan / Tencent HY** | `hunyuan` | `hy4` | `hy4`, `hy4-flash` | `HUNYUAN_API_KEY`, `HUNYUAN_BASE_URL` |
