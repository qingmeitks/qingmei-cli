import {
  loadConfig,
  isConfigured,
  getModelMetadata,
} from '../config/loader.js';
import { SecurityMode, ThinkingEffort } from '../config/types.js';
import { QingmeiAgent } from '../core/agent.js';
import { LLMClient } from '../core/llm/client.js';
import { TokenUsage } from '../core/llm/types.js';
import { expandMentions } from '../core/context/mention.js';
import { isWorkspaceTrusted } from '../core/security/trust.js';
import { ToolRegistry } from '../tools/registry.js';
import { MCPManager } from '../mcp/manager.js';
import { SkillManager } from '../skills/manager.js';

export interface HeadlessToolCallRecord {
  name: string;
  success: boolean;
  durationMs: number;
}

export interface HeadlessResult {
  exitCode: number;
  ok: boolean;
  reply: string;
  provider: string;
  model: string;
  mode: SecurityMode;
  durationMs: number;
  usage?: TokenUsage;
  toolCalls: HeadlessToolCallRecord[];
  error?: string;
}

export interface HeadlessOptions {
  prompt?: string;
  stdinContent?: string;
  json?: boolean;
  mode?: SecurityMode;
  model?: string;
  provider?: string;
  effort?: ThinkingEffort;
  workingDirectory?: string;
  /** Optional injected agent for testing or programmatic embedding */
  agent?: QingmeiAgent;
  stdout?: (chunk: string) => void;
  stderr?: (chunk: string) => void;
}

export function combinePromptAndStdin(prompt?: string, stdinContent?: string): string {
  const cleanPrompt = (prompt || '').trim();
  const cleanStdin = (stdinContent || '').trim();

  if (cleanPrompt && cleanStdin) {
    return `${cleanPrompt}\n\n---\nPiped Input:\n${cleanStdin}`;
  }
  return cleanPrompt || cleanStdin;
}

export async function readPipedStdin(): Promise<string> {
  if (process.stdin.isTTY) {
    return '';
  }

  return new Promise<string>((resolve, reject) => {
    const chunks: Buffer[] = [];
    process.stdin.on('data', (chunk) => {
      chunks.push(Buffer.isBuffer(chunk) ? chunk : Buffer.from(String(chunk), 'utf-8'));
    });
    process.stdin.on('end', () => {
      resolve(Buffer.concat(chunks).toString('utf-8'));
    });
    process.stdin.on('error', reject);
  });
}

