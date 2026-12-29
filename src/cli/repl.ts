import child_process from 'child_process';
import readline from 'readline';
import chalk from 'chalk';
import * as p from '@clack/prompts';
import {
  loadConfig,
  isConfigured,
  getModelMetadata,
} from '../config/loader.js';
import { runConfigInitWizard } from './commands/config.js';
import { QingmeiAgent } from '../core/agent.js';
import { LLMClient } from '../core/llm/client.js';
import { ToolRegistry } from '../tools/registry.js';
import { MCPManager } from '../mcp/manager.js';
import { SkillManager } from '../skills/manager.js';
import { TuiPrompt } from './ui/prompt.js';
import { clearTerminal } from './ui/terminal.js';
import { isWorkspaceTrusted, addTrustedWorkspace } from '../core/security/trust.js';
import { expandMentions } from '../core/context/mention.js';
import { applySwitchedSessionToTui } from './commands/session.js';
import { handleSlashCommand } from './commands/slash_router.js';
import { formatTurnSummary, formatExitSummary } from '../core/stats/tracker.js';
import {
  SessionSnapshot,
  findRecentInterruptedSnapshot,
  formatRelativeAge,
} from '../core/session/storage.js';

export { clearTerminal };

export function formatInterruptedSessionNotice(
  snapshot: SessionSnapshot,
  nowMs = Date.now()
): string {
  const nameTag = snapshot.name ? ` [${snapshot.name}]` : '';
  const msgCount = snapshot.messageCount || snapshot.messages?.length || 0;
  const ageStr = formatRelativeAge(snapshot.updatedAt || snapshot.createdAt || nowMs, nowMs);
  return `! Interrupted session detected: ${snapshot.id}${nameTag} (${msgCount} msgs, ${ageStr}). Run /resume ${snapshot.id} to continue.`;
}

export function registerProcessExitGuards(agent: QingmeiAgent): () => void {
  let handled = false;

  const flushAndRestoreTerminal = () => {
    if (handled) return;
    handled = true;
    try {
      agent.saveAllNonEmptySessions({ markRunningAs: 'interrupted' });
    } catch {
      // Best-effort snapshot persistence on abnormal termination
    }
    try {
      agent.pool.terminateAll();
    } catch {
      // Ignore termination errors
    }
    try {
      if (process.stdin.isTTY && typeof process.stdin.setRawMode === 'function') {
        process.stdin.setRawMode(false);
      }
      process.stdout.write('\x1b[?25h');
    } catch {
      // Ignore terminal restore errors
    }
  };

  const onSigTerm = () => {
    flushAndRestoreTerminal();
    process.exit(143);
  };

  const onSigHup = () => {
    flushAndRestoreTerminal();
    process.exit(129);
  };

  const onSigInt = () => {
    flushAndRestoreTerminal();
    process.exit(130);
  };

  const onUncaughtException = (err: Error) => {
    flushAndRestoreTerminal();
    console.error(chalk.red(`\nFatal error: ${err?.message || String(err)}`));
    process.exit(1);
  };

  const onUnhandledRejection = (reason: unknown) => {
    flushAndRestoreTerminal();
    const message = reason instanceof Error ? reason.message : String(reason);
    console.error(chalk.red(`\nUnhandled rejection: ${message}`));
    process.exit(1);
  };

  process.on('SIGTERM', onSigTerm);
  process.on('SIGHUP', onSigHup);
  process.on('SIGINT', onSigInt);
  process.on('uncaughtException', onUncaughtException);
  process.on('unhandledRejection', onUnhandledRejection);

  return () => {
    process.removeListener('SIGTERM', onSigTerm);
    process.removeListener('SIGHUP', onSigHup);
    process.removeListener('SIGINT', onSigInt);
    process.removeListener('uncaughtException', onUncaughtException);
    process.removeListener('unhandledRejection', onUnhandledRejection);
  };
}

