import { ChatMessage } from '../llm/types.js';
import { estimateTokenCount } from '../context.js';
import type { LLMClient } from '../llm/client.js';

export interface CompactionResult {
  compactedMessages: ChatMessage[];
  savedTokens: number;
  foldedToolOutputsCount: number;
  summarizedMessagesCount: number;
  mode?: 'llm' | 'heuristic';
}

/**
 * Micro-Compaction: Fold overly large tool execution outputs in older history turns.
 * Retains high-level heads and tails while omitting repetitive intermediate log streams.
 */
export function foldToolOutputs(
  messages: ChatMessage[],
  maxChars = 1500,
  recentPreserveCount = 6
): { messages: ChatMessage[]; foldedCount: number; savedChars: number } {
  if (messages.length <= recentPreserveCount) {
    return { messages: [...messages], foldedCount: 0, savedChars: 0 };
  }

  let foldedCount = 0;
  let savedChars = 0;
  const boundaryIndex = messages.length - recentPreserveCount;

  const result: ChatMessage[] = messages.map((msg, idx) => {
    // Only fold messages outside the recent window
    if (idx >= boundaryIndex) return msg;

    if (msg.role === 'tool' && msg.content && msg.content.length > maxChars) {
      const originalLen = msg.content.length;
      const headLen = Math.floor(maxChars * 0.4);
      const tailLen = Math.floor(maxChars * 0.4);
      const omittedChars = originalLen - headLen - tailLen;

      const head = msg.content.slice(0, headLen);
      const tail = msg.content.slice(-tailLen);
      const foldedContent = `${head}\n\n... [Output Folded: ${omittedChars} characters omitted for cache & context compaction] ...\n\n${tail}`;

      foldedCount++;
      savedChars += omittedChars;

      return {
        ...msg,
        content: foldedContent,
      };
    }

    return msg;
  });

  return { messages: result, foldedCount, savedChars };
}

/**
 * Find a safe split index that never severs an assistant(tool_calls) message from
 * its corresponding tool response messages.
 */
export function findSafeSplitIndex(messages: ChatMessage[], desiredSplitIndex: number): number {
  let splitIndex = Math.max(0, Math.min(desiredSplitIndex, messages.length));

  // If the first message of the recent window is a tool response, walk backward
  // to include its originating assistant(tool_calls) message in the recent window.
  while (splitIndex > 0 && messages[splitIndex]?.role === 'tool') {
    splitIndex--;
  }

  // If the message right before splitIndex is an assistant with tool_calls whose
  // tool responses were kept in recentMessages, move that assistant into recentMessages too.
  if (
    splitIndex > 0 &&
    messages[splitIndex - 1]?.role === 'assistant' &&
    messages[splitIndex - 1]?.tool_calls &&
    messages[splitIndex - 1].tool_calls!.length > 0 &&
    messages[splitIndex]?.role === 'tool'
  ) {
    splitIndex--;
  }

  return splitIndex;
}

/**
 * Sanitize message sequence so providers never receive malformed assistant messages
 * or orphaned tool responses lacking a preceding assistant(tool_calls).
 */
export function sanitizeMessageSequence(messages: ChatMessage[]): ChatMessage[] {
  const result: ChatMessage[] = [];
  const activeToolCallIds = new Set<string>();

  for (const m of messages) {
    if (m.role === 'assistant') {
      activeToolCallIds.clear();
      const hasTools = Boolean(m.tool_calls && m.tool_calls.length > 0);
      if (hasTools) {
        for (const tc of m.tool_calls!) {
          if (tc.id) activeToolCallIds.add(tc.id);
        }
        result.push(m);
      } else if (!m.content) {
        result.push({
          ...m,
          content: m.reasoning_content ? '[Interrupted]' : '[No response]',
        });
      } else {
        result.push(m);
      }
      continue;
    }

    if (m.role === 'tool') {
      if (m.tool_call_id && activeToolCallIds.has(m.tool_call_id)) {
        result.push(m);
      } else if (!m.tool_call_id && activeToolCallIds.size > 0) {
        result.push(m);
      }
      // Drop orphaned tool responses that have no matching assistant(tool_calls)
      continue;
    }

    // User or system message resets pending tool call context
    activeToolCallIds.clear();
    result.push(m);
  }

  return result;
}

/**
 * Extract concise structured summary points from older dialogue turns.
 */
