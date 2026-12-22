import { describe, it, expect, beforeEach, afterEach } from 'vitest';
import { ToolRegistry } from '../../src/tools/registry.js';
import { ToolDispatcher } from '../../src/core/dispatcher.js';
import { AgentTool } from '../../src/tools/types.js';
import {
  readFileTool,
  writeFileTool,
  editFileTool,
  listDirTool,
  grepSearchTool,
  findFilesTool,
  runCommandTool,
} from '../../src/tools/builtin/index.js';
import fs from 'fs';
import path from 'path';
import os from 'os';

describe('Builtin Tools & ToolRegistry', () => {
  let tmpDir: string;

  beforeEach(() => {
    tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'qingmei-tools-test-'));
  });

  afterEach(() => {
    fs.rmSync(tmpDir, { recursive: true, force: true });
  });

  it('should filter tools based on 4-tier security modes', () => {
    const registry = new ToolRegistry(true);

    // Chat mode: 0 tools
    expect(registry.getToolsForMode('chat')).toHaveLength(0);
    expect(registry.getToolDefinitionsForMode('chat')).toHaveLength(0);

    // Readonly mode: only safe tools
    const readOnlyTools = registry.getToolsForMode('readonly');
    expect(readOnlyTools.every((t) => t.securityLevel === 'safe')).toBe(true);
    expect(readOnlyTools.some((t) => t.name === 'read_file')).toBe(true);
    expect(readOnlyTools.some((t) => t.name === 'grep_search')).toBe(true);
    expect(readOnlyTools.some((t) => t.name === 'find_files')).toBe(true);
    expect(readOnlyTools.some((t) => t.name === 'write_file')).toBe(false);
    expect(readOnlyTools.some((t) => t.name === 'edit_file')).toBe(false);

    // Interactive & Auto mode: all tools
    const allTools = registry.getToolsForMode('interactive');
    expect(allTools.length).toBeGreaterThan(readOnlyTools.length);
    expect(allTools.some((t) => t.name === 'write_file')).toBe(true);
    expect(allTools.some((t) => t.name === 'edit_file')).toBe(true);
  });

  it('should write and read files correctly and guard binary/oversized outputs', async () => {
    const testFile = 'hello.txt';

    const writeRes = await writeFileTool.execute(
      { path: testFile, content: 'Line 1\nLine 2\nLine 3' },
      { workingDirectory: tmpDir, securityMode: 'interactive' }
    );
    expect(writeRes.success).toBe(true);

    const readRes = await readFileTool.execute(
      { path: testFile, startLine: 2, endLine: 2 },
      { workingDirectory: tmpDir, securityMode: 'interactive' }
    );
    expect(readRes.success).toBe(true);
    expect(readRes.output).toContain('2: Line 2');

    // Binary file detection
    fs.writeFileSync(path.join(tmpDir, 'bin.dat'), Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x00, 0x01]));
    const binRes = await readFileTool.execute(
      { path: 'bin.dat' },
      { workingDirectory: tmpDir, securityMode: 'interactive' }
    );
    expect(binRes.success).toBe(false);
    expect(binRes.error).toBe('BINARY_FILE');

    // Oversized output truncation (> 64KB)
    const bigContent = Array.from({ length: 2000 }, (_, i) => `line-${i + 1}-${'x'.repeat(50)}`).join('\n');
    fs.writeFileSync(path.join(tmpDir, 'big.txt'), bigContent, 'utf-8');
    const bigRes = await readFileTool.execute(
      { path: 'big.txt' },
      { workingDirectory: tmpDir, securityMode: 'interactive' }
    );
    expect(bigRes.success).toBe(true);
    expect(bigRes.metadata?.truncated).toBe(true);
    expect(bigRes.output).toContain('Output truncated');
  });

  it('should edit files accurately with uniqueness checks, replaceAll, and CRLF preservation', async () => {
    const ctx = { workingDirectory: tmpDir, securityMode: 'interactive' as const };
    fs.writeFileSync(path.join(tmpDir, 'sample.ts'), 'const a = 1;\nconst b = 1;\nconst c = 2;\n', 'utf-8');

    // Ambiguous match fails when replaceAll is false
    const ambigRes = await editFileTool.execute(
      { path: 'sample.ts', oldText: '= 1;', newText: '= 10;' },
      ctx
    );
    expect(ambigRes.success).toBe(false);
    expect(ambigRes.error).toBe('AMBIGUOUS_MATCH');

    // Unique match succeeds
    const singleRes = await editFileTool.execute(
      { path: 'sample.ts', oldText: 'const a = 1;', newText: 'const a = 42;' },
      ctx
    );
    expect(singleRes.success).toBe(true);
    expect(singleRes.metadata?.replacements).toBe(1);
    expect(fs.readFileSync(path.join(tmpDir, 'sample.ts'), 'utf-8')).toContain('const a = 42;');

    // replaceAll replaces multiple occurrences
    const allRes = await editFileTool.execute(
      { path: 'sample.ts', oldText: 'const ', newText: 'let ', replaceAll: true },
      ctx
    );
    expect(allRes.success).toBe(true);
    expect(allRes.metadata?.replacements).toBe(3);
    expect(fs.readFileSync(path.join(tmpDir, 'sample.ts'), 'utf-8')).toBe(
      'let a = 42;\nlet b = 1;\nlet c = 2;\n'
    );

    // CRLF preservation
    fs.writeFileSync(path.join(tmpDir, 'win.txt'), 'foo\r\nbar\r\nbaz\r\n', 'utf-8');
    const crlfRes = await editFileTool.execute(
      { path: 'win.txt', oldText: 'foo\nbar', newText: 'foo\nqux' },
      ctx
    );
    expect(crlfRes.success).toBe(true);
    expect(fs.readFileSync(path.join(tmpDir, 'win.txt'), 'utf-8')).toBe('foo\r\nqux\r\nbaz\r\n');
  });

  it('should traverse nested directories when list_dir maxDepth > 1', async () => {
    fs.mkdirSync(path.join(tmpDir, 'src', 'nested'), { recursive: true });
    fs.writeFileSync(path.join(tmpDir, 'src', 'index.ts'), 'export {};', 'utf-8');
    fs.writeFileSync(path.join(tmpDir, 'src', 'nested', 'deep.ts'), 'export {};', 'utf-8');

    const shallow = await listDirTool.execute(
      { path: '.', maxDepth: 1 },
      { workingDirectory: tmpDir, securityMode: 'readonly' }
    );
    expect(shallow.success).toBe(true);
    expect(shallow.output).toContain('[DIR]  src/');
    expect(shallow.output).not.toContain('index.ts');

    const deep = await listDirTool.execute(
      { path: '.', maxDepth: 3 },
      { workingDirectory: tmpDir, securityMode: 'readonly' }
    );
    expect(deep.success).toBe(true);
    expect(deep.output).toContain('index.ts');
    expect(deep.output).toContain('deep.ts');
  });

  it('should search code with grep_search and skip node_modules & binary files', async () => {
    fs.mkdirSync(path.join(tmpDir, 'src'), { recursive: true });
    fs.mkdirSync(path.join(tmpDir, 'node_modules', 'pkg'), { recursive: true });

    fs.writeFileSync(path.join(tmpDir, 'src', 'app.ts'), 'export function greetUser() {\n  return "Hello Qingmei";\n}\n');
    fs.writeFileSync(path.join(tmpDir, 'src', 'notes.md'), 'Qingmei CLI documentation\n');
    fs.writeFileSync(path.join(tmpDir, 'node_modules', 'pkg', 'index.js'), 'Qingmei ignored');
    fs.writeFileSync(path.join(tmpDir, 'src', 'binary.bin'), Buffer.from('Qingmei\x00binary'));

    const ctx = { workingDirectory: tmpDir, securityMode: 'readonly' as const };

    const litRes = await grepSearchTool.execute({ pattern: 'Qingmei' }, ctx);
    expect(litRes.success).toBe(true);
    expect(litRes.metadata?.matchCount).toBe(2);
    expect(litRes.output).toContain('src/app.ts:2:');
    expect(litRes.output).toContain('src/notes.md:1:');
    expect(litRes.output).not.toContain('node_modules');
    expect(litRes.output).not.toContain('binary.bin');

    const globRes = await grepSearchTool.execute({ pattern: 'qingmei', glob: '**/*.ts', caseSensitive: false }, ctx);
    expect(globRes.success).toBe(true);
    expect(globRes.metadata?.matchCount).toBe(1);
    expect(globRes.output).toContain('src/app.ts');

    const regexRes = await grepSearchTool.execute({ pattern: 'function\\s+greet\\w+', isRegex: true }, ctx);
    expect(regexRes.success).toBe(true);
    expect(regexRes.metadata?.matchCount).toBe(1);
  });

  it('should locate files with find_files using glob or substring', async () => {
    fs.mkdirSync(path.join(tmpDir, 'src', 'core'), { recursive: true });
    fs.mkdirSync(path.join(tmpDir, 'node_modules', 'dep'), { recursive: true });
    fs.writeFileSync(path.join(tmpDir, 'src', 'core', 'agent.ts'), '');
    fs.writeFileSync(path.join(tmpDir, 'src', 'core', 'context.ts'), '');
    fs.writeFileSync(path.join(tmpDir, 'node_modules', 'dep', 'agent.ts'), '');

    const ctx = { workingDirectory: tmpDir, securityMode: 'readonly' as const };

    const subRes = await findFilesTool.execute({ pattern: 'agent' }, ctx);
    expect(subRes.success).toBe(true);
    expect(subRes.output).toContain('src/core/agent.ts');
    expect(subRes.output).not.toContain('node_modules');

    const globRes = await findFilesTool.execute({ pattern: '**/*.ts' }, ctx);
    expect(globRes.success).toBe(true);
    expect(globRes.metadata?.total).toBe(2);
  });

  it('should cancel run_command when AbortSignal is triggered', async () => {
    const controller = new AbortController();
    setTimeout(() => controller.abort(), 150);

    const start = Date.now();
    const res = await runCommandTool.execute(
      { command: 'sleep 5', timeoutMs: 10000 },
      { workingDirectory: tmpDir, securityMode: 'auto', signal: controller.signal }
    );
    const elapsed = Date.now() - start;

    expect(res.success).toBe(false);
    expect(res.error).toBe('ABORTED');
    expect(elapsed).toBeLessThan(2500);
  });

  it('should serialize concurrent mutating tool calls targeting the same file in ToolDispatcher', async () => {
    const events: string[] = [];
    const slowWriter: AgentTool = {
      name: 'slow_write',
      description: 'Slow mutating file tool',
      parameters: { type: 'object', properties: { path: { type: 'string' }, tag: { type: 'string' } } },
      source: 'builtin',
      securityLevel: 'mutating',
      execute: async (args) => {
        events.push(`start:${args.tag}`);
        await new Promise((r) => setTimeout(r, 50));
        events.push(`end:${args.tag}`);
        return { success: true, output: `wrote ${args.tag}` };
      },
    };

    const registry = new ToolRegistry(false);
    registry.register(slowWriter);
    const dispatcher = new ToolDispatcher(registry);
    const ctx = { workingDirectory: tmpDir, securityMode: 'auto' as const };

    // Two concurrent mutations to the SAME file must serialize
    await Promise.all([
      dispatcher.dispatch('slow_write', { path: 'shared.txt', tag: 'A' }, ctx),
      dispatcher.dispatch('slow_write', { path: 'shared.txt', tag: 'B' }, ctx),
    ]);
    expect(events).toEqual(['start:A', 'end:A', 'start:B', 'end:B']);

    // Two concurrent mutations to DIFFERENT files run in parallel
    events.length = 0;
    await Promise.all([
      dispatcher.dispatch('slow_write', { path: 'file1.txt', tag: 'X' }, ctx),
      dispatcher.dispatch('slow_write', { path: 'file2.txt', tag: 'Y' }, ctx),
    ]);
    expect(events.slice(0, 2)).toEqual(['start:X', 'start:Y']);
  });
});
