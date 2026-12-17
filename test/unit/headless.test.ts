import { describe, it, expect } from 'vitest';
import { runHeadless, combinePromptAndStdin } from '../../src/cli/headless.js';
import { createCli } from '../../src/cli/index.js';
import { QingmeiAgent } from '../../src/core/agent.js';
import { getModelMetadata } from '../../src/config/loader.js';
import { ChatMessage, LLMOptions, StreamEvent, LLMResponse } from '../../src/core/llm/types.js';

function createMockAgent(
  handler: (messages: ChatMessage[], options: LLMOptions) => StreamEvent[],
  securityMode: 'readonly' | 'auto' | 'chat' | 'interactive' = 'readonly'
): QingmeiAgent {
  const model = getModelMetadata('deepseek-flash', 'deepseek');
  const mockClient = {
    config: { apiKey: 'test', baseUrl: 'http://localhost', defaultModel: model.id, provider: 'deepseek' },
    async *chatStream(messages: ChatMessage[], options: LLMOptions = {}): AsyncGenerator<StreamEvent, LLMResponse, unknown> {
      const events = handler(messages, options);
      let fullContent = '';
      for (const ev of events) {
        if (ev.type === 'text') fullContent += ev.delta;
        if (ev.type === 'done') fullContent = ev.fullContent;
        yield ev;
      }
      return { content: fullContent };
    },
  } as any;

  return new QingmeiAgent({
    workingDirectory: process.cwd(),
    securityMode,
    llmClient: mockClient,
    activeModel: model,
  });
}

describe('Headless / CI Mode & CLI Options', () => {
  it('should combine prompt and piped stdin cleanly', () => {
    expect(combinePromptAndStdin('Summarize this', '')).toBe('Summarize this');
    expect(combinePromptAndStdin('', 'diff --git a/foo b/foo')).toBe('diff --git a/foo b/foo');
    expect(combinePromptAndStdin('Review diff', 'diff --git a/foo b/foo')).toContain('Review diff');
    expect(combinePromptAndStdin('Review diff', 'diff --git a/foo b/foo')).toContain('Piped Input:');
    expect(combinePromptAndStdin('', '')).toBe('');
  });

  it('should stream plain text reply in headless mode', async () => {
    const agent = createMockAgent(() => [
      { type: 'text', delta: 'Hello ' },
      { type: 'text', delta: 'CI world!' },
      {
        type: 'done',
        fullContent: 'Hello CI world!',
        usage: { promptTokens: 50, completionTokens: 10, totalTokens: 60, cachedTokens: 20, cacheHitRate: 40 },
      },
    ]);

    let out = '';
    const res = await runHeadless({
      prompt: 'Say hi',
      agent,
      stdout: (c) => {
        out += c;
      },
    });

    expect(res.exitCode).toBe(0);
    expect(res.ok).toBe(true);
    expect(res.reply).toBe('Hello CI world!');
    expect(out).toBe('Hello CI world!\n');
  });

  it('should emit structured JSON when --json is enabled', async () => {
    const agent = createMockAgent(() => [
      { type: 'text', delta: 'JSON response body' },
      {
        type: 'done',
        fullContent: 'JSON response body',
        usage: { promptTokens: 100, completionTokens: 25, totalTokens: 125, cachedTokens: 80, cacheHitRate: 80 },
      },
    ]);

    let out = '';
    const res = await runHeadless({
      prompt: 'Analyze repo',
      stdinContent: 'extra piped context',
      json: true,
      agent,
      stdout: (c) => {
        out += c;
      },
    });

    expect(res.exitCode).toBe(0);
    const parsed = JSON.parse(out);
    expect(parsed.ok).toBe(true);
    expect(parsed.reply).toBe('JSON response body');
    expect(parsed.provider).toBe('deepseek');
    expect(parsed.model).toBe('deepseek-flash');
    expect(parsed.usage.cachedTokens).toBe(80);
  });

  it('should return non-zero exit code when prompt and stdin are both empty', async () => {
    let out = '';
    const res = await runHeadless({
      json: true,
      stdout: (c) => {
        out += c;
      },
    });

    expect(res.exitCode).toBe(1);
    expect(res.ok).toBe(false);
    const parsed = JSON.parse(out);
    expect(parsed.error).toContain('No prompt');
  });

  it('should expose headless flags on root CLI command', () => {
    const cli = createCli();
    const optionFlags = cli.options.map((o) => o.long);
    expect(optionFlags).toContain('--prompt');
    expect(optionFlags).toContain('--json');
    expect(optionFlags).toContain('--mode');
    expect(optionFlags).toContain('--model');
    expect(optionFlags).toContain('--provider');
    expect(optionFlags).toContain('--effort');
  });
});
