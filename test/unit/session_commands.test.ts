import { describe, it, expect, vi, beforeAll, afterAll } from 'vitest';
import { QingmeiAgent } from '../../src/core/agent.js';
import { TuiPrompt } from '../../src/cli/ui/prompt.js';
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
  handleQuitWithRunningGuard,
} from '../../src/cli/commands/session.js';
import { clearWorkspaceIndexCache, getWorkspaceIndexPath } from '../../src/core/session/workspace_index.js';
import { resolveCanonicalPath } from '../../src/core/security/trust.js';
import { LLMClient } from '../../src/core/llm/client.js';
import { getModelMetadata } from '../../src/config/loader.js';
import fs from 'fs';
import path from 'path';
import os from 'os';

describe('Session Commands & Exit Guard', () => {
  const prevGlobalHome = process.env.QINGMEI_HOME;
  const globalTmpHome = fs.mkdtempSync(path.join(os.tmpdir(), 'qingmei-cmd-global-home-'));
  const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'qingmei-cmd-test-'));

  beforeAll(() => {
    process.env.QINGMEI_HOME = globalTmpHome;
    clearWorkspaceIndexCache();
  });

  afterAll(() => {
    clearWorkspaceIndexCache();
    if (prevGlobalHome === undefined) {
      delete process.env.QINGMEI_HOME;
    } else {
      process.env.QINGMEI_HOME = prevGlobalHome;
    }
    fs.rmSync(globalTmpHome, { recursive: true, force: true });
    fs.rmSync(tmpDir, { recursive: true, force: true });
  });
  const model = getModelMetadata('deepseek-chat', 'deepseek');
  const mockLLMClient = new LLMClient({
    apiKey: 'mock-key',
    baseUrl: 'https://api.mock.com/v1',
    defaultModel: 'deepseek-chat',
    provider: 'deepseek',
  });

  const createTestEnv = () => {
    const agent = new QingmeiAgent({
      workingDirectory: tmpDir,
      securityMode: 'interactive',
      llmClient: mockLLMClient,
      activeModel: model,
    });
    const prompt = new TuiPrompt({
      mode: 'interactive',
      model,
      cwd: tmpDir,
    });
    return { agent, prompt };
  };

  it('should create new session via handleNewSession', async () => {
    const { agent, prompt } = createTestEnv();
    expect(agent.pool.getAllSessions()).toHaveLength(1);

    await handleNewSession('Feature Dev', agent, prompt);
    expect(agent.pool.getAllSessions()).toHaveLength(2);
    expect(agent.pool.activeSession.name).toBe('Feature Dev');
    expect(agent.pool.activeSession.displayIndex).toBe(2);
  });

  it('should rename session via handleRenameSession', async () => {
    const { agent, prompt } = createTestEnv();
    await handleRenameSession('Brand New Name', agent, prompt);
    expect(agent.pool.activeSession.name).toBe('Brand New Name');
  });

  it('should switch session via handleSwitchSession', async () => {
    const { agent, prompt } = createTestEnv();
    await handleNewSession('Second', agent, prompt);
    expect(agent.pool.activeSession.displayIndex).toBe(2);

    await handleSwitchSession('1', agent, prompt);
    expect(agent.pool.activeSession.displayIndex).toBe(1);
  });

  it('should close session via handleCloseSession', async () => {
    const { agent, prompt } = createTestEnv();
    await handleNewSession('Second', agent, prompt);
    expect(agent.pool.getAllSessions()).toHaveLength(2);

    await handleCloseSession('', agent, prompt);
    expect(agent.pool.getAllSessions()).toHaveLength(1);
    expect(agent.pool.activeSession.displayIndex).toBe(1);
  });

  it('should save, list, resume and delete sessions via disk snapshot commands', async () => {
    const { agent, prompt } = createTestEnv();
    agent.session.addMessage({ role: 'user', content: 'Test prompt for snapshot' });

    // Save
    await handleSaveSession('checkpoint-1', agent, prompt);
    const snapshots = agent.pool.listSavedSnapshots();
    expect(snapshots.length).toBeGreaterThanOrEqual(1);
    const found = snapshots.find((s) => s.name === 'checkpoint-1');
    expect(found).toBeDefined();

    // Resume
    if (found) {
      await handleResumeSession(found.id, agent, prompt);
      expect(agent.pool.activeSession.id).toBe(found.id);

      // Delete with confirmation modal (mock confirm true)
      prompt.confirmModal = vi.fn().mockResolvedValue(true);
      await handleDeleteSession(found.id, agent, prompt);
      expect(prompt.confirmModal).toHaveBeenCalled();
      const afterDel = agent.pool.listSavedSnapshots();
      expect(afterDel.find((s) => s.id === found.id)).toBeUndefined();
    }
  });

  it('should support batch session deletion and confirm modals', async () => {
    const { agent, prompt } = createTestEnv();

    // Create 3 saved snapshots
    agent.session.addMessage({ role: 'user', content: 'Msg 1' });
    const s1 = agent.saveActiveSession('batch-1');

    await handleNewSession('batch-2', agent, prompt);
    agent.session.addMessage({ role: 'user', content: 'Msg 2' });
    const s2 = agent.saveActiveSession('batch-2');

    await handleNewSession('batch-3', agent, prompt);
    agent.session.addMessage({ role: 'user', content: 'Msg 3' });
    const s3 = agent.saveActiveSession('batch-3');

    const listBefore = agent.pool.listSavedSnapshots();
    expect(listBefore.length).toBeGreaterThanOrEqual(3);

    // Cancel batch deletion
    prompt.confirmModal = vi.fn().mockResolvedValue(false);
    await handleDeleteSession(`${s1.id} ${s2.id}`, agent, prompt);
    expect(prompt.confirmModal).toHaveBeenCalled();
    expect(agent.pool.listSavedSnapshots().find((s) => s.id === s1.id)).toBeDefined();
    expect(agent.pool.listSavedSnapshots().find((s) => s.id === s2.id)).toBeDefined();

    // Confirm batch deletion of 2 sessions
    prompt.confirmModal = vi.fn().mockResolvedValue(true);
    await handleDeleteSession(`${s1.id} ${s2.id}`, agent, prompt);
    expect(agent.pool.listSavedSnapshots().find((s) => s.id === s1.id)).toBeUndefined();
    expect(agent.pool.listSavedSnapshots().find((s) => s.id === s2.id)).toBeUndefined();
    expect(agent.pool.listSavedSnapshots().find((s) => s.id === s3.id)).toBeDefined();

    // Interactive multiselect deletion
    prompt.multiselectModal = vi.fn().mockResolvedValue([s3.id]);
    prompt.confirmModal = vi.fn().mockResolvedValue(true);
    await handleDeleteSession('', agent, prompt);
    expect(prompt.multiselectModal).toHaveBeenCalled();
    expect(prompt.confirmModal).toHaveBeenCalled();
    expect(agent.pool.listSavedSnapshots().find((s) => s.id === s3.id)).toBeUndefined();
  });

  it('should handle quit guard when sessions are idle vs running', async () => {
    const { agent, prompt } = createTestEnv();

    // All sessions idle: should allow quit directly without modal
    const canExitIdle = await handleQuitWithRunningGuard(agent, prompt);
    expect(canExitIdle).toBe(true);

    // One session running: should trigger confirmModal
    agent.pool.activeSession.setStatus('running');
    prompt.confirmModal = vi.fn().mockResolvedValue(false);

    const canExitCancelled = await handleQuitWithRunningGuard(agent, prompt);
    expect(canExitCancelled).toBe(false);
    expect(prompt.confirmModal).toHaveBeenCalled();

    // Confirm force exit
    prompt.confirmModal = vi.fn().mockResolvedValue(true);
    const canExitConfirmed = await handleQuitWithRunningGuard(agent, prompt);
    expect(canExitConfirmed).toBe(true);
  });

  it('should support /resume --all, /sessions relink, and /sessions prune in isolated QINGMEI_HOME', async () => {
    const prevHome = process.env.QINGMEI_HOME;
    const isolatedHome = fs.mkdtempSync(path.join(os.tmpdir(), 'qingmei-cmd-home-'));
    const wsActive = fs.mkdtempSync(path.join(os.tmpdir(), 'qingmei-cmd-active-'));
    const wsOrphan1 = fs.mkdtempSync(path.join(os.tmpdir(), 'qingmei-cmd-orphan1-'));
    const wsOrphan2 = fs.mkdtempSync(path.join(os.tmpdir(), 'qingmei-cmd-orphan2-'));
    const wsLive = fs.mkdtempSync(path.join(os.tmpdir(), 'qingmei-cmd-live-'));

    try {
      process.env.QINGMEI_HOME = isolatedHome;
      clearWorkspaceIndexCache();

      const agentOrphan1 = new QingmeiAgent({
        workingDirectory: wsOrphan1,
        securityMode: 'interactive',
        llmClient: mockLLMClient,
        activeModel: model,
      });
      agentOrphan1.session.addMessage({ role: 'user', content: 'Orphan 1 work' });
      const snapOrphan1 = agentOrphan1.saveActiveSession('orphan-one');

      const agentOrphan2 = new QingmeiAgent({
        workingDirectory: wsOrphan2,
        securityMode: 'interactive',
        llmClient: mockLLMClient,
        activeModel: model,
      });
      agentOrphan2.session.addMessage({ role: 'user', content: 'Orphan 2 work' });
      agentOrphan2.saveActiveSession('orphan-two');

      const agentLive = new QingmeiAgent({
        workingDirectory: wsLive,
        securityMode: 'interactive',
        llmClient: mockLLMClient,
        activeModel: model,
      });
      agentLive.session.addMessage({ role: 'user', content: 'Live other work' });
      agentLive.saveActiveSession('live-other');

      fs.rmSync(wsOrphan1, { recursive: true, force: true });
      fs.rmSync(wsOrphan2, { recursive: true, force: true });
      clearWorkspaceIndexCache();

      const agent = new QingmeiAgent({
        workingDirectory: wsActive,
        securityMode: 'interactive',
        llmClient: mockLLMClient,
        activeModel: model,
      });
      const prompt = new TuiPrompt({
        mode: 'interactive',
        model,
        cwd: wsActive,
      });

      // 1. /resume --all should show [missing] orphans first and allow resuming
      prompt.selectModal = vi.fn().mockImplementation(async (cfg: any) => {
        expect(cfg.options[0].label).toContain('[missing]');
        const match = cfg.options.find((o: any) => o.value.endsWith(`::${snapOrphan1.id}`));
        return match?.value || null;
      });
      await handleResumeSession('--all', agent, prompt);
      expect(agent.pool.activeSession.id).toBe(snapOrphan1.id);

      // 2. /sessions relink merges orphan1 into active workspace
      const orphan1Entry = agent
        .listOtherWorkspaces()
        .find((w) => w.rootPath === resolveCanonicalPath(wsOrphan1))!;
      prompt.selectModal = vi.fn().mockResolvedValue(orphan1Entry.id);
      prompt.confirmModal = vi.fn().mockResolvedValue(true);
      await handleRelinkWorkspace('', agent, prompt);
      expect(agent.pool.listSavedSnapshots().some((s) => s.id === snapOrphan1.id)).toBe(true);

      // 3. /sessions prune lists only remaining orphan2, requires multiselect + confirm
      const orphan2Entry = agent
        .listOrphanWorkspaces()
        .find((w) => w.rootPath === resolveCanonicalPath(wsOrphan2))!;
      prompt.multiselectModal = vi.fn().mockImplementation(async (cfg: any) => {
        expect(cfg.options).toHaveLength(1);
        expect(cfg.options[0].value).toBe(orphan2Entry.id);
        expect(cfg.options[0].label).toContain(orphan2Entry.rootPath);
        return [orphan2Entry.id];
      });
      prompt.confirmModal = vi.fn().mockResolvedValue(true);
      await handlePruneWorkspaces(agent, prompt);
      expect(agent.listOrphanWorkspaces()).toHaveLength(0);
      expect(agentLive.pool.listSavedSnapshots()).toHaveLength(1);
    } finally {
      clearWorkspaceIndexCache();
      if (prevHome === undefined) {
        delete process.env.QINGMEI_HOME;
      } else {
        process.env.QINGMEI_HOME = prevHome;
      }
      fs.rmSync(isolatedHome, { recursive: true, force: true });
      fs.rmSync(wsActive, { recursive: true, force: true });
      fs.rmSync(wsOrphan1, { recursive: true, force: true });
      fs.rmSync(wsOrphan2, { recursive: true, force: true });
      fs.rmSync(wsLive, { recursive: true, force: true });
    }
  });

  it('should skip auto-save on empty sessions during close and exit while saving non-empty sessions', async () => {
    const prevHome = process.env.QINGMEI_HOME;
    const isolatedHome = fs.mkdtempSync(path.join(os.tmpdir(), 'qingmei-empty-save-home-'));
    const wsEmpty = fs.mkdtempSync(path.join(os.tmpdir(), 'qingmei-empty-ws-'));
    const wsNonEmpty = fs.mkdtempSync(path.join(os.tmpdir(), 'qingmei-nonempty-ws-'));

    try {
      process.env.QINGMEI_HOME = isolatedHome;
      clearWorkspaceIndexCache();

      const emptyAgent = new QingmeiAgent({
        workingDirectory: wsEmpty,
        securityMode: 'interactive',
        llmClient: mockLLMClient,
        activeModel: model,
      });
      const emptyPrompt = new TuiPrompt({
        mode: 'interactive',
        model,
        cwd: wsEmpty,
      });

      emptyAgent.pool.closeSession();
      const canExit = await handleQuitWithRunningGuard(emptyAgent, emptyPrompt);
      expect(canExit).toBe(true);
      expect(fs.existsSync(getWorkspaceIndexPath())).toBe(false);
      expect(emptyAgent.pool.listSavedSnapshots()).toHaveLength(0);

      const activeAgent = new QingmeiAgent({
        workingDirectory: wsNonEmpty,
        securityMode: 'interactive',
        llmClient: mockLLMClient,
        activeModel: model,
      });
      const activePrompt = new TuiPrompt({
        mode: 'interactive',
        model,
        cwd: wsNonEmpty,
      });
      activeAgent.session.addMessage({ role: 'user', content: 'Actual conversation' });
      expect(await handleQuitWithRunningGuard(activeAgent, activePrompt)).toBe(true);
      expect(fs.existsSync(getWorkspaceIndexPath())).toBe(true);
      expect(activeAgent.pool.listSavedSnapshots()).toHaveLength(1);
    } finally {
      clearWorkspaceIndexCache();
      if (prevHome === undefined) {
        delete process.env.QINGMEI_HOME;
      } else {
        process.env.QINGMEI_HOME = prevHome;
      }
      fs.rmSync(isolatedHome, { recursive: true, force: true });
      fs.rmSync(wsEmpty, { recursive: true, force: true });
      fs.rmSync(wsNonEmpty, { recursive: true, force: true });
    }
  });

  it('should display [interrupted] and [running] state badges in /sessions output', async () => {
    const prevHome = process.env.QINGMEI_HOME;
    const isolatedHome = fs.mkdtempSync(path.join(os.tmpdir(), 'qingmei-list-state-home-'));
    const ws = fs.mkdtempSync(path.join(os.tmpdir(), 'qingmei-list-state-ws-'));

    try {
      process.env.QINGMEI_HOME = isolatedHome;
      clearWorkspaceIndexCache();

      const agent = new QingmeiAgent({
        workingDirectory: ws,
        securityMode: 'interactive',
        llmClient: mockLLMClient,
        activeModel: model,
      });
      const prompt = new TuiPrompt({
        mode: 'interactive',
        model,
        cwd: ws,
      });
      const historyLines: string[] = [];
      prompt.addHistory = vi.fn((entry: string | string[]) => {
        if (Array.isArray(entry)) historyLines.push(...entry);
        else historyLines.push(entry);
      });

      agent.session.addMessage({ role: 'user', content: 'interrupted task' });
      agent.saveActiveSession('snap-int', 'interrupted');
      await handleNewSession('snap-run', agent, prompt);
      agent.session.addMessage({ role: 'user', content: 'running task' });
      agent.saveActiveSession('snap-run', 'running');

      historyLines.length = 0;
      await handleListSessions(agent, prompt);
      const output = historyLines.join('\n');
      expect(output).toContain('[interrupted]');
      expect(output).toContain('[running]');
    } finally {
      clearWorkspaceIndexCache();
      if (prevHome === undefined) {
        delete process.env.QINGMEI_HOME;
      } else {
        process.env.QINGMEI_HOME = prevHome;
      }
      fs.rmSync(isolatedHome, { recursive: true, force: true });
      fs.rmSync(ws, { recursive: true, force: true });
    }
  });
});