export async function runHeadless(options: HeadlessOptions): Promise<HeadlessResult> {
  const writeOut = options.stdout || ((s: string) => process.stdout.write(s));
  const writeErr = options.stderr || ((s: string) => process.stderr.write(s));
  const startTime = Date.now();

  const combinedInput = combinePromptAndStdin(options.prompt, options.stdinContent);
  if (!combinedInput) {
    const errResult: HeadlessResult = {
      exitCode: 1,
      ok: false,
      reply: '',
      provider: options.provider || '',
      model: options.model || '',
      mode: options.mode || 'readonly',
      durationMs: Date.now() - startTime,
      toolCalls: [],
      error: 'No prompt or piped stdin input provided.',
    };
    if (options.json) {
      writeOut(JSON.stringify(errResult, null, 2) + '\n');
    } else {
      writeErr(`Error: ${errResult.error}\n`);
    }
    return errResult;
  }

  let agent = options.agent;
  let ownedMcpManager: MCPManager | undefined;

  if (!agent) {
    if (!isConfigured() && !options.provider) {
      const errResult: HeadlessResult = {
        exitCode: 1,
        ok: false,
        reply: '',
        provider: '',
        model: '',
        mode: options.mode || 'readonly',
        durationMs: Date.now() - startTime,
        toolCalls: [],
        error: 'No active AI provider configured. Run "qingmei config init" or set provider API key environment variables.',
      };
      if (options.json) {
        writeOut(JSON.stringify(errResult, null, 2) + '\n');
      } else {
        writeErr(`Error: ${errResult.error}\n`);
      }
      return errResult;
    }

    const config = loadConfig();
    const activeProvider = options.provider || config.activeProvider;
    const providerDef = config.providers[activeProvider] || {};
    const activeModelId = options.model || (options.provider ? providerDef.defaultModel : config.activeModel) || config.activeModel;
    const activeModelMeta = getModelMetadata(activeModelId, activeProvider, config);
    const cwd = options.workingDirectory || process.cwd();
    const isTrusted = isWorkspaceTrusted(cwd, config.trustedWorkspaces);

    // Safe default in headless mode: readonly unless explicitly overridden with auto/chat
    const requestedMode: SecurityMode = options.mode || 'readonly';
    const effectiveMode: SecurityMode =
      !isTrusted && requestedMode !== 'chat' && requestedMode !== 'readonly'
        ? 'readonly'
        : requestedMode;

    const llmClient = new LLMClient({
      apiKey: providerDef.apiKey || '',
      baseUrl: providerDef.baseUrl || 'https://api.openai.com/v1',
      defaultModel: activeModelId,
      provider: activeProvider,
    });

    const toolRegistry = new ToolRegistry(true);
    ownedMcpManager = new MCPManager();
    const skillManager = new SkillManager();
    await ownedMcpManager.connectAll(toolRegistry);

    agent = new QingmeiAgent({
      workingDirectory: cwd,
      securityMode: effectiveMode,
      isWorkspaceTrusted: isTrusted,
      thinkingEffort: options.effort || config.thinkingEffort || 'medium',
      compactionConfig: config.compaction,
      llmClient,
      activeModel: activeModelMeta,
      skillManager,
      mcpManager: ownedMcpManager,
    });
    agent.dispatcher.registry = toolRegistry;
  }

  const toolCalls: HeadlessToolCallRecord[] = [];
  let streamedAnyText = false;
  let lastUsage: TokenUsage | undefined;

  try {
    const mentionResult = expandMentions(combinedInput, agent.workingDirectory);
    const reply = await agent.run(mentionResult.expandedPrompt, {
      onTextChunk: (delta) => {
        if (!options.json) {
          streamedAnyText = true;
          writeOut(delta);
        }
      },
      onToolCallResult: (name, _output, durationMs, success) => {
        toolCalls.push({ name, success, durationMs });
      },
      onConfirm: async () => {
        // Non-interactive headless mode never blocks waiting for TTY input
        return false;
      },
      onTurnCompleted: (stats) => {
        lastUsage = stats.usage;
      },
    });

    const durationMs = Date.now() - startTime;
    const finalReply = reply || '';

    const result: HeadlessResult = {
      exitCode: 0,
      ok: true,
      reply: finalReply,
      provider: agent.llmClient.config.provider,
      model: agent.activeModel.id,
      mode: agent.securityMode,
      durationMs,
      usage: lastUsage,
      toolCalls,
    };

    if (options.json) {
      writeOut(JSON.stringify(result, null, 2) + '\n');
    } else if (!streamedAnyText && finalReply) {
      writeOut(finalReply + (finalReply.endsWith('\n') ? '' : '\n'));
    } else if (streamedAnyText && !finalReply.endsWith('\n')) {
      writeOut('\n');
    }

    return result;
  } catch (err: any) {
    const durationMs = Date.now() - startTime;
    const errorMsg = err?.message || String(err);
    const result: HeadlessResult = {
      exitCode: 1,
      ok: false,
      reply: '',
      provider: agent.llmClient.config.provider,
      model: agent.activeModel.id,
      mode: agent.securityMode,
      durationMs,
      usage: lastUsage,
      toolCalls,
      error: errorMsg,
    };

    if (options.json) {
      writeOut(JSON.stringify(result, null, 2) + '\n');
    } else {
      writeErr(`Error: ${errorMsg}\n`);
    }
    return result;
  } finally {
    if (ownedMcpManager) {
      await ownedMcpManager.disconnectAll();
    }
  }
}
