# Qingmei (青袂) - Minimalist Modern TypeScript Agent CLI

<p align="center">
  <b>English</b> | <a href="README.zh-CN.md">简体中文</a> | <a href="DESIGN.md">Architecture & Design</a> | <a href="CHANGELOG.md">Changelog</a>
</p>

---

**Qingmei (青袂)** is a modern, modular, high-density autonomous AI Agent Command Line Interface (CLI) built with TypeScript and Node.js. It features deep integration with the **Multi-Session Background Execution Pool**, the **Model Context Protocol (MCP)** specification, a comprehensive **Skill Extension Engine**, a **4-tier Security Spectrum**, and an icon-free, minimalist boxed terminal interface.

---

## 🌟 Key Features

- **Multi-Session Background Execution & Switching (v0.1.0)**:
  - Multiple flat sessions under a single workspace, each maintaining independent context memory, status machines, and async execution loops.
  - Non-blocking background task execution: start a task in one session and seamlessly switch to another to work on something else.
  - Quick cycle between sessions with `Tab` when input is empty, or open the interactive picker with `/switch`.
  - **Exit Guard**: Prompts a confirmation warning when exiting if background tasks are still running.
- **Autonomous ReAct Reasoning Loop & Built-in Coding Toolset**:
  - 8 core built-in tools: `read_file` (line ranges, binary/size guards), `write_file`, `edit_file` (exact unique match, `replaceAll`, CRLF preservation, compact diff preview), `grep_search`, `find_files`, `list_dir` (recursive `maxDepth`), `run_command` (`AbortSignal` cancellation & byte-safe truncation), and `fetch_url` (SSRF-protected).
  - Concurrent execution for read-only tool batches, adaptive repetitive loop guard, graceful `maxSteps` wrap-up, and **LLM-driven Smart Compaction** (with automatic heuristic fallback) that keeps prefixes immutable for maximum Prompt Cache hit rates.
  - Built-in `429`/`5xx` exponential backoff retries and automatic parameter degradation across OpenAI-compatible endpoints.
- **Interactive Diff Preview Modal & `/undo` Rollback**:
  - Preview colorized, scrollable diffs with line numbers and surrounding context before approving `edit_file` / `write_file` in `[interactive]` mode.
  - Per-session file change stack supporting `/undo`, `/undo <n>`, and `/undo list` to revert edits or remove newly created files.
- **Integrated Boxed TUI**:
  - Full-screen layout filling terminal width and height with comfortable outer padding; title at the top, input dock and status bar anchored at the bottom.
  - Adaptive dual-line status bar:
    - **Line 1 (Metrics)**: Context token usage (e.g. `[1.8k/1M (<0.1%)]`), running mode `[interactive]`, active model `[gemini-4-neon]`, `[1M]` badge, reasoning effort `[high]`, and untrusted warning.
    - **Line 2 (Adaptive Sessions + Path)**: Standard mode (`[#1 (running)] [#2]*`), compact mode, and ultra-wide collapsed aggregation mode (`#5* [running] (8 sessions: 2 running, 6 ready) | ~/path`).
- **Workspace Trust & Defense-in-Depth Sandboxing**:
  - Automatically prompts for trust when opening unfamiliar repositories. Untrusted workspaces are locked to restricted read-only mode to prevent prompt injection and supply-chain attacks.
  - Canonical path sandboxing (`fs.realpathSync`) blocks directory traversal and symlink escapes; shell risk guard hard-blocks catastrophic commands and protects high-risk commands from broad approvals; `fetch_url` enforces SSRF & redirect protection; MCP tools default to least-privilege; `config.json` is atomically written with `0o600` permissions.
- **Headless / CI Automation Mode**: Run one-shot prompts (`qingmei -p "..."`), structured `--json` output, and stdin pipes (`git diff | qingmei -p "Review diff" --json`) without launching the full-screen TUI.
- **4-Tier Security Modes**:
  - **`[interactive]`**: Read tools execute automatically; write/shell tools require user confirmation.
  - **`[auto]`**: Fully autonomous execution with zero confirmation prompts.
  - **`[readonly]`**: Strictly read-only analysis; file modifications and command execution are physically blocked.
  - **`[chat]`**: **Pure conversation mode**; disables and removes all tool schemas for zero token overhead, ultra-fast responses, and no tool hallucination.
- **1M Context Awareness**:
  - Automatically identifies 1M+ context models (DeepSeek, Gemini 4, GPT-6, Claude 5, GLM-5, Qwen 4, Kimi K3, MiniMax M4, Hunyuan HY4) and dynamically scales token budgeting and prompt strategies.