export function extractStructuredMemory(messages: ChatMessage[]): string {
  const userRequests: string[] = [];
  const filesTouched = new Set<string>();
  const decisions: string[] = [];

  for (const msg of messages) {
    if (msg.role === 'user' && msg.content) {
      const lines = msg.content.trim().split('\n').filter(Boolean);
      if (lines.length > 0) {
        userRequests.push(lines[0].slice(0, 120));
      }
    } else if (msg.role === 'assistant') {
      if (msg.content) {
        const keyLines = msg.content
          .split('\n')
          .filter((l) => l.startsWith('-') || l.startsWith('*') || l.includes('✓') || l.includes('完成了'))
          .slice(0, 3);
        for (const kl of keyLines) {
          decisions.push(kl.trim().slice(0, 120));
        }
      }
      if (msg.tool_calls) {
        for (const tc of msg.tool_calls) {
          try {
            const args = JSON.parse(tc.function.arguments || '{}');
            const candidatePath =
              args.path ||
              args.filePath ||
              args.file_path ||
              args.targetPath ||
              args.TargetFile ||
              args.FilePath ||
              args.AbsolutePath;
            if (typeof candidatePath === 'string' && candidatePath.trim()) {
              filesTouched.add(candidatePath.trim());
            }
          } catch {
            // ignore malformed JSON args
          }
        }
      }
    }
  }

  const sections: string[] = ['# [Working Context Memory (Auto-Compacted)]'];
  if (userRequests.length > 0) {
    sections.push('### Key User Instructions & Goals:');
    sections.push(userRequests.slice(-5).map((r) => `- ${r}`).join('\n'));
  }

  if (filesTouched.size > 0) {
    sections.push('### Core Files & Artifacts Context:');
    sections.push(Array.from(filesTouched).slice(-12).map((f) => `- \`${f}\``).join('\n'));
  }

  if (decisions.length > 0) {
    sections.push('### Key Actions & Architectural Decisions:');
    sections.push(decisions.slice(-6).map((d) => (d.startsWith('-') ? d : `- ${d}`)).join('\n'));
  }

  return sections.join('\n\n');
}

/**
 * Macro-Compaction: Compress older dialogue history into a structured Working Context Memory,
 * preserving tool_call/tool message pairs cleanly.
 */
export function compactDialogueHistory(
  history: ChatMessage[],
  recentWindow = 10,
  maxToolOutputChars = 1500
): CompactionResult {
  const initialTokens = history.reduce((acc, m) => acc + estimateTokenCount(m.content || ''), 0);

  // 1. Apply micro tool folding
  const { messages: foldedHistory, foldedCount } = foldToolOutputs(
    history,
    maxToolOutputChars,
    recentWindow
  );

  if (foldedHistory.length <= recentWindow) {
    const sanitized = sanitizeMessageSequence(foldedHistory);
    const finalTokens = sanitized.reduce((acc, m) => acc + estimateTokenCount(m.content || ''), 0);
    return {
      compactedMessages: sanitized,
      savedTokens: Math.max(0, initialTokens - finalTokens),
      foldedToolOutputsCount: foldedCount,
      summarizedMessagesCount: 0,
    };
  }

  // 2. Separate into archive zone and recent active window along a safe tool-call boundary
  const desiredSplit = foldedHistory.length - recentWindow;
  const splitIndex = findSafeSplitIndex(foldedHistory, desiredSplit);

  if (splitIndex <= 0) {
    const sanitized = sanitizeMessageSequence(foldedHistory);
    const finalTokens = sanitized.reduce((acc, m) => acc + estimateTokenCount(m.content || ''), 0);
    return {
      compactedMessages: sanitized,
      savedTokens: Math.max(0, initialTokens - finalTokens),
      foldedToolOutputsCount: foldedCount,
      summarizedMessagesCount: 0,
    };
  }

  const archiveMessages = foldedHistory.slice(0, splitIndex);
  const recentMessages = sanitizeMessageSequence(foldedHistory.slice(splitIndex));

  // 3. Synthesize structured memory
  const memoryContent = extractStructuredMemory(archiveMessages);
  const memoryMessage: ChatMessage = {
    role: 'assistant',
    content: memoryContent,
  };

  const compactedMessages = [memoryMessage, ...recentMessages];
  const finalTokens = compactedMessages.reduce((acc, m) => acc + estimateTokenCount(m.content || ''), 0);
  const savedTokens = Math.max(0, initialTokens - finalTokens);

  return {
    compactedMessages,
    savedTokens,
    foldedToolOutputsCount: foldedCount,
    summarizedMessagesCount: archiveMessages.length,
    mode: 'heuristic',
  };
}

/**
 * Format archived messages into a compact plain-text transcript for LLM summarization.
 */
export function formatArchiveForSummarization(
  archiveMessages: ChatMessage[],
  maxArchiveChars = 24000
): string {
  const blocks: string[] = [];
  let totalChars = 0;

  for (const msg of archiveMessages) {
    let entry = '';
    if (msg.role === 'user') {
      entry = `[User]\n${(msg.content || '').slice(0, 1200)}`;
    } else if (msg.role === 'assistant') {
      const parts: string[] = [];
      if (msg.content) parts.push(msg.content.slice(0, 1500));
      if (msg.tool_calls && msg.tool_calls.length > 0) {
        const calls = msg.tool_calls
          .map((tc) => `${tc.function.name}(${(tc.function.arguments || '').slice(0, 200)})`)
          .join(', ');
        parts.push(`Tool calls: ${calls}`);
      }
      entry = `[Assistant]\n${parts.join('\n')}`;
    } else if (msg.role === 'tool') {
      const snippet = (msg.content || '').slice(0, 600);
      entry = `[Tool: ${msg.name || 'tool'}]\n${snippet}`;
    }

    if (!entry) continue;
    if (totalChars + entry.length > maxArchiveChars) {
      blocks.push('... [Earlier transcript truncated for summarization budget] ...');
      break;
    }
    blocks.push(entry);
    totalChars += entry.length;
  }

  return blocks.join('\n\n');
}

