import { describe, it, expect } from 'vitest';
import {
  foldToolOutputs,
  extractStructuredMemory,
  compactDialogueHistory,
  compactDialogueHistoryWithLLM,
} from '../../src/core/context/compressor.js';
import { ContextManager } from '../../src/core/context.js';
import { QingmeiAgent } from '../../src/core/agent.js';
import { LLMClient } from '../../src/core/llm/client.js';
import { getModelMetadata } from '../../src/config/loader.js';
import { ChatMessage } from '../../src/core/llm/types.js';

describe('Context Caching & Auto-Compaction Engine', () => {
  it('should fold overly large tool outputs in older history turns (Micro-Compaction)', () => {
    const hugeToolOutput = 'A'.repeat(5000);
    const messages: ChatMessage[] = [
      { role: 'user', content: 'Read huge file' },
      { role: 'tool', content: hugeToolOutput, tool_call_id: 'call_1' },
      { role: 'assistant', content: 'Analyzed file.' },
      // Recent window (last 2 messages)
      { role: 'user', content: 'Next step' },
      { role: 'assistant', content: 'Ready.' },
    ];

    const { messages: folded, foldedCount, savedChars } = foldToolOutputs(messages, 1000, 2);

    expect(foldedCount).toBe(1);
    expect(savedChars).toBeGreaterThan(3000);
    expect(folded[1].content).toContain('[Output Folded:');
    expect(folded[1].content!.length).toBeLessThan(1200);
    // Recent window should remain untouched
    expect(folded[3].content).toBe('Next step');
    expect(folded[4].content).toBe('Ready.');
  });

  it('should extract structured memory from archive messages', () => {
    const messages: ChatMessage[] = [
      { role: 'user', content: 'Fix the bug in src/core/agent.ts and src/cli/ui/prompt.ts' },
      {
        role: 'assistant',
        content: '- Fixed the null check error in agent.\n- Updated UI banner.',
        tool_calls: [
          {
            id: 'call_1',
            type: 'function',
            function: {
              name: 'replace_file_content',
              arguments: JSON.stringify({ TargetFile: '/path/to/agent.ts' }),
            },
          },
        ],
      },
    ];

    const memory = extractStructuredMemory(messages);
    expect(memory).toContain('# [Working Context Memory (Auto-Compacted)]');
    expect(memory).toContain('Fix the bug in src/core/agent.ts');
    expect(memory).toContain('/path/to/agent.ts');
    expect(memory).toContain('Fixed the null check error');
  });

  it('should compact dialogue history and reduce total token footprint (Macro-Compaction)', () => {
    const history: ChatMessage[] = [];
    for (let i = 1; i <= 20; i++) {
      history.push({ role: 'user', content: `Task number ${i}: do something with code ${'X'.repeat(200)}` });
      history.push({ role: 'assistant', content: `Finished task ${i} successfully.` });
    }

    const result = compactDialogueHistory(history, 6, 1500);

    expect(result.summarizedMessagesCount).toBeGreaterThan(0);
    expect(result.savedTokens).toBeGreaterThan(500);
    expect(result.compactedMessages.length).toBeLessThan(history.length);
    expect(result.compactedMessages[0].content).toContain('[Working Context Memory');
  });

  it('should maintain static cache-friendly system prompt prefix in ContextManager', () => {
    const model = getModelMetadata('deepseek-chat', 'deepseek');
    const contextManager = new ContextManager({
      workingDirectory: '/workspace/test',
      activeModel: model,
    });

    const prompt1 = contextManager.buildSystemPrompt();
    const prompt2 = contextManager.buildSystemPrompt();

    // Invariant static prefix should be 100% identical across invocations to hit KV cache
    expect(prompt1).toBe(prompt2);
    expect(prompt1.startsWith('You are Qingmei (青袂)')).toBe(true);
  });


  it('should allow manual compaction via agent.compactSession()', () => {
    const model = getModelMetadata('deepseek-chat', 'deepseek');
    const llmClient = new LLMClient({
      apiKey: 'test-key',
      baseUrl: 'https://api.deepseek.com/v1',
      defaultModel: 'deepseek-chat',
      provider: 'deepseek',
    });

    const agent = new QingmeiAgent({
      workingDirectory: '/workspace/test',
      securityMode: 'interactive',
      llmClient,
      activeModel: model,
      compactionConfig: {
        enabled: true,
        thresholdPercentage: 60,
        recentWindowMessages: 4,
        maxToolOutputChars: 1000,
      },
    });

    for (let i = 1; i <= 10; i++) {
      agent.session.addMessage({ role: 'user', content: `Step ${i}: inspect component ${i}` });
      agent.session.addMessage({ role: 'assistant', content: `Result for step ${i}` });
    }

    const initialCount = agent.session.messages.length;
    const result = agent.compactSession();

    expect(result.summarizedMessagesCount).toBeGreaterThan(0);
    expect(agent.session.messages.length).toBeLessThan(initialCount);
    expect(agent.session.messages[0].content).toContain('[Working Context Memory');
  });

  it('should extract builtin args.path in structured memory and never orphan tool messages', () => {
    const history: ChatMessage[] = [
      { role: 'user', content: 'Inspect files' },
      {
        role: 'assistant',
        content: null,
        tool_calls: [
          {
            id: 'call_a',
            type: 'function',
            function: { name: 'read_file', arguments: JSON.stringify({ path: 'src/app.ts' }) },
          },
        ],
      },
      { role: 'tool', tool_call_id: 'call_a', name: 'read_file', content: 'file content' },
      { role: 'assistant', content: '- Read src/app.ts' },
      { role: 'user', content: 'Edit file' },
      {
        role: 'assistant',
        content: null,
        tool_calls: [
          {
            id: 'call_b',
            type: 'function',
            function: { name: 'edit_file', arguments: JSON.stringify({ path: 'src/app.ts', oldText: 'a', newText: 'b' }) },
          },
        ],
      },
      { role: 'tool', tool_call_id: 'call_b', name: 'edit_file', content: 'edited ok' },
      { role: 'assistant', content: 'Done editing.' },
    ];

    // recentWindow=2 would naively split right onto role:'tool' (index 6)
    const compacted = compactDialogueHistory(history, 2, 1500);

    // Ensure no orphaned tool message exists right after memoryMessage
    expect(compacted.compactedMessages[0].role).toBe('assistant');
    expect(compacted.compactedMessages[1].role).not.toBe('tool');

    // Verify builtin args.path was captured in Working Context Memory
    expect(compacted.compactedMessages[0].content).toContain('src/app.ts');
  });

  it('should keep message prefix immutable below compaction threshold for Prompt Cache hits', () => {
    const model = getModelMetadata('deepseek-v4-flash', 'deepseek');
    const contextManager = new ContextManager({
      workingDirectory: '/workspace/test',
      activeModel: model,
      compactionConfig: {
        enabled: true,
        thresholdPercentage: 60,
        recentWindowMessages: 2,
        maxToolOutputChars: 100,
      },
    });

    const bigToolOutput = 'Z'.repeat(500);
    const turn1History: ChatMessage[] = [
      { role: 'user', content: 'Turn 1' },
      {
        role: 'assistant',
        content: null,
        tool_calls: [{ id: 'c1', type: 'function', function: { name: 'read_file', arguments: '{"path":"a.ts"}' } }],
      },
      { role: 'tool', tool_call_id: 'c1', name: 'read_file', content: bigToolOutput },
      { role: 'assistant', content: 'Answer 1' },
    ];

    const turn2History: ChatMessage[] = [
      ...turn1History,
      { role: 'user', content: 'Turn 2' },
    ];

    const prepared1 = contextManager.prepareMessages(turn1History);
    const prepared2 = contextManager.prepareMessages(turn2History);

    // Every prefix message from turn 1 must be byte-identical in turn 2
    for (let i = 0; i < prepared1.length; i++) {
      expect(prepared2[i]).toEqual(prepared1[i]);
    }
  });

  it('should synthesize semantic memory via LLM in compactDialogueHistoryWithLLM and gracefully fallback on error', async () => {
    const history: ChatMessage[] = [];
    for (let i = 1; i <= 10; i++) {
      history.push({ role: 'user', content: `Implement module ${i} with strict validation ${'Y'.repeat(120)}` });
      history.push({ role: 'assistant', content: `- Completed module ${i} with unit tests.` });
    }

    let capturedOptions: any;
    const mockOkClient = {
      async chat(_msgs: ChatMessage[], opts?: any) {
        capturedOptions = opts;
        return {
          content: '### Goals & Constraints\n- Implement modules 1..10 with strict validation.\n\n### Files & Code Changes\n- Added tests for all modules.',
        };
      },
    };

    const smartResult = await compactDialogueHistoryWithLLM(history, mockOkClient, {
      model: 'deepseek-flash',
      recentWindow: 4,
    });

    expect(smartResult.mode).toBe('llm');
    expect(smartResult.summarizedMessagesCount).toBe(16);
    expect(smartResult.savedTokens).toBeGreaterThan(100);
    expect(smartResult.compactedMessages[0].content).toContain('[Working Context Memory (Smart-Compacted)]');
    expect(smartResult.compactedMessages[0].content).toContain('### Goals & Constraints');
    expect(capturedOptions?.thinkingEffort).toBe('off');

    // Graceful fallback to heuristic when LLM fails
    const mockFailClient = {
      async chat() {
        throw new Error('503 Service Unavailable');
      },
    };

    const fallbackResult = await compactDialogueHistoryWithLLM(history, mockFailClient, {
      recentWindow: 4,
    });

    expect(fallbackResult.mode).toBe('heuristic');
    expect(fallbackResult.summarizedMessagesCount).toBe(16);
    expect(fallbackResult.compactedMessages[0].content).toContain('[Working Context Memory (Auto-Compacted)]');

    // Skips LLM call entirely when history is within recentWindow
    let calledShort = false;
    const mockUnusedClient = {
      async chat() {
        calledShort = true;
        return { content: 'unused' };
      },
    };
    const shortResult = await compactDialogueHistoryWithLLM(history.slice(0, 4), mockUnusedClient, {
      recentWindow: 6,
    });
    expect(calledShort).toBe(false);
    expect(shortResult.summarizedMessagesCount).toBe(0);
  });
});