export async function startRepl(): Promise<void> {
  // 1. Check if configured, otherwise auto-trigger setup wizard
  if (!isConfigured()) {
    console.log(chalk.yellow('\nNo active AI provider configured. Starting initial setup...\n'));
    await runConfigInitWizard();
  }

  const config = loadConfig();
  const providerDef = config.providers[config.activeProvider] || {};
  const activeModelMeta = getModelMetadata(config.activeModel, config.activeProvider);

  // 2. Workspace Trust Check
  const currentCwd = process.cwd();
  let isTrusted = isWorkspaceTrusted(currentCwd, config.trustedWorkspaces);

  if (!isTrusted) {
    p.intro(chalk.bold.yellow('Workspace Trust Required'));
    p.note(
      `You are opening Qingmei in an untrusted directory:\n${chalk.cyan(currentCwd)}\n\nUntrusted workspaces disable mutating actions and custom local scripts to protect against prompt injection and malicious code.`,
      'Security Protection'
    );

    const trustChoice = await p.select({
      message: 'Do you trust the files and authors in this workspace?',
      options: [
        {
          value: 'trust',
          label: 'Yes, trust this workspace',
          hint: 'Enables full agent tools according to your security mode',
        },
        {
          value: 'restricted',
          label: 'No, run in Restricted Mode',
          hint: 'Strict read-only analysis; file modifications & shell execution are blocked',
        },
        {
          value: 'exit',
          label: 'Exit',
          hint: 'Close Qingmei safely',
        },
      ],
    });

    if (p.isCancel(trustChoice) || trustChoice === 'exit') {
      p.outro(chalk.gray('Exited Qingmei.'));
      process.exit(0);
    }

    if (trustChoice === 'trust') {
      addTrustedWorkspace(currentCwd);
      isTrusted = true;
      p.outro(chalk.green(`✓ Workspace trusted: ${currentCwd}`));
    } else {
      isTrusted = false;
      p.outro(chalk.yellow(`! Running in restricted mode for ${currentCwd}`));
    }
  }

  // 3. Initialize Core Subsystems
  const llmClient = new LLMClient({
    apiKey: providerDef.apiKey || '',
    baseUrl: providerDef.baseUrl || 'https://api.openai.com/v1',
    defaultModel: config.activeModel,
    provider: config.activeProvider,
  });

  const toolRegistry = new ToolRegistry(true);
  const mcpManager = new MCPManager();
  const skillManager = new SkillManager();

  // Connect to background MCP servers
  await mcpManager.connectAll(toolRegistry);

  const agent = new QingmeiAgent({
    workingDirectory: currentCwd,
    securityMode: isTrusted ? (config.securityMode || 'interactive') : 'readonly',
    isWorkspaceTrusted: isTrusted,
    thinkingEffort: config.thinkingEffort || 'medium',
    compactionConfig: config.compaction,
    llmClient,
    activeModel: activeModelMeta,
    skillManager,
    mcpManager,
  });
  agent.dispatcher.registry = toolRegistry;
  const cleanupExitGuards = registerProcessExitGuards(agent);

  const initialUsage = agent.getContextUsage();
  const initialBar = agent.pool.getStatusBarSecondLine(process.stdout.columns || 80);
  const tuiPrompt = new TuiPrompt({
    mode: agent.securityMode,
    model: agent.activeModel,
    cwd: agent.workingDirectory,
    isWorkspaceTrusted: agent.isWorkspaceTrusted,
    thinkingEffort: agent.thinkingEffort,
    contextUsage: initialUsage.display,
    sessionBarText: initialBar,
  });

  // 4. Main REPL loop
  clearTerminal();
  const recentInterrupted = findRecentInterruptedSnapshot(agent.workingDirectory);
  if (recentInterrupted) {
    tuiPrompt.addHistory(chalk.yellow(formatInterruptedSessionNotice(recentInterrupted)));
    tuiPrompt.addHistory('');
  }
  while (true) {
    const currentUsage = agent.getContextUsage();
    const sessionBarText = agent.pool.getStatusBarSecondLine(process.stdout.columns || 80);
    tuiPrompt.updateState(
      agent.securityMode,
      agent.activeModel,
      agent.isWorkspaceTrusted,
      agent.thinkingEffort,
      currentUsage.display,
      sessionBarText
    );

    const input = await tuiPrompt.readLine({
      onEmptyTab: () => {
        const next = agent.pool.nextSession();
        applySwitchedSessionToTui(next, agent, tuiPrompt);
        const usage = agent.getContextUsage();
        const bar = agent.pool.getStatusBarSecondLine(process.stdout.columns || 80);
        tuiPrompt.updateState(
          agent.securityMode,
          agent.activeModel,
          agent.isWorkspaceTrusted,
          agent.thinkingEffort,
          usage.display,
          bar
        );
      },
    });

    if (!input) continue;

    // 1. Record user instruction in history and clear any previous live lines
    tuiPrompt.clearLiveLines();
    tuiPrompt.addHistory(`${chalk.cyan('> ')}${chalk.bold(input)}`);
    tuiPrompt.renderBox('', 0, 0);

    // Handle Shell Passthrough (!<cmd>)
    if (input.startsWith('!')) {
      const rawCmd = input.slice(1).trim();
      if (!rawCmd) {
        continue;
      }

      try {
        const startTime = Date.now();
        tuiPrompt.startSpinner(`Executing: ${rawCmd}...`);
        const output = child_process.execSync(rawCmd, {
          cwd: agent.workingDirectory,
          encoding: 'utf-8',
          timeout: 60000,
          maxBuffer: 10 * 1024 * 1024,
        });
        const elapsed = Date.now() - startTime;
        tuiPrompt.stopSpinner();
        if (output.trim()) {
          tuiPrompt.addHistory(output.trim());
          tuiPrompt.addHistory('');
        }
        tuiPrompt.addHistory(chalk.dim(`[Process exited with 0 (${elapsed}ms)]`));
        tuiPrompt.addHistory('');
      } catch (err: any) {
        tuiPrompt.stopSpinner();
        if (err.stdout && err.stdout.trim()) {
          tuiPrompt.addHistory(err.stdout.trim());
        }
        if (err.stderr && err.stderr.trim()) {
          tuiPrompt.addHistory(chalk.red(err.stderr.trim()));
        } else if (err.message) {
          tuiPrompt.addHistory(chalk.red(`Command failed: ${err.message}`));
        }
        const exitCode = typeof err.status === 'number' ? err.status : 1;
        tuiPrompt.addHistory(chalk.red.dim(`[Process exited with code ${exitCode}]`));
        tuiPrompt.addHistory('');
      }
      tuiPrompt.renderBox('', 0, 0);
      continue;
    }

    // Handle Slash Commands
    if (input.startsWith('/')) {
      const [cmd, ...args] = input.slice(1).split(/\s+/);
      const argStr = args.join(' ').trim();

      try {
        const handled = await handleSlashCommand(cmd, argStr, agent, tuiPrompt);
        if (handled === 'exit') {
          cleanupExitGuards();
          await mcpManager.disconnectAll();
          process.stdout.write('\x1b[2J\x1b[3J\x1b[H\x1b[?25h');
          const exitSummary = formatExitSummary(agent.tracker.getActivitySummary());
          if (exitSummary && process.stdout.isTTY) {
            console.log(chalk.dim(exitSummary));
            console.log('');
          }
          process.exit(0);
        }
      } catch (err: any) {
        tuiPrompt.addHistory(chalk.red(`Error executing slash command: ${err.message}`));
        tuiPrompt.addHistory('');
      } finally {
        process.stdin.resume();
      }
      tuiPrompt.renderBox('', 0, 0);
      continue;
    }

    // Handle Agent Execution (with @mention auto context expansion)
    try {
      let currentReasoning = '';
      let currentText = '';
      let isInterrupted = false;

      const mentionResult = expandMentions(input, agent.workingDirectory);
      const finalPrompt = mentionResult.expandedPrompt;

      if (mentionResult.referencedFiles.length > 0) {
        const fileNames = mentionResult.referencedFiles.map((f) => chalk.cyan(`@${f.relativePath}`)).join(', ');
        tuiPrompt.addHistory(chalk.dim(`[Attached referenced context from: ${fileNames}]`));
      }

      tuiPrompt.startSpinner('Thinking... (Esc / Ctrl+C to stop)');

      const onInterruptKey = (_str: string | undefined, key: readline.Key) => {
        if (!key) return;
        if (key.name === 'escape' || (key.ctrl && key.name === 'c')) {
          isInterrupted = true;
          tuiPrompt.updateSpinner('Stopping generation...');
          agent.abort();
        }
      };

      readline.emitKeypressEvents(process.stdin);
      if (process.stdin.isTTY) {
        process.stdin.setRawMode(true);
      }
      process.stdin.on('keypress', onInterruptKey);

      let reply = '';
      try {
        reply = await agent.run(finalPrompt, {
          onReasoningChunk: (delta) => {
            currentReasoning += delta;
            tuiPrompt.updateSpinner('Thinking (reasoning)... (Esc / Ctrl+C to stop)');
            tuiPrompt.setLiveLines([chalk.gray(`[thinking: ${currentReasoning.trim()}]`)]);
          },
          onTextChunk: (delta) => {
            currentText += delta;
            tuiPrompt.updateSpinner('Generating response... (Esc / Ctrl+C to stop)');
            tuiPrompt.setLiveLines([chalk.white(currentText)]);
          },
          onToolCallStart: (name) => {
            tuiPrompt.setLiveLines([chalk.cyan(`> call: ${name}`)]);
            tuiPrompt.updateSpinner(`Executing tool: ${name}... (Esc / Ctrl+C to stop)`);
          },
          onToolCallResult: (name, _output, durationMs, success) => {
            const statusIcon = success ? chalk.green('✓') : chalk.red('✗');
            const durationStr = chalk.dim(`(${durationMs}ms)`);
            tuiPrompt.setLiveLines([`${statusIcon} ${chalk.dim(name)} ${durationStr}`]);
            tuiPrompt.updateSpinner('Thinking... (Esc / Ctrl+C to stop)');
          },
          onConfirm: async (description, details) => {
            tuiPrompt.stopSpinner();
            tuiPrompt.clearLiveLines();
            process.stdin.removeListener('keypress', onInterruptKey);
            const confirmed =
              details?.diffLines && details.diffLines.length > 0
                ? await tuiPrompt.diffConfirmModal({
                    title: details.title || 'Confirm File Change',
                    summary: details.summary || description,
                    diffLines: details.diffLines,
                    initialValue: true,
                  })
                : await tuiPrompt.confirmModal({
                    title: 'Confirm Tool Action',
                    message: `Allow action: ${description}`,
                    initialValue: true,
                  });
            process.stdin.on('keypress', onInterruptKey);
            tuiPrompt.startSpinner('Executing... (Esc / Ctrl+C to stop)');
            return confirmed;
          },
        });
      } finally {
        process.stdin.removeListener('keypress', onInterruptKey);
      }

      tuiPrompt.stopSpinner();
      tuiPrompt.clearLiveLines();

      const finalOutput = (reply || currentText || '').trim();

      if (isInterrupted) {
        if (finalOutput) {
          tuiPrompt.addHistory(finalOutput);
        }
        tuiPrompt.addHistory(chalk.yellow('Generation stopped by user.'));
        tuiPrompt.addHistory('');
      } else if (finalOutput) {
        tuiPrompt.addHistory(finalOutput);
        tuiPrompt.addHistory('');
      } else if (currentReasoning.trim()) {
        tuiPrompt.addHistory(chalk.gray(currentReasoning.trim()));
        tuiPrompt.addHistory('');
      }

      const lastTurn = agent.tracker.getLastTurn();
      if (lastTurn) {
        tuiPrompt.addHistory(chalk.dim(formatTurnSummary(lastTurn)));
        tuiPrompt.addHistory('');
      }

      const updatedUsage = agent.getContextUsage();
      const updatedBar = agent.pool.getStatusBarSecondLine(process.stdout.columns || 80);
      tuiPrompt.updateState(
        agent.securityMode,
        agent.activeModel,
        agent.isWorkspaceTrusted,
        agent.thinkingEffort,
        updatedUsage.display,
        updatedBar
      );
      tuiPrompt.renderBox('', 0, 0);
    } catch (err: any) {
      tuiPrompt.stopSpinner();
      tuiPrompt.clearLiveLines();
      const isCancelled = err.name === 'AbortError' || err.message?.includes('cancelled') || err.message?.includes('aborted');
      if (!isCancelled) {
        tuiPrompt.addHistory(chalk.red(`Execution Error: ${err.message || String(err)}`));
        tuiPrompt.addHistory('');
      } else {
        tuiPrompt.addHistory(chalk.yellow('Generation stopped by user.'));
        tuiPrompt.addHistory('');
      }
      tuiPrompt.renderBox('', 0, 0);
    }
  }
}
