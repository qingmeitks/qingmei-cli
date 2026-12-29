import { describe, it, expect, beforeEach, afterEach, vi } from 'vitest';
import fs from 'fs';
import path from 'path';
import os from 'os';
import { SessionInstance } from '../../src/core/session/instance.js';
import { ToolDispatcher } from '../../src/core/dispatcher.js';
import { ToolRegistry } from '../../src/tools/registry.js';
import { ContextManager } from '../../src/core/context.js';
import { getModelMetadata } from '../../src/config/loader.js';
import { AgentTool } from '../../src/tools/types.js';
import { ChatMessage, LLMOptions, StreamEvent, LLMResponse } from '../../src/core/llm/types.js';
import { clearWorkspaceIndexCache } from '../../src/core/session/workspace_index.js';
import {
  SessionSnapshot,
  saveSessionSnapshot,
  loadSessionSnapshot,
  getLatestSessionSnapshot,
  findRecentInterruptedSnapshot,
  formatRelativeAge,
  getWorkspaceSessionDir,
} from '../../src/core/session/storage.js';
import { QingmeiAgent } from '../../src/core/agent.js';
import { TuiPrompt } from '../../src/cli/ui/prompt.js';
import { handleQuitWithRunningGuard } from '../../src/cli/commands/session.js';
import { formatInterruptedSessionNotice, registerProcessExitGuards } from '../../src/cli/repl.js';
import { SkillManager } from '../../src/skills/manager.js';

function createMockLLMClient(
  handler: (callIndex: number, messages: ChatMessage[], options: LLMOptions) => AsyncGenerator<StreamEvent, void, unknown> | StreamEvent[]
) {
  let callIndex = 0;
  return {
    config: { apiKey: 'test', baseUrl: 'http://localhost', defaultModel: 'test-model', provider: 'deepseek' },
    async *chatStream(
      messages: ChatMessage[],
      options: LLMOptions = {}
    ): AsyncGenerator<StreamEvent, LLMResponse, unknown> {
      const idx = callIndex++;
      const res = handler(idx, messages, options);
      let fullContent = '';
      if (Symbol.asyncIterator in res) {
        for await (const ev of res) {
          if (ev.type === 'text') fullContent += ev.delta;
          if (ev.type === 'done') fullContent = ev.fullContent;
          yield ev;
        }
      } else {
        for (const ev of res) {
          if (ev.type === 'text') fullContent += ev.delta;
          if (ev.type === 'done') fullContent = ev.fullContent;
          yield ev;
        }
      }
      return { content: fullContent };
    },
  } as any;
}

