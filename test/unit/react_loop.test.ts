import { describe, it, expect } from 'vitest';
import { SessionInstance } from '../../src/core/session/instance.js';
import { ToolDispatcher } from '../../src/core/dispatcher.js';
import { ToolRegistry } from '../../src/tools/registry.js';
import { ContextManager } from '../../src/core/context.js';
import { getModelMetadata } from '../../src/config/loader.js';
import { AgentTool } from '../../src/tools/types.js';
import { ChatMessage, LLMOptions, StreamEvent, LLMResponse } from '../../src/core/llm/types.js';

function createMockLLMClient(
  handler: (callIndex: number, messages: ChatMessage[], options: LLMOptions) => StreamEvent[]
) {
  let callIndex = 0;
  return {
    config: { apiKey: 'test', baseUrl: 'http://localhost', defaultModel: 'test-model', provider: 'deepseek' },
    async *chatStream(messages: ChatMessage[], options: LLMOptions = {}): AsyncGenerator<StreamEvent, LLMResponse, unknown> {
      const idx = callIndex++;
      const events = handler(idx, messages, options);
      let fullContent = '';
      for (const ev of events) {
        if (ev.type === 'text') fullContent += ev.delta;
        if (ev.type === 'done') fullContent = ev.fullContent;
        yield ev;
      }
      return { content: fullContent };
    },
  } as any;
}

describe('SessionInstance ReAct Loop Hardening', () => {
  it('should execute multiple safe read-only tool calls in parallel and preserve result order', async () => {
    let inFlight = 0;
    let maxConcurrent = 0;

    const slowSafeTool: AgentTool = {
      name: 'slow_read',
      description: 'Slow safe read tool',
      parameters: { type: 'object', properties: { id: { type: 'string' } } },
      source: 'builtin',
      securityLevel: 'safe',
      execute: async (args) => {
        inFlight++;
        maxConcurrent = Math.max(maxConcurrent, inFlight);
        await new Promise((r) => setTimeout(r, 60));
        inFlight--;
        return { success: true, output: `result-${args.id}` };
      },
    };

    const registry = new ToolRegistry(false);
    registry.register(slowSafeTool);
    const dispatcher = new ToolDispatcher(registry);
    const model = getModelMetadata('deepseek-chat', 'deepseek');

    const mockClient = createMockLLMClient((idx) => {
      if (idx === 0) {
        return [
          {
            type: 'done',
            fullContent: '',
            toolCalls: [
              { id: 'tc_1', type: 'function', function: { name: 'slow_read', arguments: '{"id":"A"}' } },
              { id: 'tc_2', type: 'function', function: { name: 'slow_read', arguments: '{"id":"B"}' } },
              { id: 'tc_3', type: 'function', function: { name: 'slow_read', arguments: '{"id":"C"}' } },
            ],
          },
        ];
      }
      return [
        { type: 'text', delta: 'All done.' },
        { type: 'done', fullContent: 'All done.' },
      ];
    });

    const instance = new SessionInstance({
      displayIndex: 1,
      workingDirectory: process.cwd(),
      securityMode: 'interactive',
      llmClient: mockClient,
      activeModel: model,
      dispatcher,
      contextManager: new ContextManager({ workingDirectory: process.cwd(), activeModel: model }),
    });

    const reply = await instance.run('Read A, B, C');
    expect(reply).toBe('All done.');
    expect(maxConcurrent).toBeGreaterThanOrEqual(2);

    const toolMsgs = instance.sessionManager.messages.filter((m) => m.role === 'tool');
    expect(toolMsgs.map((m) => m.content)).toEqual(['result-A', 'result-B', 'result-C']);
  });

  it('should detect repetitive identical tool call loops and trigger graceful wrap-up', async () => {
    const echoTool: AgentTool = {
      name: 'echo_safe',
      description: 'Safe echo',
      parameters: { type: 'object', properties: { q: { type: 'string' } } },
      source: 'builtin',
      securityLevel: 'safe',
      execute: async () => ({ success: true, output: 'same output' }),
    };

    const registry = new ToolRegistry(false);
    registry.register(echoTool);
    const dispatcher = new ToolDispatcher(registry);
    const model = getModelMetadata('deepseek-chat', 'deepseek');

    let sawWrapUpWithoutTools = false;
    const mockClient = createMockLLMClient((idx, _messages, options) => {
      // Steps 0..3 repeat the exact same tool call; step 4 is the tool-less wrap-up
      if (options.tools && options.tools.length > 0) {
        return [
          {
            type: 'done',
            fullContent: '',
            toolCalls: [
              { id: `tc_${idx}`, type: 'function', function: { name: 'echo_safe', arguments: '{"q":"stuck"}' } },
            ],
          },
        ];
      }
      sawWrapUpWithoutTools = true;
      return [
        { type: 'text', delta: 'Stopped loop and summarized.' },
        { type: 'done', fullContent: 'Stopped loop and summarized.' },
      ];
    });

    const instance = new SessionInstance({
      displayIndex: 1,
      workingDirectory: process.cwd(),
      securityMode: 'auto',
      llmClient: mockClient,
      activeModel: model,
      dispatcher,
      contextManager: new ContextManager({ workingDirectory: process.cwd(), activeModel: model }),
    });

    const reply = await instance.run('Try stuck loop');
    expect(sawWrapUpWithoutTools).toBe(true);
    expect(reply).toBe('Stopped loop and summarized.');

    // Soft warning should have been appended on the 3rd repeat
    const warningMsg = instance.sessionManager.messages.find(
      (m) => m.role === 'tool' && m.content?.includes('[Loop Guard Warning]')
    );
    expect(warningMsg).toBeDefined();
  });

  it('should perform a graceful wrap-up when maxSteps is reached', async () => {
    const stepTool: AgentTool = {
      name: 'step_tool',
      description: 'Step tool',
      parameters: { type: 'object', properties: { n: { type: 'number' } } },
      source: 'builtin',
      securityLevel: 'safe',
      execute: async (args) => ({ success: true, output: `step-${args.n}` }),
    };

    const registry = new ToolRegistry(false);
    registry.register(stepTool);
    const dispatcher = new ToolDispatcher(registry);
    const model = getModelMetadata('deepseek-chat', 'deepseek');

    const mockClient = createMockLLMClient((idx, _messages, options) => {
      if (options.tools && options.tools.length > 0) {
        return [
          {
            type: 'done',
            fullContent: '',
            toolCalls: [
              { id: `tc_${idx}`, type: 'function', function: { name: 'step_tool', arguments: JSON.stringify({ n: idx }) } },
            ],
          },
        ];
      }
      return [
        { type: 'text', delta: 'Progress summary at maxSteps.' },
        { type: 'done', fullContent: 'Progress summary at maxSteps.' },
      ];
    });

    const instance = new SessionInstance({
      displayIndex: 1,
      workingDirectory: process.cwd(),
      securityMode: 'auto',
      llmClient: mockClient,
      activeModel: model,
      dispatcher,
      contextManager: new ContextManager({ workingDirectory: process.cwd(), activeModel: model }),
    });
    instance.maxSteps = 3;

    const reply = await instance.run('Run until maxSteps');
    expect(reply).toBe('Progress summary at maxSteps.');
  });
});
