import path from 'path';
import chalk from 'chalk';
import * as p from '@clack/prompts';
import {
  loadConfig,
  saveConfig,
  getModelMetadata,
  getProviderDefinition,
  getProviderModels,
  openConfigFileInEditor,
  getContextDisplayBadge,
} from '../../config/loader.js';
import { QingmeiAgent } from '../../core/agent.js';
import { LLMClient, parseModelMetadataFromId } from '../../core/llm/client.js';
import { TuiPrompt } from '../ui/prompt.js';
import { clearTerminal } from '../ui/terminal.js';
import { SecurityMode, ThinkingEffort } from '../../config/types.js';
import { SUPPORTED_PROVIDERS, getConfigPath } from '../../config/defaults.js';
import { addTrustedWorkspace, removeTrustedWorkspace } from '../../core/security/trust.js';
import {
  handleNewSession,
  handleSwitchSession,
  handleListSessions,
  handleRenameSession,
  handleCloseSession,
  handleSaveSession,
  handleResumeSession,
  handleRelinkWorkspace,
  handlePruneWorkspaces,
  handleDeleteSession,
  handleExportSession,
  handleQuitWithRunningGuard,
} from './session.js';
import {
  handleKeyCommand,
  handleUpdateKeyFlow,
  handleRemoveKeyFlow,
} from './key.js';
import { handleUsageCommand, handleStatsCommand } from './stats.js';