describe('Session Interruption Checkpoints & Crash Resilience', () => {
  let prevHome: string | undefined;
  let tmpHome: string;
  let tmpWs: string;
  const model = getModelMetadata('deepseek-chat', 'deepseek');

  beforeEach(() => {
    prevHome = process.env.QINGMEI_HOME;
    tmpHome = fs.mkdtempSync(path.join(os.tmpdir(), 'qingmei-resilience-home-'));
    tmpWs = fs.mkdtempSync(path.join(os.tmpdir(), 'qingmei-resilience-ws-'));
    process.env.QINGMEI_HOME = tmpHome;
    clearWorkspaceIndexCache();
  });

  afterEach(() => {
    vi.restoreAllMocks();
    clearWorkspaceIndexCache();
    if (prevHome === undefined) {
      delete process.env.QINGMEI_HOME;
    } else {
      process.env.QINGMEI_HOME = prevHome;
    }
    fs.rmSync(tmpHome, { recursive: true, force: true });
    fs.rmSync(tmpWs, { recursive: true, force: true });
  });

  it('checkpoints running state during ReAct tool steps and transitions to idle on completion', async () => {
    let observedStateDuringTool: string | undefined;
    let observedMsgCountDuringTool = 0;
    let instanceRef: SessionInstance | undefined;

    const inspectTool: AgentTool = {
      name: 'inspect_checkpoint',
      description: 'Inspect disk checkpoint mid-turn',
      parameters: { type: 'object', properties: {} },
      source: 'builtin',
      securityLevel: 'safe',
      execute: async () => {
        const snap = loadSessionSnapshot(tmpWs, instanceRef!.id);
        observedStateDuringTool = snap?.lastState;
        observedMsgCountDuringTool = snap?.messages.length || 0;
        return { success: true, output: 'checked' };
      },
    };

    const registry = new ToolRegistry(false);
    registry.register(inspectTool);
    const dispatcher = new ToolDispatcher(registry);

    const mockClient = createMockLLMClient((idx) => {
      if (idx === 0) {
        return [
          {
            type: 'done',
            fullContent: '',
            toolCalls: [{ id: 'tc_1', type: 'function', function: { name: 'inspect_checkpoint', arguments: '{}' } }],
          },
        ];
      }
      return [
        { type: 'text', delta: 'Finished cleanly.' },
        { type: 'done', fullContent: 'Finished cleanly.' },
      ];
    });

    const instance = new SessionInstance({
      displayIndex: 1,
      workingDirectory: tmpWs,
      securityMode: 'interactive',
      llmClient: mockClient,
      activeModel: model,
      dispatcher,
      contextManager: new ContextManager({ workingDirectory: tmpWs, activeModel: model }),
    });
    instanceRef = instance;

    const reply = await instance.run('Run multi-step task');
    expect(reply).toBe('Finished cleanly.');
    expect(observedStateDuringTool).toBe('running');
    expect(observedMsgCountDuringTool).toBe(1); // user message already checkpointed before tool completes

    const finalSnap = loadSessionSnapshot(tmpWs, instance.id);
    expect(finalSnap?.lastState).toBe('idle');
    expect(finalSnap?.messages.some((m) => m.role === 'tool' && m.tool_call_id === 'tc_1')).toBe(true);
  });

  it('closes dangling tool_calls and persists interrupted/error checkpoints', async () => {
    const registry = new ToolRegistry(false);
    const abortingTool: AgentTool = {
      name: 'abort_during_exec',
      description: 'Aborts the instance while executing',
      parameters: { type: 'object', properties: {} },
      source: 'builtin',
      securityLevel: 'safe',
      execute: async () => {
        throw new Error('Task was cancelled');
      },
    };
    registry.register(abortingTool);
    const dispatcher = new ToolDispatcher(registry);

    let instanceAbort: SessionInstance;
    const cancelTool: AgentTool = {
      name: 'cancel_self',
      description: 'Trigger user abort during tool call',
      parameters: { type: 'object', properties: {} },
      source: 'builtin',
      securityLevel: 'safe',
      execute: async () => {
        instanceAbort.abort();
        return { success: false, output: 'cancelled' };
      },
    };
    registry.register(cancelTool);

    const mockCancelClient = createMockLLMClient(() => [
      {
        type: 'done',
        fullContent: '',
        toolCalls: [{ id: 'tc_cancel_1', type: 'function', function: { name: 'cancel_self', arguments: '{}' } }],
      },
    ]);

    instanceAbort = new SessionInstance({
      displayIndex: 1,
      workingDirectory: tmpWs,
      securityMode: 'interactive',
      llmClient: mockCancelClient,
      activeModel: model,
      dispatcher,
      contextManager: new ContextManager({ workingDirectory: tmpWs, activeModel: model }),
    });

    await instanceAbort.run('Start and cancel');
    const interruptedSnap = loadSessionSnapshot(tmpWs, instanceAbort.id);
    expect(interruptedSnap?.lastState).toBe('interrupted');
    // Ensure tool_call_id has a matching tool response
    expect(interruptedSnap?.messages.some((m) => m.role === 'tool' && m.tool_call_id === 'tc_cancel_1')).toBe(true);

    // Non-cancel error during second LLM step closes/persists error state
    const failingClient = createMockLLMClient((idx) => {
      if (idx === 0) {
        return [{ type: 'text', delta: 'partial' }];
      }
      throw new Error('network boom');
    });

    const instanceErr = new SessionInstance({
      displayIndex: 2,
      workingDirectory: tmpWs,
      securityMode: 'interactive',
      llmClient: failingClient,
      activeModel: model,
      dispatcher,
      contextManager: new ContextManager({ workingDirectory: tmpWs, activeModel: model }),
    });

    // Directly test step 0 throwing inside async generator
    const directFailClient = createMockLLMClient(async function* () {
      yield { type: 'text', delta: 'before crash' } as StreamEvent;
      throw new Error('Upstream 502');
    });
    instanceErr.llmClient = directFailClient;
    await expect(instanceErr.run('Will fail')).rejects.toThrow('Upstream 502');

    const errorSnap = loadSessionSnapshot(tmpWs, instanceErr.id);
    expect(errorSnap?.lastState).toBe('error');
  });

  it('reads only the newest file in getLatestSessionSnapshot and filters findRecentInterruptedSnapshot', () => {
    const emptyWs = fs.mkdtempSync(path.join(os.tmpdir(), 'qingmei-resilience-empty-'));
    try {
      expect(getLatestSessionSnapshot(emptyWs)).toBeNull();
      expect(findRecentInterruptedSnapshot(emptyWs)).toBeNull();

      const now = Date.now();
      const oldSnap: SessionSnapshot = {
        id: 'sess_old_idle',
        cwd: tmpWs,
        createdAt: now - 10_000,
        updatedAt: now - 5_000,
        messageCount: 2,
        usedTokens: 100,
        preview: 'Old idle',
        lastState: 'idle',
        messages: [{ role: 'user', content: 'old' }],
      };
      const newSnap: SessionSnapshot = {
        id: 'sess_new_running',
        name: 'fix-auth',
        cwd: tmpWs,
        createdAt: now - 3_000,
        updatedAt: now - 2_000,
        messageCount: 4,
        usedTokens: 200,
        preview: 'Mid flight task',
        lastState: 'running',
        messages: [{ role: 'user', content: 'fix auth' }],
      };

      saveSessionSnapshot(oldSnap);
      saveSessionSnapshot(newSnap);

      // Ensure distinct mtimeMs ordering
      const dir = getWorkspaceSessionDir(tmpWs);
      const oldTime = new Date(now - 60_000);
      const newTime = new Date(now - 1_000);
      fs.utimesSync(path.join(dir, 'sess_old_idle.json'), oldTime, oldTime);
      fs.utimesSync(path.join(dir, 'sess_new_running.json'), newTime, newTime);

      const readFileSpy = vi.spyOn(fs, 'readFileSync');
      const found = findRecentInterruptedSnapshot(tmpWs);
      expect(found?.id).toBe('sess_new_running');

      const snapReads = readFileSpy.mock.calls.filter((c) =>
        String(c[0]).includes('sess_')
      ).length;
      expect(snapReads).toBe(1);

      // Notice formatting is zero-emoji and actionable
      const notice = formatInterruptedSessionNotice(found!, now);
      expect(notice).toContain('sess_new_running');
      expect(notice).toContain('[fix-auth]');
      expect(notice).toContain('/resume sess_new_running');
      expect(formatRelativeAge(now - 30_000, now)).toBe('just now');
      expect(formatRelativeAge(now - 5 * 60_000, now)).toBe('5m ago');
      expect(formatRelativeAge(now - 3 * 3600_000, now)).toBe('3h ago');

      // Expired (> 24h) interrupted snapshot should be ignored
      const expiredSnap: SessionSnapshot = {
        ...newSnap,
        id: 'sess_new_running',
        updatedAt: now - 25 * 3600_000,
      };
      saveSessionSnapshot(expiredSnap);
      expect(findRecentInterruptedSnapshot(tmpWs)).toBeNull();
    } finally {
      fs.rmSync(emptyWs, { recursive: true, force: true });
    }
  });

  it('saves all non-empty active and background sessions on exit and skips empty sessions', async () => {
    const llmClient = createMockLLMClient(() => [{ type: 'done', fullContent: 'ok' }]);
    const agent = new QingmeiAgent({
      workingDirectory: tmpWs,
      securityMode: 'interactive',
      llmClient,
      activeModel: model,
    });
    const prompt = new TuiPrompt({
      mode: 'interactive',
      model,
      cwd: tmpWs,
    });

    // Session #1: background running with message
    const s1 = agent.pool.activeSession;
    s1.name = 'bg-task';
    s1.sessionManager.addMessage({ role: 'user', content: 'Background work' });
    s1.setStatus('running');

    // Session #2: idle with message
    const s2 = agent.pool.createSession('idle-task');
    s2.sessionManager.addMessage({ role: 'user', content: 'Idle work' });

    // Session #3: empty session (must NOT be saved)
    const s3 = agent.pool.createSession('empty-task');
    agent.pool.switchSession(s3.id);

    prompt.confirmModal = vi.fn().mockResolvedValue(true);
    const canExit = await handleQuitWithRunningGuard(agent, prompt);
    expect(canExit).toBe(true);

    expect(loadSessionSnapshot(tmpWs, s1.id)?.lastState).toBe('interrupted');
    expect(loadSessionSnapshot(tmpWs, s2.id)?.lastState).toBe('idle');
    expect(loadSessionSnapshot(tmpWs, s3.id)).toBeNull();

    // Verify registerProcessExitGuards attaches and cleans up all 5 listeners cleanly
    const beforeTerm = process.listenerCount('SIGTERM');
    const beforeHup = process.listenerCount('SIGHUP');
    const beforeInt = process.listenerCount('SIGINT');
    const beforeUncaught = process.listenerCount('uncaughtException');
    const beforeReject = process.listenerCount('unhandledRejection');
    const cleanup = registerProcessExitGuards(agent);
    expect(process.listenerCount('SIGTERM')).toBe(beforeTerm + 1);
    expect(process.listenerCount('SIGHUP')).toBe(beforeHup + 1);
    expect(process.listenerCount('SIGINT')).toBe(beforeInt + 1);
    expect(process.listenerCount('uncaughtException')).toBe(beforeUncaught + 1);
    expect(process.listenerCount('unhandledRejection')).toBe(beforeReject + 1);
    cleanup();
    expect(process.listenerCount('SIGTERM')).toBe(beforeTerm);
    expect(process.listenerCount('SIGHUP')).toBe(beforeHup);
    expect(process.listenerCount('SIGINT')).toBe(beforeInt);
    expect(process.listenerCount('uncaughtException')).toBe(beforeUncaught);
    expect(process.listenerCount('unhandledRejection')).toBe(beforeReject);
  });

  it('closes dangling tool_calls when force-saving a running session without mutating memory', () => {
    const llmClient = createMockLLMClient(() => [{ type: 'done', fullContent: 'ok' }]);
    const agent = new QingmeiAgent({
      workingDirectory: tmpWs,
      securityMode: 'interactive',
      llmClient,
      activeModel: model,
    });

    const s = agent.pool.activeSession;
    s.sessionManager.addMessage({ role: 'user', content: 'run tool' });
    s.sessionManager.addMessage({
      role: 'assistant',
      content: null,
      tool_calls: [
        { id: 'tc_dangling', type: 'function', function: { name: 'read_file', arguments: '{"path":"a.ts"}' } },
      ],
    });
    s.setStatus('running');

    const savedCount = agent.saveAllNonEmptySessions({ markRunningAs: 'interrupted' });
    expect(savedCount).toBe(1);
    // Live memory must remain untouched
    expect(s.sessionManager.messages).toHaveLength(2);

    // Disk snapshot must have valid paired tool response
    const snap = loadSessionSnapshot(tmpWs, s.id);
    expect(snap?.lastState).toBe('interrupted');
    expect(snap?.messages).toHaveLength(3);
    expect(snap?.messages[2]).toMatchObject({
      role: 'tool',
      tool_call_id: 'tc_dangling',
      name: 'read_file',
    });
  });

  it('respects dynamic QINGMEI_HOME overrides in SkillManager and ContextManager', () => {
    const globalMdPath = path.join(tmpHome, 'QINGMEI.md');
    fs.writeFileSync(globalMdPath, 'Custom global rule for test', 'utf-8');

    const ctx = new ContextManager({ workingDirectory: tmpWs, activeModel: model });
    expect(ctx.readGlobalInstructions()).toBe('Custom global rule for test');

    const skillMgr = new SkillManager();
    const createdPath = skillMgr.createSkillTemplate('dyn-test-skill', 'Dynamic home test');
    expect(createdPath.startsWith(tmpHome)).toBe(true);
    expect(fs.existsSync(createdPath)).toBe(true);

    const reloaded = new SkillManager();
    expect(reloaded.getSkill('dyn-test-skill')).toBeDefined();
  });
});
