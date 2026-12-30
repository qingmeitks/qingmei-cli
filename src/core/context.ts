import { ChatMessage } from './llm/types.js';
import { ModelMetadata, CompactionConfig } from '../config/types.js';
import { SkillManager } from '../skills/manager.js';
import {
  compactDialogueHistory,
  compactDialogueHistoryWithLLM,
  sanitizeMessageSequence,
  CompactionResult,
} from './context/compressor.js';
import {
  loadLayeredInstructions,
  discoverGlobalInstructions,
  discoverProjectInstructions,
  formatInstructionSources,
  LoadedInstructions,
  InstructionSource,
  InstructionScope,
  LoadInstructionsOptions,
} from './context/instructions.js';
import type { LLMClient } from './llm/client.js';

export type {
  LoadedInstructions,
  InstructionSource,
  InstructionScope,
  LoadInstructionsOptions,
};
export {
  loadLayeredInstructions,
  discoverGlobalInstructions,
  discoverProjectInstructions,
  formatInstructionSources,
  truncateUtf8ByBytes,
  AGENTS_FILE_CANDIDATES,
  GLOBAL_INSTRUCTION_CANDIDATES,
  DEFAULT_INSTRUCTIONS_MAX_BYTES,
} from './context/instructions.js';

export interface ContextOptions {
  workingDirectory: string;
  activeModel: ModelMetadata;
  skillManager?: SkillManager;
  compactionConfig?: CompactionConfig;
}

export interface ContextUsage {
  usedTokens: number;
  totalTokens: number;
  percentage: number;
  display: string;
}

export function estimateTokenCount(text: string): number {
  if (!text) return 0;
  // Match CJK characters
  const cjkMatches = text.match(/[\u4e00-\u9fa5\u3040-\u30ff\uac00-\ud7af]/g);
  const cjkCount = cjkMatches ? cjkMatches.length : 0;

  // Non-CJK text
  const nonCjkText = text.replace(/[\u4e00-\u9fa5\u3040-\u30ff\uac00-\ud7af]/g, ' ');
  const words = nonCjkText.trim().split(/\s+/).filter(Boolean);

  const wordTokens = words.reduce((acc, word) => {
    if (word.length > 8) {
      return acc + Math.ceil(word.length / 3.5);
    }
    return acc + 1.2;
  }, 0);

  return Math.ceil(cjkCount * 1.3 + wordTokens);
}

export function formatTokenNumber(num: number): string {
  if (num < 1000) return `${num}`;
  if (num < 1000000) {
    const k = (num / 1000).toFixed(1);
    return k.endsWith('.0') ? `${parseInt(k, 10)}k` : `${k}k`;
  }
  const m = (num / 1000000).toFixed(2);
  return m.endsWith('.00') ? `${parseInt(m, 10)}M` : `${m}M`;
}

export class ContextManager {
  private options: ContextOptions;

  constructor(options: ContextOptions) {
    this.options = options;
  }

  updateModel(model: ModelMetadata): void {
    this.options.activeModel = model;
  }

  updateCompactionConfig(config: CompactionConfig): void {
    this.options.compactionConfig = config;
  }

  /**
   * Calculate current context usage based on system prompt and session history
   */
  getContextUsage(history: ChatMessage[] = []): ContextUsage {
    const preparedMessages = this.prepareMessages(history);
    let totalCharsTokens = 0;

    for (const msg of preparedMessages) {
      // 4 tokens overhead per message (role, structure)
      totalCharsTokens += 4;
      if (msg.content) {
        totalCharsTokens += estimateTokenCount(msg.content);
      }
      if (msg.reasoning_content) {
        totalCharsTokens += estimateTokenCount(msg.reasoning_content);
      }
      if (msg.tool_calls) {
        for (const tc of msg.tool_calls) {
          totalCharsTokens +=
            estimateTokenCount(tc.function.name) + estimateTokenCount(tc.function.arguments) + 6;
        }
      }
    }

    const totalBudget = this.options.activeModel.contextWindow || 200000;
    const percentage = totalBudget > 0 ? (totalCharsTokens / totalBudget) * 100 : 0;

    const usedDisplay = formatTokenNumber(totalCharsTokens);
    const totalDisplay = this.options.activeModel.is1MContext
      ? '1M'
      : formatTokenNumber(totalBudget);

    const pctDisplay = percentage < 0.1 ? '<0.1%' : `${percentage.toFixed(1)}%`;

    return {
      usedTokens: totalCharsTokens,
      totalTokens: totalBudget,
      percentage,
      display: `${usedDisplay}/${totalDisplay} (${pctDisplay})`,
    };
  }

  /**
   * Load layered global and project instruction files with deduplication and byte budget.
   */
  getLoadedInstructions(): LoadedInstructions {
    return loadLayeredInstructions(this.options.workingDirectory);
  }

  /**
   * Read global user constraints from ~/.qingmei/QINGMEI.md and ~/.qingmei/AGENTS.md
   */
  readGlobalInstructions(): string | null {
    return formatInstructionSources(discoverGlobalInstructions());
  }

  /**
   * Read project-level constraints from project root down to workingDirectory
   */
  readProjectInstructions(): string | null {
    return formatInstructionSources(
      discoverProjectInstructions(this.options.workingDirectory).sources
    );
  }