export async function handleSlashCommand(
  cmd: string,
  arg: string,
  agent: QingmeiAgent,
  tuiPrompt: TuiPrompt
): Promise<string | void> {
  switch (cmd) {
    case 'help': {
      tuiPrompt.addHistory([
        chalk.bold('Available Slash Commands:'),
        `  ${chalk.cyan('/new [name]')}       - Create and switch to a new session`,
        `  ${chalk.cyan('/switch [id]')}     - Switch active session (or press Tab on empty input)`,
        `  ${chalk.cyan('/sessions [relink|prune]')} - List sessions, or relink/prune workspaces`,
        `  ${chalk.cyan('/rename [name]')}   - Rename current active session`,
        `  ${chalk.cyan('/close [id]')}      - Close current or specified session`,
        `  ${chalk.cyan('/save [name]')}     - Save session snapshot to disk`,
        `  ${chalk.cyan('/resume [id|--all]')} - Resume a saved snapshot (--all across workspaces)`,
        `  ${chalk.cyan('/delete [id]')}     - Delete a saved snapshot from disk`,
        `  ${chalk.cyan('/export [id]')}     - Export session to Markdown report`,
        `  ${chalk.cyan('/mode [mode]')}      - Switch mode: interactive, auto, readonly, chat`,
        `  ${chalk.cyan('/model [name]')}     - Switch AI model & provider`,
        `  ${chalk.cyan('/key [provider]')}   - Manage AI provider API keys (view, update, remove)`,
        `  ${chalk.cyan('/effort [level]')}   - Set reasoning effort: off, low, medium, high`,
        `  ${chalk.cyan('/skills')}           - View and toggle active skills`,
        `  ${chalk.cyan('/mcp')}              - Check MCP server connections and tools`,
        `  ${chalk.cyan('/trust [path]')}     - Trust current workspace (enable full tools)`,
        `  ${chalk.cyan('/untrust [path]')}   - Untrust workspace (switch to restricted mode)`,
        `  ${chalk.cyan('/undo [n|list]')}    - Rollback recent file edits/writes in this session`,
        `  ${chalk.cyan('/compact')}          - Compact and optimize context memory`,
        `  ${chalk.cyan('/usage')}            - Show Token consumption and cache hit rate metrics`,
        `  ${chalk.cyan('/stats')}            - Show session activity diagnostics and tool statistics`,
        `  ${chalk.cyan('/clear')}            - Clear screen viewport (retains session memory)`,
        `  ${chalk.cyan('/config')}           - Show current configuration`,
        `  ${chalk.cyan('/help')}             - Show this help message`,
        `  ${chalk.cyan('/exit')} / ${chalk.cyan('/quit')}     - Exit REPL (warns if tasks running)`,
        '',
      ]);
      break;
    }

    case 'new': {
      await handleNewSession(arg, agent, tuiPrompt);
      break;
    }

    case 'switch': {
      await handleSwitchSession(arg, agent, tuiPrompt);
      break;
    }

    case 'sessions': {
      const parts = arg.trim().split(/\s+/).filter(Boolean);
      const sub = parts[0]?.toLowerCase();
      const subArg = parts.slice(1).join(' ');
      if (sub === 'relink') {
        await handleRelinkWorkspace(subArg, agent, tuiPrompt);
      } else if (sub === 'prune') {
        await handlePruneWorkspaces(agent, tuiPrompt);
      } else {
        await handleListSessions(agent, tuiPrompt);
      }
      break;
    }

    case 'rename': {
      await handleRenameSession(arg, agent, tuiPrompt);
      break;
    }

    case 'close': {
      await handleCloseSession(arg, agent, tuiPrompt);
      break;
    }

    case 'save': {
      await handleSaveSession(arg, agent, tuiPrompt);
      break;
    }

    case 'resume': {
      await handleResumeSession(arg, agent, tuiPrompt);
      break;
    }

    case 'delete':
    case 'rm': {
      await handleDeleteSession(arg, agent, tuiPrompt);
      break;
    }

    case 'export': {
      await handleExportSession(arg, agent, tuiPrompt);
      break;
    }

    case 'session': {
      const parts = arg.trim().split(/\s+/).filter(Boolean);
      const sub = parts[0]?.toLowerCase();
      const subArg = parts.slice(1).join(' ');

      if (!sub || sub === 'list') {
        await handleListSessions(agent, tuiPrompt);
      } else if (sub === 'new') {
        await handleNewSession(subArg, agent, tuiPrompt);
      } else if (sub === 'switch') {
        await handleSwitchSession(subArg, agent, tuiPrompt);
      } else if (sub === 'rename') {
        await handleRenameSession(subArg, agent, tuiPrompt);
      } else if (sub === 'close') {
        await handleCloseSession(subArg, agent, tuiPrompt);
      } else if (sub === 'save') {
        await handleSaveSession(subArg, agent, tuiPrompt);
      } else if (sub === 'resume') {
        await handleResumeSession(subArg, agent, tuiPrompt);
      } else if (sub === 'relink') {
        await handleRelinkWorkspace(subArg, agent, tuiPrompt);
      } else if (sub === 'prune') {
        await handlePruneWorkspaces(agent, tuiPrompt);
      } else if (sub === 'delete' || sub === 'rm' || sub === 'remove') {
        await handleDeleteSession(subArg, agent, tuiPrompt);
      } else if (sub === 'export') {
        await handleExportSession(subArg, agent, tuiPrompt);
      } else {
        tuiPrompt.addHistory(
          chalk.yellow(
            `Unknown /session subcommand: "${sub}". Available: new, switch, list, rename, close, save, resume, relink, prune, delete (rm), export`
          )
        );
        tuiPrompt.addHistory('');
      }
      break;
    }

    case 'effort': {
      const validEfforts: ThinkingEffort[] = ['off', 'low', 'medium', 'high'];
      let targetEffort = arg.toLowerCase().trim();
      if (targetEffort === 'med') targetEffort = 'medium';

      if (targetEffort && validEfforts.includes(targetEffort as ThinkingEffort)) {
        const effort = targetEffort as ThinkingEffort;
        agent.setThinkingEffort(effort);
        saveConfig({ thinkingEffort: effort });
        tuiPrompt.updateState(
          agent.securityMode,
          agent.activeModel,
          agent.isWorkspaceTrusted,
          effort,
          agent.getContextUsage().display
        );
        tuiPrompt.addHistory(chalk.green(`✓ Switched reasoning effort to [${effort}]`));
        tuiPrompt.addHistory('');
        break;
      }

      const choice = await tuiPrompt.selectModal({
        title: 'Select Reasoning / Thinking Effort',
        initialValue: agent.thinkingEffort,
        options: [
          {
            value: 'off',
            label: '[off] - Disable thinking',
            hint: 'Fastest response, zero reasoning token overhead',
          },
          {
            value: 'low',
            label: '[low] - Lightweight thinking',
            hint: 'Fast & low latency (~1k tokens)',
          },
          {
            value: 'medium',
            label: '[medium] - Balanced thinking',
            hint: 'Balanced depth & latency (~8k tokens)',
          },
          {
            value: 'high',
            label: '[high] - Deep reasoning',
            hint: 'Maximum reasoning power (~32k tokens)',
          },
        ],
      });

      if (choice) {
        const effort = choice as ThinkingEffort;
        agent.setThinkingEffort(effort);
        saveConfig({ thinkingEffort: effort });
        tuiPrompt.updateState(
          agent.securityMode,
          agent.activeModel,
          agent.isWorkspaceTrusted,
          effort,
          agent.getContextUsage().display
        );
        tuiPrompt.addHistory(chalk.green(`✓ Switched reasoning effort to [${effort}]`));
        tuiPrompt.addHistory('');
      }
      break;
    }

    case 'mode': {
      const validModes: SecurityMode[] = ['interactive', 'auto', 'readonly', 'chat'];
      if (arg && validModes.includes(arg as SecurityMode)) {
        agent.setSecurityMode(arg as SecurityMode);
        saveConfig({ securityMode: arg as SecurityMode });
        tuiPrompt.addHistory(chalk.green(`✓ Switched security mode to [${arg}]`));
        tuiPrompt.addHistory('');
      } else {
        const selected = (await tuiPrompt.selectModal({
          title: 'Select Execution Mode',
          initialValue: agent.securityMode,
          options: [
            { value: 'interactive', label: '[interactive] - Balanced (confirm mutating actions)' },
            { value: 'auto', label: '[auto] - Autonomous (auto-approve all tools)' },
            { value: 'readonly', label: '[readonly] - Read-only analysis (prohibit write/exec)' },
            { value: 'chat', label: '[chat] - Pure chat (zero tool overhead, fast response)' },
          ],
        })) as SecurityMode | null;

        if (selected) {
          agent.setSecurityMode(selected);
          saveConfig({ securityMode: selected });
          tuiPrompt.addHistory(chalk.green(`✓ Switched security mode to [${selected}]`));
          tuiPrompt.addHistory('');
        }
      }
      break;
    }

    case 'key':
    case 'apikey': {
      await handleKeyCommand(arg, agent, tuiPrompt);
      break;
    }

    case 'model': {
      if (arg) {
        const config = loadConfig();
        const found = getModelMetadata(arg, undefined, config);
        const targetProvider = found.provider || agent.activeModel.provider || config.activeProvider;
        agent.setModel(arg, targetProvider);
        saveConfig({ activeModel: arg, activeProvider: targetProvider });
        tuiPrompt.addHistory(chalk.green(`✓ Switched model to [${arg}] (${targetProvider})`));
        tuiPrompt.addHistory('');
      } else {
        const config = loadConfig();
        const currentProvider = config.activeProvider;

        const providerOptions = SUPPORTED_PROVIDERS.map((pDef) => {
          const isCurrent = pDef.id === currentProvider;
          const isConfigured = Boolean(config.providers[pDef.id]?.apiKey || !pDef.requiresApiKey);
          const status = isConfigured ? chalk.green('configured') : chalk.gray('unconfigured');
          const currentBadge = isCurrent ? chalk.cyanBright(' (current)') : '';
          const tag1M = pDef.is1MSupported ? chalk.yellowBright(' [1M]') : '';
          return {
            value: pDef.id,
            label: `${pDef.name}${currentBadge}`,
            hint: `${tag1M} ${status}`.trim(),
          };
        });

        const selectedProvider = await tuiPrompt.selectModal({
          title: 'Select AI Model Provider',
          options: providerOptions,
          initialValue: currentProvider,
        });

        if (!selectedProvider) {
          break;
        }

        const pDef = getProviderDefinition(selectedProvider);
        const provConf = config.providers[selectedProvider] || {};
        const apiKey = provConf.apiKey;

        if (pDef?.requiresApiKey && !apiKey) {
          await handleUpdateKeyFlow(selectedProvider, undefined, agent, tuiPrompt);
          break;
        } else if (pDef?.requiresApiKey && apiKey) {
          const providerAction = await tuiPrompt.selectModal({
            title: `Provider: ${pDef.name}`,
            options: [
              {
                value: 'select_model',
                label: `[ Select Model ]`,
                hint: `Choose model for ${pDef.name}`,
              },
              {
                value: 'update_key',
                label: `Update API Key`,
                hint: `Modify key for ${pDef.name}`,
              },
              {
                value: 'remove_key',
                label: chalk.redBright(`Remove API Key`),
                hint: `Unbind key for ${pDef.name}`,
              },
            ],
            initialValue: 'select_model',
          });

          if (!providerAction) {
            break;
          }

          if (providerAction === 'update_key') {
            await handleUpdateKeyFlow(selectedProvider, undefined, agent, tuiPrompt);
            break;
          } else if (providerAction === 'remove_key') {
            await handleRemoveKeyFlow(selectedProvider, agent, tuiPrompt);
            break;
          }
        }

        const providerModels = getProviderModels(selectedProvider, config);

        const modelChoices: Array<{ value: string; label: string; hint?: string }> = providerModels.map((m) => {
          const badge = getContextDisplayBadge(m);
          const tag = badge
            ? m.is1MContext
              ? chalk.yellowBright(`[${badge}]`)
              : chalk.dim(`[${badge}]`)
            : '';
          const reasoningTag = m.supportsReasoning ? chalk.magenta(' [reasoning]') : '';
          const toolsTag = m.supportsTools ? chalk.blue(' [tools]') : '';
          const hintParts = [tag, reasoningTag, toolsTag].filter(Boolean);
          return {
            value: m.id,
            label: m.name || m.id,
            hint: hintParts.join('').trim() || undefined,
          };
        });

        let selectedModel: string | null = null;

        if (modelChoices.length > 0) {
          selectedModel = await tuiPrompt.selectModal({
            title: `Select Model for ${pDef?.name || selectedProvider}`,
            options: modelChoices,
            initialValue: modelChoices[0]?.value,
          });

          if (!selectedModel) {
            break;
          }
        } else {
          const textInput = await tuiPrompt.textModal({
            title: `Enter Model ID for ${pDef?.name || selectedProvider}`,
            placeholder: 'e.g. gpt-4o or claude-3-5-sonnet',
          });

          if (!textInput) {
            break;
          }
          selectedModel = textInput.trim();
        }

        const modelsToSave = providerModels.map((m) => ({
          id: m.id,
          name: m.name || m.id,
          context: m.context || (m.is1MContext ? '1M' : `${Math.round(m.contextWindow / 1000)}k`),
          contextWindow: m.contextWindow,
          is1MContext: m.is1MContext,
          supportsTools: m.supportsTools,
          supportsReasoning: m.supportsReasoning,
        }));

        if (!modelsToSave.some((m) => m.id === selectedModel)) {
          const meta = parseModelMetadataFromId(selectedModel, selectedProvider);
          modelsToSave.push({
            id: selectedModel,
            name: selectedModel,
            context: meta.context || (meta.is1MContext ? '1M' : `${Math.round(meta.contextWindow / 1000)}k`),
            contextWindow: meta.contextWindow,
            is1MContext: meta.is1MContext,
            supportsTools: meta.supportsTools,
            supportsReasoning: meta.supportsReasoning,
          });
        }

        saveConfig({
          activeProvider: selectedProvider,
          activeModel: selectedModel,
          providers: {
            [selectedProvider]: {
              apiKey: apiKey || provConf.apiKey,
              defaultModel: selectedModel,
              baseUrl: provConf.baseUrl || pDef?.defaultBaseUrl,
              models: modelsToSave,
            },
          },
        });

        agent.setModel(selectedModel, selectedProvider);
        const updatedConf = loadConfig();
        const updatedPConf = updatedConf.providers[selectedProvider] || {};
        agent.setLLMClient(
          new LLMClient({
            apiKey: updatedPConf.apiKey || '',
            baseUrl: updatedPConf.baseUrl || pDef?.defaultBaseUrl || 'https://api.openai.com/v1',
            defaultModel: selectedModel,
            provider: selectedProvider,
          })
        );

        tuiPrompt.addHistory(chalk.green(`✓ Switched model to [${selectedModel}] (${selectedProvider})`));
        tuiPrompt.addHistory('');
        clearTerminal();
      }
      break;
    }

    case 'skills': {
      const allSkills = agent.skillManager.getAllSkills();
      if (allSkills.length === 0) {
        tuiPrompt.addHistory(chalk.gray('No skills found in ~/.qingmei/skills'));
        tuiPrompt.addHistory('');
        break;
      }

      const selected = (await p.multiselect({
        message: 'Toggle active skills:',
        options: allSkills.map((s) => ({
          value: s.metadata.name,
          label: `${s.metadata.name} (${s.source})`,
          hint: s.metadata.description,
        })),
        initialValues: agent.skillManager.getActiveSkills().map((s) => s.metadata.name),
      })) as string[];

      if (!p.isCancel(selected)) {
        const selectedSet = new Set(selected);
        for (const s of allSkills) {
          if (selectedSet.has(s.metadata.name)) {
            agent.skillManager.enableSkill(s.metadata.name);
          } else {
            agent.skillManager.disableSkill(s.metadata.name);
          }
        }
        tuiPrompt.addHistory(chalk.green(`✓ Updated active skills: ${Array.from(selectedSet).join(', ') || 'none'}`));
        tuiPrompt.addHistory('');
      }
      clearTerminal();
      break;
    }

    case 'mcp': {
      const infos = await agent.mcpManager.getServerInfos();
      const mcpLines = [chalk.bold('MCP Servers:')];
      if (infos.length === 0) {
        mcpLines.push(chalk.gray('  No MCP servers configured in ~/.qingmei/mcp.json'));
      } else {
        for (const s of infos) {
          const lat = s.latencyMs ? ` (${s.latencyMs}ms)` : '';
          mcpLines.push(`  * ${s.name} [${s.transportType}] [${s.status}]${lat} - ${s.toolCount} tools`);
        }
      }
      mcpLines.push('');
      tuiPrompt.addHistory(mcpLines);
      break;
    }

    case 'trust': {
      const targetDir = arg ? path.resolve(arg) : agent.workingDirectory;
      addTrustedWorkspace(targetDir);
      agent.setWorkspaceTrusted(true);
      const conf = loadConfig();
      agent.setSecurityMode(conf.securityMode || 'interactive');
      tuiPrompt.updateState(
        agent.securityMode,
        agent.activeModel,
        true,
        agent.thinkingEffort,
        agent.getContextUsage().display
      );
      tuiPrompt.addHistory(chalk.green(`✓ Trusted workspace: ${targetDir} (full tools enabled in [${agent.securityMode}] mode)`));
      tuiPrompt.addHistory('');
      clearTerminal();
      break;
    }

    case 'untrust': {
      const targetDir = arg ? path.resolve(arg) : agent.workingDirectory;
      removeTrustedWorkspace(targetDir);
      agent.setWorkspaceTrusted(false);
      agent.setSecurityMode('readonly');
      tuiPrompt.updateState(
        agent.securityMode,
        agent.activeModel,
        false,
        agent.thinkingEffort,
        agent.getContextUsage().display
      );
      tuiPrompt.addHistory(chalk.yellow(`! Untrusted workspace: ${targetDir} (switched to restricted [readonly] mode)`));
      tuiPrompt.addHistory('');
      clearTerminal();
      break;
    }

    case 'undo': {
      const subArg = arg.trim().toLowerCase();
      const changes = agent.fileChanges.list();

      if (changes.length === 0) {
        tuiPrompt.addHistory(chalk.gray('No file changes recorded in this session to undo.'));
        tuiPrompt.addHistory('');
        break;
      }

      if (subArg === 'list') {
        const listLines = [chalk.bold(`Recorded File Changes (${changes.length}, newest first):`)];
        const reversed = [...changes].reverse();
        reversed.forEach((rec, idx) => {
          const actionTag = rec.existedBefore ? 'modified' : 'created';
          listLines.push(
            `  ${chalk.cyan(`#${idx + 1}`)} ${rec.displayPath} ${chalk.dim(`[${rec.toolName}, ${actionTag}]`)}`
          );
        });
        listLines.push(chalk.dim('  Tip: Run "/undo" to revert the latest change, or "/undo <count>".'));
        listLines.push('');
        tuiPrompt.addHistory(listLines);
        break;
      }

      const count = subArg ? parseInt(subArg, 10) : 1;
      if (isNaN(count) || count < 1) {
        tuiPrompt.addHistory(chalk.yellow(`Invalid argument "${arg}". Use "/undo", "/undo <count>", or "/undo list".`));
        tuiPrompt.addHistory('');
        break;
      }

      const results = agent.undoLastFileChanges(count);
      const outLines: string[] = [];
      for (const r of results) {
        if (r.ok) {
          const verb = r.action === 'deleted' ? 'Removed newly created file' : 'Restored file';
          outLines.push(chalk.green(`✓ ${verb}: ${r.displayPath}`));
        } else {
          outLines.push(chalk.red(`✗ Failed to undo ${r.displayPath}: ${r.error}`));
        }
      }
      outLines.push(chalk.dim(`Remaining undo stack: ${agent.fileChanges.count} change(s)`));
      outLines.push('');
      tuiPrompt.addHistory(outLines);
      break;
    }

    case 'compact': {
      tuiPrompt.startSpinner('Compacting context memory...');
      let result;
      try {
        result = await agent.compactSessionSmart();
      } finally {
        tuiPrompt.stopSpinner();
      }
      const currentUsage = agent.getContextUsage();
      tuiPrompt.updateState(
        agent.securityMode,
        agent.activeModel,
        agent.isWorkspaceTrusted,
        agent.thinkingEffort,
        currentUsage.display
      );
      if (result.summarizedMessagesCount > 0 || result.foldedToolOutputsCount > 0) {
        const modeTag = result.mode === 'llm' ? 'Smart LLM' : 'Heuristic fallback';
        tuiPrompt.addHistory(
          chalk.green(
            `Context compacted [${modeTag}]: saved ~${result.savedTokens} tokens (${result.summarizedMessagesCount} messages summarized, ${result.foldedToolOutputsCount} tool outputs folded).`
          )
        );
      } else {
        tuiPrompt.addHistory(
          chalk.cyan(`Context is already compact and optimized (Usage: ${currentUsage.display}).`)
        );
      }
      tuiPrompt.addHistory('');
      break;
    }

    case 'usage': {
      await handleUsageCommand(arg, agent, tuiPrompt);
      break;
    }

    case 'stats': {
      await handleStatsCommand(arg, agent, tuiPrompt);
      break;
    }

    case 'clear': {
      clearTerminal();
      tuiPrompt.clearHistory();
      break;
    }

    case 'config': {
      if (arg === 'edit') {
        openConfigFileInEditor();
        const reloaded = loadConfig();
        agent.setModel(reloaded.activeModel, reloaded.activeProvider);
        const pConf = reloaded.providers[reloaded.activeProvider] || {};
        agent.setLLMClient(
          new LLMClient({
            apiKey: pConf.apiKey || '',
            baseUrl: pConf.baseUrl || 'https://api.openai.com/v1',
            defaultModel: reloaded.activeModel,
            provider: reloaded.activeProvider,
          })
        );
        tuiPrompt.addHistory(chalk.green(`✓ Reloaded configuration (~/.qingmei/config.json)`));
        tuiPrompt.addHistory('');
        clearTerminal();
        break;
      }

      const conf = loadConfig();
      tuiPrompt.addHistory([
        chalk.bold('Qingmei Global Configuration:'),
        chalk.dim(`Config file: ${getConfigPath()}`),
        `  Active Provider: ${chalk.cyan(conf.activeProvider)}`,
        `  Active Model:    ${chalk.cyan(conf.activeModel)}`,
        `  Security Mode:   ${chalk.cyan(conf.securityMode)}`,
        chalk.dim('  Tip: Use "/config edit" to edit config.json in your editor.'),
        '',
      ]);
      break;
    }

    case 'exit':
    case 'quit': {
      const canExit = await handleQuitWithRunningGuard(agent, tuiPrompt);
      if (canExit) {
        return 'exit';
      }
      break;
    }

    default:
      tuiPrompt.addHistory(chalk.yellow(`Unknown command: /${cmd}. Type /help for available commands.`));
      tuiPrompt.addHistory('');
      break;
  }
}
