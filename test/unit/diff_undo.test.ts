import { describe, it, expect, beforeEach, afterEach } from 'vitest';
import fs from 'fs';
import os from 'os';
import path from 'path';
import { buildEditDiffPreview, buildWriteDiffPreview } from '../../src/core/diff.js';
import { FileChangeTracker } from '../../src/core/undo.js';
import { SecurityGuard } from '../../src/core/security.js';
import { editFileTool, writeFileTool } from '../../src/tools/builtin/index.js';
import { ConfirmActionDetails } from '../../src/tools/types.js';
import { renderModalOverlay } from '../../src/cli/ui/modals.js';
import { stripAnsi } from '../../src/cli/ui/layout.js';

describe('Diff Preview Engine, Diff Confirm Modal & /undo FileChangeTracker', () => {
  let tmpDir: string;

  beforeEach(() => {
    tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'qingmei-diff-undo-'));
  });

  afterEach(() => {
    fs.rmSync(tmpDir, { recursive: true, force: true });
  });

  it('should build accurate diff previews for edit_file and write_file', () => {
    const file = path.join(tmpDir, 'demo.ts');
    fs.writeFileSync(file, 'line 1\nconst maxSteps = 25;\nline 3\nline 4\n', 'utf-8');

    const editPreview = buildEditDiffPreview(
      'demo.ts',
      'const maxSteps = 25;',
      'const maxSteps = 30;\nconst loopGuard = true;',
      tmpDir
    );
    expect(editPreview.title).toContain('demo.ts');
    expect(editPreview.lines[0].text).toContain('@@ line 2 @@');
    expect(editPreview.lines.some((l) => l.type === 'del' && l.text.includes('maxSteps = 25'))).toBe(true);
    expect(editPreview.lines.some((l) => l.type === 'add' && l.text.includes('loopGuard = true'))).toBe(true);
    expect(editPreview.lines.some((l) => l.type === 'context' && l.text.includes('line 1'))).toBe(true);

    // Overwrite preview focuses on changed region
    const overwritePreview = buildWriteDiffPreview(
      'demo.ts',
      'line 1\nconst maxSteps = 99;\nline 3\nline 4\n',
      tmpDir
    );
    expect(overwritePreview.title).toContain('Overwrite');
    expect(overwritePreview.lines[0].text).toContain('@@ line 2 @@');
    expect(overwritePreview.lines.some((l) => l.type === 'del' && l.text.includes('25'))).toBe(true);
    expect(overwritePreview.lines.some((l) => l.type === 'add' && l.text.includes('99'))).toBe(true);

    // New file preview
    const newPreview = buildWriteDiffPreview('brand_new.ts', 'export const x = 1;\n', tmpDir);
    expect(newPreview.title).toContain('New File');
    expect(newPreview.lines[0].text).toContain('@@ new file @@');
  });

  it('should pass structured diffLines to confirmAction via SecurityGuard for edit_file and write_file', async () => {
    fs.writeFileSync(path.join(tmpDir, 'app.ts'), 'export const v = 1;\n', 'utf-8');
    const guard = new SecurityGuard();

    let capturedDetails: ConfirmActionDetails | undefined;
    const res = await guard.checkPermission(
      editFileTool,
      { path: 'app.ts', oldText: 'v = 1;', newText: 'v = 2;' },
      {
        workingDirectory: tmpDir,
        securityMode: 'interactive',
        confirmAction: async (_desc, details) => {
          capturedDetails = details;
          return true;
        },
      }
    );

    expect(res.allowed).toBe(true);
    expect(capturedDetails?.toolName).toBe('edit_file');
    expect(capturedDetails?.diffLines?.length).toBeGreaterThan(0);
    expect(capturedDetails?.diffLines?.some((l) => l.type === 'add' && l.text.includes('v = 2;'))).toBe(true);
  });

  it('should record file mutations and rollback edits and new files in LIFO order via FileChangeTracker', async () => {
    const tracker = new FileChangeTracker();
    const ctx = {
      workingDirectory: tmpDir,
      securityMode: 'auto' as const,
      onFileMutated: (rec: any) => tracker.record(rec),
    };

    // 1. Create a new file via write_file
    const w1 = await writeFileTool.execute({ path: 'created.ts', content: 'v1\n' }, ctx);
    expect(w1.success).toBe(true);
    expect(tracker.count).toBe(1);

    // 2. Edit the file via edit_file
    const e1 = await editFileTool.execute({ path: 'created.ts', oldText: 'v1', newText: 'v2' }, ctx);
    expect(e1.success).toBe(true);
    expect(tracker.count).toBe(2);
    expect(fs.readFileSync(path.join(tmpDir, 'created.ts'), 'utf-8')).toBe('v2\n');

    // Undo #1: restores v1
    const undo1 = tracker.undoLast(1);
    expect(undo1).toHaveLength(1);
    expect(undo1[0].ok).toBe(true);
    expect(undo1[0].action).toBe('restored');
    expect(fs.readFileSync(path.join(tmpDir, 'created.ts'), 'utf-8')).toBe('v1\n');

    // Undo #2: deletes the newly created file
    const undo2 = tracker.undoLast(1);
    expect(undo2).toHaveLength(1);
    expect(undo2[0].ok).toBe(true);
    expect(undo2[0].action).toBe('deleted');
    expect(fs.existsSync(path.join(tmpDir, 'created.ts'))).toBe(false);
    expect(tracker.count).toBe(0);
  });

  it('should render scrollable diff_confirm modal with scroll indicator for long diffs', () => {
    const longDiff = Array.from({ length: 20 }, (_, i) => ({
      type: i % 2 === 0 ? ('del' as const) : ('add' as const),
      text: `${i % 2 === 0 ? '-' : '+'} line ${i + 1}`,
    }));

    const rendered = renderModalOverlay(
      {
        type: 'diff_confirm',
        title: 'Confirm File Edit: big.ts',
        summary: 'Edit "big.ts" (-10/+10 lines)',
        diffLines: longDiff,
        scrollOffset: 3,
        selectedIndex: 0,
      },
      100
    );

    const plain = stripAnsi(rendered.join('\n'));
    expect(plain).toContain('Confirm File Edit: big.ts');
    expect(plain).toContain('lines 4-15/20');
    expect(plain).toContain('[ Yes (Apply) ]');
    expect(plain).toContain('[ No (Reject) ]');
  });
});