export interface SmartCompactionOptions {
  model?: string;
  recentWindow?: number;
  maxToolOutputChars?: number;
  signal?: AbortSignal;
}

/**
 * Smart LLM-Driven Compaction:
 * Uses the active LLM to synthesize a dense, semantic Working Context Memory
 * for archived turns, while preserving tool_call/tool pairs and automatically
 * falling back to heuristic extraction if the LLM request fails.
 */
export async function compactDialogueHistoryWithLLM(
  history: ChatMessage[],
  llmClient: Pick<LLMClient, 'chat'>,
  options: SmartCompactionOptions = {}
): Promise<CompactionResult> {
  const recentWindow = options.recentWindow ?? 10;
  const maxToolOutputChars = options.maxToolOutputChars ?? 1500;
  const initialTokens = history.reduce((acc, m) => acc + estimateTokenCount(m.content || ''), 0);

  const { messages: foldedHistory, foldedCount } = foldToolOutputs(
    history,
    maxToolOutputChars,
    recentWindow
  );

  if (foldedHistory.length <= recentWindow) {
    const sanitized = sanitizeMessageSequence(foldedHistory);
    const finalTokens = sanitized.reduce((acc, m) => acc + estimateTokenCount(m.content || ''), 0);
    return {
      compactedMessages: sanitized,
      savedTokens: Math.max(0, initialTokens - finalTokens),
      foldedToolOutputsCount: foldedCount,
      summarizedMessagesCount: 0,
      mode: 'heuristic',
    };
  }

  const desiredSplit = foldedHistory.length - recentWindow;
  const splitIndex = findSafeSplitIndex(foldedHistory, desiredSplit);

  if (splitIndex <= 0) {
    const sanitized = sanitizeMessageSequence(foldedHistory);
    const finalTokens = sanitized.reduce((acc, m) => acc + estimateTokenCount(m.content || ''), 0);
    return {
      compactedMessages: sanitized,
      savedTokens: Math.max(0, initialTokens - finalTokens),
      foldedToolOutputsCount: foldedCount,
      summarizedMessagesCount: 0,
      mode: 'heuristic',
    };
  }

  const archiveMessages = foldedHistory.slice(0, splitIndex);
  const recentMessages = sanitizeMessageSequence(foldedHistory.slice(splitIndex));
  const transcript = formatArchiveForSummarization(archiveMessages);

  let memoryContent = '';
  let mode: 'llm' | 'heuristic' = 'heuristic';

  try {
    const response = await llmClient.chat(
      [
        {
          role: 'system',
          content:
            'You are a concise engineering memory compactor. Summarize the archived conversation into a structured markdown checkpoint so the coding agent can seamlessly continue without losing critical details. Be dense, factual, and omit pleasantries.',
        },
        {
          role: 'user',
          content: [
            'Summarize the following archived conversation turns into these exact sections (skip empty sections):',
            '### Goals & Constraints',
            '### Files & Code Changes',
            '### Key Decisions & Findings',
            '### Open Issues & Next Steps',
            '',
            '--- Archived Transcript ---',
            transcript,
          ].join('\n'),
        },
      ],
      {
        model: options.model,
        temperature: 0.2,
        maxTokens: 1200,
        thinkingEffort: 'off',
        signal: options.signal,
      }
    );

    const llmText = (response?.content || '').trim();
    if (llmText.length >= 20) {
      memoryContent = llmText.startsWith('# [Working Context Memory')
        ? llmText
        : `# [Working Context Memory (Smart-Compacted)]\n\n${llmText}`;
      mode = 'llm';
    }
  } catch {
    // Gracefully fall back to heuristic extraction below
  }

  if (!memoryContent) {
    memoryContent = extractStructuredMemory(archiveMessages);
    mode = 'heuristic';
  }

  const memoryMessage: ChatMessage = {
    role: 'assistant',
    content: memoryContent,
  };

  const compactedMessages = [memoryMessage, ...recentMessages];
  const finalTokens = compactedMessages.reduce((acc, m) => acc + estimateTokenCount(m.content || ''), 0);
  const savedTokens = Math.max(0, initialTokens - finalTokens);

  return {
    compactedMessages,
    savedTokens,
    foldedToolOutputsCount: foldedCount,
    summarizedMessagesCount: archiveMessages.length,
    mode,
  };
}