  /**
   * Cache-Friendly System Prompt Assembly:
   * Aligns static and high-value invariant directives in the leading tokens to maximize KV Cache hit.
   */
  buildSystemPrompt(): string {
    const cwd = this.options.workingDirectory;
    const model = this.options.activeModel;

    const parts: string[] = [
      `You are Qingmei (青袂), a powerful autonomous AI Agent CLI operating in the user's terminal environment.`,

      ``,
      `# Base Operational Directives:`,
      `1. Be precise, truthful, and helpful. Use clear, concise markdown formatting.`,
      `2. When using tools, inspect outputs carefully and handle edge cases or errors intelligently.`,
      `3. For file operations, prefer reading relevant lines before editing.`,
      `4. Avoid verbose pleasantries; focus directly on solving the user's request.`,
    ];

    const loaded = this.getLoadedInstructions();

    // 1. Inject Global Instructions (~/.qingmei/QINGMEI.md and/or ~/.qingmei/AGENTS.md)
    const globalInstructions = formatInstructionSources(loaded.globalSources);
    if (globalInstructions) {
      const label = loaded.globalSources.map((s) => s.displayPath).join(', ');
      parts.push(``);
      parts.push(`# Global User Directives (${label}):`);
      parts.push(globalInstructions);
    }

    // 2. Inject Project Instructions (hierarchical AGENTS.md from project root to cwd)
    const projectInstructions = formatInstructionSources(loaded.projectSources);
    if (projectInstructions) {
      parts.push(``);
      parts.push(`# Project Guidelines (AGENTS.md):`);
      if (loaded.projectSources.length > 1) {
        parts.push(
          `Note: Multiple project instruction files were discovered from project root to current directory; later (closer) files take precedence.`
        );
      }
      parts.push(projectInstructions);
    }

    // 3. Inject Active Domain Skills
    if (this.options.skillManager) {
      const skillsSection = this.options.skillManager.buildSystemPromptSection();
      if (skillsSection) {
        parts.push(``);
        parts.push(skillsSection);
      }
    }

    // 4. Runtime & Environment Context
    parts.push(``);
    parts.push(`# Runtime Environment & Model Information:`);
    parts.push(`- Working Directory: ${cwd}`);
    parts.push(`- Active Provider: ${model.provider || 'default'}`);
    parts.push(`- Active Model: ${model.id} (${model.name || model.id}) [${model.is1MContext ? '1M Context' : `${Math.round((model.contextWindow || 200000) / 1000)}k Context`}]`);
    parts.push(`- Slash Commands available to user: /help, /mode, /model, /key, /sessions, /effort, /compact, /skills, /mcp, /exit`);
    parts.push(`- Note: When answering questions about your current model, provider, available models, or CLI commands, directly use the runtime metadata provided here without inspecting workspace files or running shell commands.`);

    return parts.join('\n');
  }

  /**
   * Run explicit manual or auto heuristic compaction on dialogue history
   */
  compactHistory(history: ChatMessage[]): CompactionResult {
    const recentWindow = this.options.compactionConfig?.recentWindowMessages ?? 10;
    const maxToolChars = this.options.compactionConfig?.maxToolOutputChars ?? 1500;
    return compactDialogueHistory(history, recentWindow, maxToolChars);
  }

  /**
   * Run LLM-driven semantic compaction with automatic fallback to heuristic extraction
   */
  async compactHistorySmart(
    history: ChatMessage[],
    llmClient: Pick<LLMClient, 'chat'>,
    signal?: AbortSignal
  ): Promise<CompactionResult> {
    const recentWindow = this.options.compactionConfig?.recentWindowMessages ?? 10;
    const maxToolChars = this.options.compactionConfig?.maxToolOutputChars ?? 1500;
    return compactDialogueHistoryWithLLM(history, llmClient, {
      model: this.options.activeModel.id,
      recentWindow,
      maxToolOutputChars: maxToolChars,
      signal,
    });
  }

  /**
   * Determine whether dialogue history has crossed the auto-compaction threshold.
   */
  shouldAutoCompact(history: ChatMessage[]): boolean {
    const compaction = this.options.compactionConfig;
    if (compaction && compaction.enabled === false) {
      return false;
    }

    const recentWindow = compaction?.recentWindowMessages ?? 10;
    if (history.length <= recentWindow) {
      return false;
    }

    const thresholdPct = compaction?.thresholdPercentage ?? 60;
    const is1M = this.options.activeModel.is1MContext;
    const currentTokens = history.reduce((acc, m) => acc + estimateTokenCount(m.content || ''), 0);
    const totalBudget = this.options.activeModel.contextWindow || 200000;
    const usagePct = totalBudget > 0 ? (currentTokens / totalBudget) * 100 : 0;

    return usagePct >= thresholdPct || (!is1M && history.length > 30);
  }

  /**
   * Prepare cache-friendly message payload.
   * Keeps historical prefix strictly immutable below the compaction threshold so
   * server-side Prompt Cache / KV Cache hits remain maximized across turns.
   */
  prepareMessages(history: ChatMessage[]): ChatMessage[] {
    const systemPrompt = this.buildSystemPrompt();

    const systemMessage: ChatMessage = {
      role: 'system',
      content: systemPrompt,
    };

    if (this.shouldAutoCompact(history)) {
      const compacted = this.compactHistory(history);
      return [systemMessage, ...sanitizeMessageSequence(compacted.compactedMessages)];
    }

    return [systemMessage, ...sanitizeMessageSequence(history)];
  }
}