- **Curated Model Presets**:
  - **DeepSeek**: Pre-configured with `deepseek-flash` (default, 1M context, tools + reasoning) and `deepseek-v4-pro` (1M context, tools + reasoning).
  - **Google Gemini**: Pre-configured with `gemini-4-neon` (default), `gemini-4-carbon`, and `gemini-4-hydrogen` (1M context, tools + reasoning).
  - **Anthropic Claude**: Pre-configured with `claude-sonnet-5-5` (default), `claude-opus-5-5`, `claude-fable-5-2`, and `claude-haiku-5-5` (1M context, tools + reasoning).
  - **OpenAI**: Pre-configured with `gpt-6.3-astra` (default), `gpt-6.2-astra`, and `gpt-6.2-sol` (1M context, tools + reasoning).
  - **GLM / Zhipu AI**: Pre-configured with `GLM-5.4` (default), `GLM-5.3-Flash`, `GLM-5.3`, and `GLM-5` (1M context, tools + reasoning).
  - **Grok / xAI**: Pre-configured with `grok-4.7` (default), `grok-4.6`, `grok-4.5` (500k context, tools + reasoning), and `grok-4.3` (1M context, tools).
  - **Qwen / DashScope**: Pre-configured with `qwen4-max` (default), `qwen3.8-max`, `qwen3.8-flash`, `qwen3.7-max` (1M context, tools + reasoning), `qwen3.7-plus`, and `qwen3.7-flash` (1M context, tools).
  - **Moonshot / Kimi**: Pre-configured with `kimi-k3.1-pro` (default), `kimi-k3.1-pro-highspeed`, and `kimi-k3` (1M context, tools + reasoning).
  - **MiniMax**: Pre-configured with `MiniMax-M4` (default) and `MiniMax-M4-Highspeed` (1M context, tools + reasoning).
  - **Hunyuan / Tencent HY**: Pre-configured with `hy4` (default) and `hy4-flash` (1M context, tools + reasoning).
- **Token Cost Estimation & Prompt Cache Savings**:
  - Automatically captures server-side KV Cache / Prompt Cache metrics and computes real-time estimated cost across all 10 official providers (e.g. `[1.4s | in: 1,200 (cached: 1,000, 83.3%) | out: 300 | ~$0.0012]`).
  - Dedicated `/usage` (token breakdown, estimated session cost, cache savings, and active model rates) and `/stats` (session diagnostics and tool execution matrix) commands.
  - Redesigned exit summary card with cyan `QINGMEI` block wordmark and clean multi-line resource & cost breakdown.
- **Model Context Protocol (MCP)**: Native support for MCP Tools, Resources, and Prompts over `stdio` process sandboxes and remote `sse` transports, with automatic namespace isolation (`mcp__<server>__<tool>`).
- **Skill Extension Engine**: Standard `SKILL.md` parser and global skill registry in `~/.qingmei/skills/` with hot-pluggable injection.
- **Layered Instruction Rules**:
  - Global user constraints: `~/.qingmei/AGENTS.md` (optional, not auto-created; first match wins: `AGENTS.override.md` > `AGENTS.md` > `agents.md` > `AGENTS.markdown` > `QINGMEI.md`)
  - Project workspace constraints: hierarchical `AGENTS.md` / `AGENTS.override.md` from Git root down to current directory (closer files take precedence)
  - Active skill protocols: `SKILL.md` (injected on-demand when enabled)
- **Zero Workspace Pollution**: 100% global configuration and session storage isolated in `~/.qingmei/`. Your project repositories stay completely clean.

---

## 🚀 Quick Start

### 1. Installation & Quick Launch
 
#### Option A: Instant Run with npx (Recommended)
```bash
npx @qingmeitks/cli
```

#### Option B: Global Install
```bash
# Global install via npm
npm install -g @qingmeitks/cli

# Launch directly
qingmei
```

#### Option C: Build from Source
```bash
# Clone repository and install dependencies
npm install

# Build ESM bundle
npm run build

# Link globally
npm link
```

> **First-Time Setup**: If unconfigured, Qingmei automatically triggers the interactive setup wizard to guide you through selecting a provider (DeepSeek / Gemini / OpenAI / Claude / GLM / Grok / Qwen / Kimi / MiniMax / Hunyuan), entering an API key, testing connectivity, and choosing a pre-configured model.

