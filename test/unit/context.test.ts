import { describe, it, expect } from 'vitest';
import { ContextManager, estimateTokenCount, formatTokenNumber } from '../../src/core/context.js';
import { getModelMetadata } from '../../src/config/loader.js';
import fs from 'fs';
import path from 'path';
import os from 'os';

describe('ContextManager & Prompt Assembly (QINGMEI.md & AGENTS.md)', () => {
  it('should inject project-level AGENTS.md into System Prompt if present', () => {
    const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'qingmei-agents-test-'));
    const agentsMdPath = path.join(tmpDir, 'AGENTS.md');
    fs.writeFileSync(
      agentsMdPath,
      'Project Guideline: Always use pnpm and follow strict clean architecture.',
      'utf-8'
    );

    const model = getModelMetadata('deepseek-chat', 'deepseek');
    const contextManager = new ContextManager({
      workingDirectory: tmpDir,
      activeModel: model,
    });

    const prompt = contextManager.buildSystemPrompt();
    expect(prompt).toContain('# Project Guidelines (AGENTS.md):');
    expect(prompt).toContain('Always use pnpm and follow strict clean architecture.');

    // Cleanup
    fs.rmSync(tmpDir, { recursive: true, force: true });
  });

  it('should assemble global and hierarchical project AGENTS.md into System Prompt', () => {
    const tmpHome = fs.mkdtempSync(path.join(os.tmpdir(), 'qingmei-home-test-'));
    const tmpRepo = fs.mkdtempSync(path.join(os.tmpdir(), 'qingmei-repo-test-'));
    const prevHome = process.env.QINGMEI_HOME;
    const prevCeiling = process.env.GIT_CEILING_DIRECTORIES;
    process.env.QINGMEI_HOME = tmpHome;
    process.env.GIT_CEILING_DIRECTORIES = path.dirname(tmpRepo);

    try {
      fs.writeFileSync(path.join(tmpHome, 'AGENTS.md'), 'Global directive alpha', 'utf-8');
      fs.mkdirSync(path.join(tmpRepo, '.git'), { recursive: true });
      const nestedDir = path.join(tmpRepo, 'apps', 'cli');
      fs.mkdirSync(nestedDir, { recursive: true });
      fs.writeFileSync(path.join(tmpRepo, 'AGENTS.md'), 'Repo directive beta', 'utf-8');
      fs.writeFileSync(path.join(nestedDir, 'AGENTS.md'), 'Package directive gamma', 'utf-8');

      const model = getModelMetadata('deepseek-chat', 'deepseek');
      const contextManager = new ContextManager({
        workingDirectory: nestedDir,
        activeModel: model,
      });

      const prompt = contextManager.buildSystemPrompt();
      expect(prompt).toContain('Global directive alpha');
      expect(prompt).toContain('# Project Guidelines (AGENTS.md):');
      expect(prompt).toContain('Repo directive beta');
      expect(prompt).toContain('Package directive gamma');
    } finally {
      if (prevHome === undefined) delete process.env.QINGMEI_HOME;
      else process.env.QINGMEI_HOME = prevHome;
      if (prevCeiling === undefined) delete process.env.GIT_CEILING_DIRECTORIES;
      else process.env.GIT_CEILING_DIRECTORIES = prevCeiling;
      fs.rmSync(tmpHome, { recursive: true, force: true });
      fs.rmSync(tmpRepo, { recursive: true, force: true });
    }
  });

  it('should accurately estimate token counts for mixed CJK, English and code', () => {
    expect(estimateTokenCount('')).toBe(0);

    // English text
    const enTokens = estimateTokenCount('Hello world! How are you doing today?');
    expect(enTokens).toBeGreaterThan(5);
    expect(enTokens).toBeLessThan(15);

    // CJK text
    const zhTokens = estimateTokenCount('青袂是一个自主终端智能助手');
    expect(zhTokens).toBeGreaterThan(10);


    // Format token numbers
    expect(formatTokenNumber(500)).toBe('500');
    expect(formatTokenNumber(1500)).toBe('1.5k');
    expect(formatTokenNumber(2000)).toBe('2k');
    expect(formatTokenNumber(1000000)).toBe('1M');
    expect(formatTokenNumber(1250000)).toBe('1.25M');
  });

  it('should compute context usage with percentage and formatted display', () => {
    const model = getModelMetadata('deepseek-v4-flash', 'deepseek');
    const contextManager = new ContextManager({
      workingDirectory: '/workspace',
      activeModel: model,
    });

    const usage = contextManager.getContextUsage([
      { role: 'user', content: 'Explain quantum computing in detail.' },
      { role: 'assistant', content: 'Quantum computing is a multidisciplinary field...' },
    ]);

    expect(usage.usedTokens).toBeGreaterThan(50);
    expect(usage.totalTokens).toBe(1000000);
    expect(usage.display).toContain('/1M');
    expect(usage.display).toContain('%');
  });

  it('should sanitize empty assistant messages when preparing messages', () => {
    const model = getModelMetadata('deepseek-chat', 'deepseek');
    const contextManager = new ContextManager({
      workingDirectory: '/workspace',
      activeModel: model,
    });

    const prepared = contextManager.prepareMessages([
      { role: 'user', content: 'hello' },
      { role: 'assistant', content: null, reasoning_content: 'thinking...' }, // Interrupted during reasoning
      { role: 'user', content: 'next question' },
    ]);

    const assistantMsg = prepared.find((m) => m.role === 'assistant');
    expect(assistantMsg).toBeDefined();
    expect(assistantMsg?.content).toBe('[Interrupted]');
  });
});

