import { describe, it, expect, vi } from 'vitest';
import {
  LLMClient,
  parseModelMetadataFromId,
  isRetryableStreamError,
  stripUnsupportedPayloadParams,
} from '../../src/core/llm/client.js';

function createAsyncChunkStream(chunks: any[]): AsyncIterable<any> {
  return {
    async *[Symbol.asyncIterator]() {
      for (const c of chunks) {
        yield c;
      }
    },
  };
}

describe('LLMClient Protocol Reliability, Metadata & Tool Calls', () => {
  it('should mark modern reasoning models as supportsTools=true and legacy o1-preview/o1-mini as false', () => {
    const modernModels = [
      'gemini-4-neon',
      'claude-sonnet-5-5',
      'gpt-6.3-astra',
      'qwen4-max',
      'kimi-k3.1-pro',
      'MiniMax-M4',
      'hy4',
      'o3-mini',
    ];
    for (const id of modernModels) {
      const meta = parseModelMetadataFromId(id, 'custom');
      expect(meta.supportsReasoning, `Expected ${id} supportsReasoning=true`).toBe(true);
      expect(meta.supportsTools, `Expected ${id} supportsTools=true`).toBe(true);
    }

    expect(parseModelMetadataFromId('o1-mini', 'openai').supportsTools).toBe(false);
    expect(parseModelMetadataFromId('o1-preview', 'openai').supportsTools).toBe(false);
  });

  it('should emit tool_call_done in chatStream() and return toolCalls from chat()', async () => {
    const client = new LLMClient({
      apiKey: 'test-key',
      baseUrl: 'https://example.com/v1',
      defaultModel: 'deepseek-flash',
      provider: 'deepseek',
      retryBaseDelayMs: 1,
    });

    const mockCreate = vi.fn().mockResolvedValue(
      createAsyncChunkStream([
        {
          choices: [
            {
              delta: {
                tool_calls: [
                  {
                    index: 0,
                    id: 'call_123',
                    function: { name: 'read_file', arguments: '{"path":' },
                  },
                ],
              },
            },
          ],
        },
        {
          choices: [
            {
              delta: {
                tool_calls: [
                  {
                    index: 0,
                    function: { arguments: '"README.md"}' },
                  },
                ],
              },
            },
          ],
        },
      ])
    );

    (client as any).client.chat.completions.create = mockCreate;

    const response = await client.chat([{ role: 'user', content: 'Read README' }]);
    expect(response.toolCalls).toHaveLength(1);
    expect(response.toolCalls![0].id).toBe('call_123');
    expect(response.toolCalls![0].function.name).toBe('read_file');
    expect(response.toolCalls![0].function.arguments).toBe('{"path":"README.md"}');
  });

  it('should retry transient 429/503 errors with backoff and never retry 401 auth errors', async () => {
    expect(isRetryableStreamError({ status: 429, message: 'Rate limit exceeded' })).toBe(true);
    expect(isRetryableStreamError({ status: 503, message: 'Service Unavailable' })).toBe(true);
    expect(isRetryableStreamError({ status: 401, message: 'Unauthorized' })).toBe(false);
    expect(isRetryableStreamError({ status: 400, message: 'Bad Request' })).toBe(false);

    const client = new LLMClient({
      apiKey: 'test-key',
      baseUrl: 'https://example.com/v1',
      defaultModel: 'deepseek-flash',
      provider: 'deepseek',
      maxRetries: 2,
      retryBaseDelayMs: 1,
    });

    let attempts = 0;
    (client as any).client.chat.completions.create = vi.fn().mockImplementation(async () => {
      attempts++;
      if (attempts < 3) {
        const err: any = new Error('429 Too Many Requests');
        err.status = 429;
        throw err;
      }
      return createAsyncChunkStream([
        { choices: [{ delta: { content: 'Recovered!' } }] },
      ]);
    });

    const res = await client.chat([{ role: 'user', content: 'hi' }]);
    expect(attempts).toBe(3);
    expect(res.content).toBe('Recovered!');

    // 401 should fail immediately without retrying
    let authAttempts = 0;
    (client as any).client.chat.completions.create = vi.fn().mockImplementation(async () => {
      authAttempts++;
      const err: any = new Error('401 Incorrect API key');
      err.status = 401;
      throw err;
    });

    await expect(client.chat([{ role: 'user', content: 'hi' }])).rejects.toThrow('401');
    expect(authAttempts).toBe(1);
  });

  it('should automatically degrade unsupported optional params (stream_options / reasoning_effort / thinking_config) on 400', async () => {
    const samplePayload: Record<string, any> = {
      model: 'custom-model',
      stream_options: { include_usage: true },
      reasoning_effort: 'high',
      thinking_config: { thinking_budget: 8192 },
    };
    expect(
      stripUnsupportedPayloadParams(samplePayload, {
        status: 400,
        message: '400 Unknown field: thinking_config',
      })
    ).toBe(true);
    expect(samplePayload.thinking_config).toBeUndefined();

    const client = new LLMClient({
      apiKey: 'test-key',
      baseUrl: 'https://example.com/v1',
      defaultModel: 'custom-model',
      provider: 'gemini',
      retryBaseDelayMs: 1,
    });

    const seenPayloads: any[] = [];
    (client as any).client.chat.completions.create = vi.fn().mockImplementation(async (payload: any) => {
      seenPayloads.push({ ...payload });
      if (payload.thinking_config) {
        const err: any = new Error('400 Unrecognized request argument: thinking_config');
        err.status = 400;
        throw err;
      }
      if (payload.stream_options) {
        const err: any = new Error('400 Unsupported parameter: stream_options');
        err.status = 400;
        throw err;
      }
      return createAsyncChunkStream([
        { choices: [{ delta: { content: 'Degraded OK' } }] },
      ]);
    });

    const res = await client.chat([{ role: 'user', content: 'hello' }], { thinkingEffort: 'high' });
    expect(res.content).toBe('Degraded OK');
    expect(seenPayloads).toHaveLength(3);
    expect(seenPayloads[0].thinking_config).toBeDefined();
    expect(seenPayloads[1].thinking_config).toBeUndefined();
    expect(seenPayloads[2].stream_options).toBeUndefined();
  });
});
