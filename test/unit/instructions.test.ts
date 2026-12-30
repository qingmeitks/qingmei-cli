import { describe, it, expect, beforeEach, afterEach } from 'vitest';
import fs from 'fs';
import os from 'os';
import path from 'path';
import { ensureQingmeiEnvironment, getModelMetadata } from '../../src/config/loader.js';
import {
  ContextManager,
  discoverGlobalInstructions,
  discoverProjectInstructions,
  loadLayeredInstructions,
  truncateUtf8ByBytes,
  DEFAULT_INSTRUCTIONS_MAX_BYTES,
} from '../../src/core/context.js';

function createTempDir(prefix: string): string {
  return fs.mkdtempSync(path.join(os.tmpdir(), prefix));
}

describe('Layered Instructions (Global & Hierarchical Project AGENTS.md)', () => {
  let tmpHome: string;
  let tmpRoot: string;
  let prevQingmeiHome: string | undefined;
  let prevGitCeiling: string | undefined;

  beforeEach(() => {
    tmpHome = createTempDir('qingmei-inst-home-');
    tmpRoot = createTempDir('qingmei-inst-proj-');
    prevQingmeiHome = process.env.QINGMEI_HOME;
    prevGitCeiling = process.env.GIT_CEILING_DIRECTORIES;
    process.env.QINGMEI_HOME = tmpHome;
    process.env.GIT_CEILING_DIRECTORIES = path.dirname(tmpRoot);
  });

  afterEach(() => {
    if (prevQingmeiHome === undefined) delete process.env.QINGMEI_HOME;
    else process.env.QINGMEI_HOME = prevQingmeiHome;
    if (prevGitCeiling === undefined) delete process.env.GIT_CEILING_DIRECTORIES;
    else process.env.GIT_CEILING_DIRECTORIES = prevGitCeiling;
    fs.rmSync(tmpHome, { recursive: true, force: true });
    fs.rmSync(tmpRoot, { recursive: true, force: true });
  });

  it('discovers global AGENTS.md under dynamic QINGMEI_HOME and injects it', () => {
    const globalAgents = path.join(tmpHome, 'AGENTS.md');
    fs.writeFileSync(globalAgents, 'Global rule: always use strict TypeScript.', 'utf-8');

    const sources = discoverGlobalInstructions();
    expect(sources).toHaveLength(1);
    expect(sources[0].scope).toBe('global');
    expect(sources[0].fileName).toBe('AGENTS.md');
    expect(sources[0].content).toBe('Global rule: always use strict TypeScript.');

    const model = getModelMetadata('deepseek-flash', 'deepseek');
    const ctx = new ContextManager({ workingDirectory: tmpRoot, activeModel: model });
    const prompt = ctx.buildSystemPrompt();
    expect(prompt).toContain('# Global User Directives (');
    expect(prompt).toContain('AGENTS.md');
    expect(prompt).toContain('Global rule: always use strict TypeScript.');
  });

  it('prefers global AGENTS.override.md over global AGENTS.md', () => {
    fs.writeFileSync(path.join(tmpHome, 'AGENTS.md'), 'Base global rule', 'utf-8');
    fs.writeFileSync(path.join(tmpHome, 'AGENTS.override.md'), 'Override global rule', 'utf-8');

    const sources = discoverGlobalInstructions();
    expect(sources).toHaveLength(1);
    expect(sources[0].fileName).toBe('AGENTS.override.md');
    expect(sources[0].content).toBe('Override global rule');
  });

  it('does not auto-generate QINGMEI.md or AGENTS.md in ensureQingmeiEnvironment', () => {
    ensureQingmeiEnvironment();
    expect(fs.existsSync(path.join(tmpHome, 'QINGMEI.md'))).toBe(false);
    expect(fs.existsSync(path.join(tmpHome, 'AGENTS.md'))).toBe(false);
  });

  it('uses exclusive global precedence: AGENTS.override.md > AGENTS.md > AGENTS.markdown > QINGMEI.md', () => {
    const qingmeiMd = path.join(tmpHome, 'QINGMEI.md');
    const agentsMarkdown = path.join(tmpHome, 'AGENTS.markdown');
    const agentsMd = path.join(tmpHome, 'AGENTS.md');
    const overrideMd = path.join(tmpHome, 'AGENTS.override.md');

    const model = getModelMetadata('deepseek-flash', 'deepseek');
    const ctx = new ContextManager({ workingDirectory: tmpRoot, activeModel: model });

    // Case 1: Only QINGMEI.md exists -> exact content preserved
    fs.writeFileSync(qingmeiMd, 'Legacy global rule', 'utf-8');
    expect(discoverGlobalInstructions().map((s) => s.fileName)).toEqual(['QINGMEI.md']);
    expect(ctx.readGlobalInstructions()).toBe('Legacy global rule');

    // Case 2: QINGMEI.md + AGENTS.markdown -> AGENTS.markdown wins exclusively
    fs.writeFileSync(agentsMarkdown, 'Markdown global rule', 'utf-8');
    expect(discoverGlobalInstructions().map((s) => s.fileName)).toEqual(['AGENTS.markdown']);
    expect(ctx.readGlobalInstructions()).toBe('Markdown global rule');

    // Case 3: QINGMEI.md + AGENTS.md -> ONLY AGENTS.md loaded
    fs.writeFileSync(agentsMd, 'Custom global AGENTS rule', 'utf-8');
    const sources = discoverGlobalInstructions();
    expect(sources).toHaveLength(1);
    expect(sources[0].fileName).toBe('AGENTS.md');
    expect(ctx.readGlobalInstructions()).toBe('Custom global AGENTS rule');
    expect(ctx.buildSystemPrompt()).not.toContain('Legacy global rule');

    // Case 4: AGENTS.override.md wins over AGENTS.md and QINGMEI.md
    fs.writeFileSync(overrideMd, 'Override global rule', 'utf-8');
    expect(discoverGlobalInstructions().map((s) => s.fileName)).toEqual(['AGENTS.override.md']);
    expect(ctx.readGlobalInstructions()).toBe('Override global rule');
  });

  it('discovers hierarchical project AGENTS.md from git root down to cwd', () => {
    fs.mkdirSync(path.join(tmpRoot, '.git'), { recursive: true });
    const packagesDir = path.join(tmpRoot, 'packages');
    const appDir = path.join(packagesDir, 'app');
    fs.mkdirSync(appDir, { recursive: true });

    fs.writeFileSync(path.join(tmpRoot, 'AGENTS.md'), 'Root rule', 'utf-8');
    fs.writeFileSync(path.join(packagesDir, 'AGENTS.md'), 'Packages rule', 'utf-8');
    fs.writeFileSync(path.join(appDir, 'AGENTS.md'), 'App rule', 'utf-8');

    const { sources } = discoverProjectInstructions(appDir);
    expect(sources.map((s) => s.displayPath)).toEqual([
      'AGENTS.md',
      'packages/AGENTS.md',
      'packages/app/AGENTS.md',
    ]);
    expect(sources.map((s) => s.content)).toEqual(['Root rule', 'Packages rule', 'App rule']);

    const model = getModelMetadata('deepseek-flash', 'deepseek');
    const ctx = new ContextManager({ workingDirectory: appDir, activeModel: model });
    const prompt = ctx.buildSystemPrompt();
    expect(prompt).toContain('# Project Guidelines (AGENTS.md):');
    expect(prompt).toContain('later (closer) files take precedence');
    expect(prompt.indexOf('Root rule')).toBeLessThan(prompt.indexOf('Packages rule'));
    expect(prompt.indexOf('Packages rule')).toBeLessThan(prompt.indexOf('App rule'));
  });

  it('respects git worktree (.git file) boundary and subdirectory AGENTS.override.md', () => {
    // Parent repo has an AGENTS.md outside the worktree
    fs.mkdirSync(path.join(tmpRoot, '.git'), { recursive: true });
    fs.writeFileSync(path.join(tmpRoot, 'AGENTS.md'), 'Outer repo rule', 'utf-8');

    const worktreeDir = path.join(tmpRoot, 'wt');
    const subDir = path.join(worktreeDir, 'src');
    fs.mkdirSync(subDir, { recursive: true });
    fs.writeFileSync(path.join(worktreeDir, '.git'), 'gitdir: ../.git/worktrees/wt\n', 'utf-8');
    fs.writeFileSync(path.join(worktreeDir, 'AGENTS.md'), 'Worktree root rule', 'utf-8');
    fs.writeFileSync(path.join(subDir, 'AGENTS.md'), 'Sub base rule', 'utf-8');
    fs.writeFileSync(path.join(subDir, 'AGENTS.override.md'), 'Sub override rule', 'utf-8');

    const { sources } = discoverProjectInstructions(subDir);
    expect(sources.map((s) => s.displayPath)).toEqual([
      'AGENTS.md',
      'src/AGENTS.override.md',
    ]);
    expect(sources.map((s) => s.content)).toEqual(['Worktree root rule', 'Sub override rule']);
    expect(sources.some((s) => s.content.includes('Outer repo rule'))).toBe(false);
  });

  it('supports fallback filenames and deduplicates cwd === QINGMEI_HOME and symlinks', () => {
    // Fallback filename in project
    const fallbackDir = path.join(tmpRoot, 'fallback');
    fs.mkdirSync(fallbackDir, { recursive: true });
    fs.writeFileSync(path.join(fallbackDir, 'AGENTS.markdown'), 'Markdown fallback rule', 'utf-8');
    expect(discoverProjectInstructions(fallbackDir).sources[0].content).toBe(
      'Markdown fallback rule'
    );

    // Dedup when cwd equals QINGMEI_HOME
    fs.writeFileSync(path.join(tmpHome, 'AGENTS.md'), 'Shared home rule', 'utf-8');
    const loaded = loadLayeredInstructions(tmpHome);
    expect(loaded.globalSources).toHaveLength(1);
    expect(loaded.projectSources).toHaveLength(0);
    expect(loaded.allSources).toHaveLength(1);

    // Dedup symlinked AGENTS.md pointing to same file as AGENTS.override.md
    const linkDir = path.join(tmpRoot, 'symlink-test');
    fs.mkdirSync(linkDir, { recursive: true });
    const targetFile = path.join(linkDir, 'AGENTS.md');
    fs.writeFileSync(targetFile, 'Single real rule', 'utf-8');
    fs.symlinkSync(targetFile, path.join(linkDir, 'AGENTS.override.md'));
    const linkLoaded = discoverProjectInstructions(linkDir);
    expect(linkLoaded.sources).toHaveLength(1);
    expect(linkLoaded.sources[0].content).toBe('Single real rule');
  });

  it('gracefully ignores directories named AGENTS.md and empty/whitespace files', () => {
    const weirdDir = path.join(tmpRoot, 'weird');
    const childDir = path.join(weirdDir, 'child');
    fs.mkdirSync(path.join(weirdDir, '.git'), { recursive: true });
    fs.mkdirSync(path.join(weirdDir, 'AGENTS.md'), { recursive: true }); // Directory, not file
    fs.mkdirSync(childDir, { recursive: true });
    fs.writeFileSync(path.join(childDir, 'AGENTS.md'), '   \n\t  ', 'utf-8');
    fs.writeFileSync(path.join(childDir, 'AGENTS.markdown'), 'Valid child rule', 'utf-8');

    const { sources } = discoverProjectInstructions(childDir);
    expect(sources).toHaveLength(1);
    expect(sources[0].fileName).toBe('AGENTS.markdown');
    expect(sources[0].content).toBe('Valid child rule');
  });

  it('truncates UTF-8 / CJK content safely within the shared byte budget', () => {
    const cjkText = '青袂指令规则测试'.repeat(40);
    const maxBytes = 120;
    const result = truncateUtf8ByBytes(cjkText, maxBytes);
    expect(result.truncated).toBe(true);
    expect(Buffer.byteLength(result.content, 'utf-8')).toBeLessThanOrEqual(maxBytes);
    expect(result.content).toContain('[Truncated: exceeded instruction size budget]');
    // Round-trip UTF-8 must contain no replacement characters
    expect(Buffer.from(result.content, 'utf-8').toString('utf-8')).not.toContain('\uFFFD');

    fs.writeFileSync(path.join(tmpHome, 'AGENTS.md'), 'G'.repeat(80), 'utf-8');
    fs.writeFileSync(path.join(tmpRoot, 'AGENTS.md'), 'P'.repeat(200), 'utf-8');
    const loaded = loadLayeredInstructions(tmpRoot, { maxBytes: 180 });
    expect(loaded.truncated).toBe(true);
    expect(loaded.totalBytes).toBeLessThanOrEqual(180);
    expect(loaded.globalSources).toHaveLength(1);
    expect(loaded.projectSources).toHaveLength(1);
    expect(loaded.projectSources[0].truncated).toBe(true);
    expect(DEFAULT_INSTRUCTIONS_MAX_BYTES).toBe(64 * 1024);
  });
});