---

## ⌨️ REPL Slash Commands

Within the `qingmei` interactive prompt, type `/` to view suggestions with `Tab` completion:

| Command | Description | Example |
| :--- | :--- | :--- |
| **`/new [name]`** | Create and switch to a new session | `/new Refactor API` |
| **`/switch [id]`** | Switch active session (picker modal or press `Tab` on empty line) | `/switch 1` |
| **`/sessions [relink\|prune]`** | List sessions/snapshots, or relink/prune workspaces | `/sessions relink` |
| **`/rename [name]`** | Rename current active session | `/rename Architecture` |
| **`/close [id]`** | Close and release specified session from memory | `/close 2` |
| **`/save [name]`** | Save current session snapshot to disk | `/save checkpoint-1` |
| **`/resume [id\|--all]`** | Resume a saved snapshot (`--all` across workspaces) | `/resume --all` |
| **`/delete [id]`** | Delete a saved snapshot file from disk (`/delete all` supported) | `/delete sess_123` |
| **`/export [id]`** | Export session to Markdown report | `/export` |
| **`/mode [mode]`** | Switch running mode (`interactive`, `auto`, `readonly`, `chat`) | `/mode auto` |
| **`/model [name]`** | Switch AI model and provider (with in-flow Key management) | `/model` |
| **`/key [prov] [key]`** | Manage API Keys (masked preview, connectivity probe, update, `/key rm <prov>`) | `/key deepseek sk-xxxx` |
| **`/effort [level]`** | Adjust reasoning / thinking effort (`off`, `low`, `medium`, `high`) | `/effort high` |
| **`/skills`** | View installed skills and toggle them on/off | `/skills` |
| **`/mcp`** | Check connected MCP servers health and registered tool count | `/mcp` |
| **`/trust [path]`** | Trust current workspace (enables mutating tools) | `/trust` |
| **`/untrust [path]`** | Untrust workspace and switch to restricted read-only mode | `/untrust` |
| **`/undo [n\|list]`** | Rollback recent file edits/writes in this session (`/undo list` supported) | `/undo 2` |
| **`/compact`** | Run LLM-driven smart context compaction (with heuristic fallback) | `/compact` |
| **`/usage`** | Inspect Token consumption, Prompt Cache hit rate, estimated cost & cache savings | `/usage` |
| **`/stats`** | Show session activity diagnostics, turns, and tool metrics | `/stats` |
| **`/clear`** | Clear screen viewport (retains session memory) | `/clear` |
| **`/config`** | Show current configuration (`/config edit` to edit in editor) | `/config` |
| **`/help`** | Show help message | `/help` |
| **`/exit` or `/quit`** | Exit Qingmei REPL (intercepted if background tasks are running) | `/quit` |

---

## ⌨️ Keyboard Shortcuts

| Shortcut | Description |
| :--- | :--- |
| **`Tab`** | Cycle through active sessions when input is empty; autocomplete commands and `@file` mentions |
| **`Up` / `Down`** | Traverse input command history and navigate suggestion dropdowns |
| **`Shift + Up` / `Shift + Down`** | Smoothly scroll dialogue history up/down in the main TUI viewport |
| **`Esc` / `Ctrl + C`** | Stop active LLM response stream during generation; clears text when typing |
| **`/exit` or `/quit`** | Safely exit Qingmei CLI (exclusive command to exit) |

---

## 🛠️ Core Techniques

### 1. Context File Mentions (`@file`)
Type `@` in the input dock to trigger fuzzy file path auto-completion across your project. The referenced files are automatically injected into the agent prompt as structured context.

### 2. Host Shell Passthrough (`!<cmd>`)
Prefix any command with `!` (e.g. `!git status` or `!npm test`) to execute native shell commands directly on the host machine and capture the output inside the TUI viewport.

### 3. Headless / CI Automation Mode (`-p` / `--json` / Pipes)
Run Qingmei directly in scripts or CI pipelines without launching the full-screen TUI (defaults to safe `readonly` mode):
```bash
# One-shot prompt
qingmei -p "Summarize the architecture of src/core/"

# Piped stdin with structured JSON output (includes reply, usage, toolCalls)
git diff | qingmei -p "Review this diff for potential issues" --json

# Runtime overrides for mode, model, and reasoning effort
qingmei -p "Analyze performance bottlenecks" --mode readonly --model gemini-4-neon --effort high
```

---

## 📄 License

This project is licensed under the [MIT License](LICENSE).
