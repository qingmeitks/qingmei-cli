import { describe, it, expect, beforeEach, afterEach, vi } from 'vitest';
import fs from 'fs';
import path from 'path';
import os from 'os';
import {
  clearWorkspaceIndexCache,
  computeLegacyWorkspaceHash,
  getGitFingerprint,
  getWorkspaceIndexPath,
  resolveWorkspace,
  resolveWorkspaceRoot,
  WorkspaceIndex,
} from '../../src/core/session/workspace_index.js';
import {
  SessionSnapshot,
  saveSessionSnapshot,
  loadSessionSnapshot,
  listSessionSnapshots,
  listAllSessionSnapshots,
  listOrphanWorkspaces,
  pruneWorkspacesByIds,
  relinkWorkspaceSessions,
  exportSessionToMarkdown,
  getWorkspaceSessionDir,
} from '../../src/core/session/storage.js';
import { getSessionsDir, getExportDir } from '../../src/config/defaults.js';
import { resolveCanonicalPath } from '../../src/core/security/trust.js';

function makeSnapshot(id: string, cwd: string, overrides: Partial<SessionSnapshot> = {}): SessionSnapshot {
  const now = Date.now();
  return {
    id,
    name: overrides.name,
    cwd,
    createdAt: overrides.createdAt ?? now - 1000,
    updatedAt: overrides.updatedAt ?? now,
    messageCount: overrides.messageCount ?? 2,
    usedTokens: overrides.usedTokens ?? 100,
    preview: overrides.preview ?? `Preview for ${id}`,
    messages: overrides.messages ?? [
      { role: 'user', content: `Prompt ${id}` },
      { role: 'assistant', content: `Reply ${id}` },
    ],
  };
}

function createFakeGitRepo(dirPath: string, originUrl?: string): void {
  const gitDir = path.join(dirPath, '.git');
  fs.mkdirSync(gitDir, { recursive: true });
  if (originUrl) {
    fs.writeFileSync(
      path.join(gitDir, 'config'),
      `[core]\n\trepositoryformatversion = 0\n[remote "origin"]\n\turl = ${originUrl}\n`,
      'utf-8'
    );
  }
}

describe('Resilient Workspace Index & Legacy Adoption', () => {
  let prevQingmeiHome: string | undefined;
  let tmpHome: string;
  let tmpRoot: string;

  beforeEach(() => {
    prevQingmeiHome = process.env.QINGMEI_HOME;
    tmpHome = fs.mkdtempSync(path.join(os.tmpdir(), 'qingmei-home-ws-test-'));
    tmpRoot = fs.mkdtempSync(path.join(os.tmpdir(), 'qingmei-projects-ws-test-'));
    process.env.QINGMEI_HOME = tmpHome;
    clearWorkspaceIndexCache();
  });

  afterEach(() => {
    vi.restoreAllMocks();
    clearWorkspaceIndexCache();
    if (prevQingmeiHome === undefined) {
      delete process.env.QINGMEI_HOME;
    } else {
      process.env.QINGMEI_HOME = prevQingmeiHome;
    }
    fs.rmSync(tmpHome, { recursive: true, force: true });
    fs.rmSync(tmpRoot, { recursive: true, force: true });
  });

  it('auto-rebinds same-filesystem directory rename/move via O(1) inode index', () => {
    const dirA = path.join(tmpRoot, 'project-alpha');
    const dirB = path.join(tmpRoot, 'nested', 'project-beta');
    fs.mkdirSync(dirA, { recursive: true });
    fs.mkdirSync(path.dirname(dirB), { recursive: true });

    saveSessionSnapshot(makeSnapshot('sess_move_1', dirA, { name: 'before-rename' }));

    const canonA = resolveCanonicalPath(dirA);
    const canonB = resolveCanonicalPath(dirB);
    const indexPath = getWorkspaceIndexPath();
    expect(fs.existsSync(indexPath)).toBe(true);

    const beforeIndex = JSON.parse(fs.readFileSync(indexPath, 'utf-8')) as WorkspaceIndex;
    const wsId = beforeIndex.byPath[canonA];
    expect(wsId).toBeDefined();
    expect(wsId).toMatch(/^project-alpha_[0-9a-f]{8}$/);

    // Same-filesystem rename/move
    fs.renameSync(dirA, dirB);
    clearWorkspaceIndexCache();

    const snaps = listSessionSnapshots(dirB);
    expect(snaps).toHaveLength(1);
    expect(snaps[0].id).toBe('sess_move_1');
    expect(snaps[0].name).toBe('before-rename');

    const afterIndex = JSON.parse(fs.readFileSync(indexPath, 'utf-8')) as WorkspaceIndex;
    expect(afterIndex.byPath[canonA]).toBeUndefined();
    expect(afterIndex.byPath[canonB]).toBe(wsId);
    expect(afterIndex.workspaces[wsId].rootPath).toBe(canonB);
  });

  it('isolates multiple clones and git worktrees while unifying subdirectories', () => {
    const clone1 = path.join(tmpRoot, 'repo-clone-1');
    const clone2 = path.join(tmpRoot, 'repo-clone-2');
    const worktree1 = path.join(tmpRoot, 'repo-wt-feat');
    const clone1Sub = path.join(clone1, 'src', 'deep');

    createFakeGitRepo(clone1, 'git@github.com:org/example.git');
    createFakeGitRepo(clone2, 'https://github.com/org/example.git');
    fs.mkdirSync(clone1Sub, { recursive: true });

    // Create simulated git worktree pointing to clone1/.git/worktrees/wt-feat
    const wtMetaDir = path.join(clone1, '.git', 'worktrees', 'wt-feat');
    fs.mkdirSync(wtMetaDir, { recursive: true });
    fs.writeFileSync(path.join(wtMetaDir, 'commondir'), '../..\n', 'utf-8');
    fs.mkdirSync(worktree1, { recursive: true });
    fs.writeFileSync(path.join(worktree1, '.git'), `gitdir: ${wtMetaDir}\n`, 'utf-8');

    expect(getGitFingerprint(clone1)).toBe('github.com/org/example');
    expect(getGitFingerprint(clone2)).toBe('github.com/org/example');
    expect(getGitFingerprint(worktree1)).toBe('github.com/org/example');

    expect(resolveWorkspaceRoot(clone1Sub)).toBe(resolveCanonicalPath(clone1));
    expect(resolveWorkspaceRoot(clone2)).toBe(resolveCanonicalPath(clone2));
    expect(resolveWorkspaceRoot(worktree1)).toBe(resolveCanonicalPath(worktree1));

    saveSessionSnapshot(makeSnapshot('sess_clone1', clone1));
    saveSessionSnapshot(makeSnapshot('sess_clone2', clone2));
    saveSessionSnapshot(makeSnapshot('sess_wt1', worktree1));

    // Subdirectory shares clone1 sessions
    const subSnaps = listSessionSnapshots(clone1Sub);
    expect(subSnaps.map((s) => s.id)).toEqual(['sess_clone1']);

    // Clone2 and worktree1 are strictly isolated
    expect(listSessionSnapshots(clone2).map((s) => s.id)).toEqual(['sess_clone2']);
    expect(listSessionSnapshots(worktree1).map((s) => s.id)).toEqual(['sess_wt1']);
  });

  it('enforces triple anti-false-positive guards and skips zero inodes', () => {
    const dirA = path.join(tmpRoot, 'guard-a');
    const dirB = path.join(tmpRoot, 'guard-b');
    fs.mkdirSync(dirA, { recursive: true });
    fs.mkdirSync(dirB, { recursive: true });

    const canonA = resolveCanonicalPath(dirA);
    const canonB = resolveCanonicalPath(dirB);
    const statB = fs.statSync(canonB, { bigint: true });
    const indexPath = getWorkspaceIndexPath();

    // Guard 1: old rootPath still exists -> refuse inode rebind
    saveSessionSnapshot(makeSnapshot('sess_guard_1', dirA));
    let index = JSON.parse(fs.readFileSync(indexPath, 'utf-8')) as WorkspaceIndex;
    const wsId = index.byPath[canonA];
    const oldKey = `${index.workspaces[wsId].dev}:${index.workspaces[wsId].ino}`;
    delete index.byInode[oldKey];
    index.workspaces[wsId].dev = statB.dev.toString();
    index.workspaces[wsId].ino = statB.ino.toString();
    index.byInode[`${statB.dev}:${statB.ino}`] = wsId;
    fs.writeFileSync(indexPath, JSON.stringify(index, null, 2));
    clearWorkspaceIndexCache();

    expect(resolveWorkspace(dirB, { createIfMissing: false })).toBeNull();

    // Guard 2: old path gone, but birthtimeMs differs significantly -> refuse rebind
    fs.rmSync(dirA, { recursive: true, force: true });
    index = JSON.parse(fs.readFileSync(indexPath, 'utf-8')) as WorkspaceIndex;
    index.workspaces[wsId].birthtimeMs = 1000;
    fs.writeFileSync(indexPath, JSON.stringify(index, null, 2));
    clearWorkspaceIndexCache();

    expect(resolveWorkspace(dirB, { createIfMissing: false })).toBeNull();

    // Guard 3: gitFingerprint mismatch -> refuse rebind
    createFakeGitRepo(dirB, 'https://github.com/org/other-repo.git');
    index = JSON.parse(fs.readFileSync(indexPath, 'utf-8')) as WorkspaceIndex;
    delete index.workspaces[wsId].birthtimeMs;
    index.workspaces[wsId].gitFingerprint = 'github.com/org/original-repo';
    fs.writeFileSync(indexPath, JSON.stringify(index, null, 2));
    clearWorkspaceIndexCache();

    expect(resolveWorkspace(dirB, { createIfMissing: false })).toBeNull();

    // Zero inode entry should never match
    const dirC = path.join(tmpRoot, 'guard-zero');
    fs.mkdirSync(dirC, { recursive: true });
    index = JSON.parse(fs.readFileSync(indexPath, 'utf-8')) as WorkspaceIndex;
    index.byInode['0:0'] = wsId;
    fs.writeFileSync(indexPath, JSON.stringify(index, null, 2));
    clearWorkspaceIndexCache();
    expect(resolveWorkspace(dirC, { createIfMissing: false })).toBeNull();
  });

  it('losslessly adopts legacy 16-char hash directories in-place and enables rename tracking', () => {
    const legacyRepo = path.join(tmpRoot, 'legacy-repo');
    const legacySub = path.join(legacyRepo, 'packages', 'web');
    const renamedRepo = path.join(tmpRoot, 'legacy-repo-renamed');
    const orphanPath = path.join(tmpRoot, 'deleted-legacy-project');
    createFakeGitRepo(legacyRepo, 'https://github.com/org/legacy.git');
    fs.mkdirSync(legacySub, { recursive: true });

    const rootHash = computeLegacyWorkspaceHash(legacyRepo);
    const subHash = computeLegacyWorkspaceHash(legacySub);
    const orphanHash = computeLegacyWorkspaceHash(orphanPath);

    const sessionsDir = getSessionsDir();
    const rootLegacyDir = path.join(sessionsDir, rootHash);
    const subLegacyDir = path.join(sessionsDir, subHash);
    const orphanLegacyDir = path.join(sessionsDir, orphanHash);
    fs.mkdirSync(rootLegacyDir, { recursive: true });
    fs.mkdirSync(subLegacyDir, { recursive: true });
    fs.mkdirSync(orphanLegacyDir, { recursive: true });

    const rootSnapRaw = JSON.stringify(makeSnapshot('sess_legacy_root', legacyRepo, { updatedAt: 2000 }), null, 2);
    const subSnapRaw = JSON.stringify(makeSnapshot('sess_legacy_sub', legacySub, { updatedAt: 3000 }), null, 2);
    const orphanSnapRaw = JSON.stringify(makeSnapshot('sess_legacy_orphan', orphanPath, { updatedAt: 1000 }), null, 2);

    fs.writeFileSync(path.join(rootLegacyDir, 'sess_legacy_root.json'), rootSnapRaw, 'utf-8');
    fs.writeFileSync(path.join(subLegacyDir, 'sess_legacy_sub.json'), subSnapRaw, 'utf-8');
    fs.writeFileSync(path.join(orphanLegacyDir, 'sess_legacy_orphan.json'), orphanSnapRaw, 'utf-8');

    // No workspaces.json yet -> first read triggers single read-only adoption
    expect(fs.existsSync(getWorkspaceIndexPath())).toBe(false);

    const snaps = listSessionSnapshots(legacyRepo);
    expect(snaps.map((s) => s.id)).toEqual(['sess_legacy_root']);

    // Original directories & snapshot contents remain untouched (100% lossless rollback)
    expect(fs.existsSync(rootLegacyDir)).toBe(true);
    expect(fs.existsSync(subLegacyDir)).toBe(true);
    expect(fs.readFileSync(path.join(rootLegacyDir, 'sess_legacy_root.json'), 'utf-8')).toBe(rootSnapRaw);
    expect(fs.readFileSync(path.join(subLegacyDir, 'sess_legacy_sub.json'), 'utf-8')).toBe(subSnapRaw);

    // Collision record for subdir is preserved in workspaces.json (zero data loss)
    const index = JSON.parse(fs.readFileSync(getWorkspaceIndexPath(), 'utf-8')) as WorkspaceIndex;
    expect(index.workspaces[rootHash]?.legacy).toBe(true);
    expect(index.workspaces[subHash]?.legacy).toBe(true);
    expect(index.workspaces[orphanHash]?.legacy).toBe(true);

    // Orphan legacy workspace is visible in orphan list
    const orphans = listOrphanWorkspaces(legacyRepo);
    expect(orphans.map((o) => o.id)).toContain(orphanHash);

    // Adopted legacy workspace now supports same-filesystem rename auto-rebind
    fs.renameSync(legacyRepo, renamedRepo);
    clearWorkspaceIndexCache();
    const renamedSnaps = listSessionSnapshots(renamedRepo);
    expect(renamedSnaps.map((s) => s.id)).toEqual(['sess_legacy_root']);
  });

  it('uses lazy registration and respects QINGMEI_HOME for sessions and exports', () => {
    const emptyDir = path.join(tmpRoot, 'just-passing-through');
    fs.mkdirSync(emptyDir, { recursive: true });

    // Read-only listing creates nothing
    expect(listSessionSnapshots(emptyDir)).toEqual([]);
    expect(fs.existsSync(getWorkspaceIndexPath())).toBe(false);
    expect(getWorkspaceSessionDir(emptyDir).startsWith(getSessionsDir())).toBe(true);

    // Export writes under QINGMEI_HOME/export
    const snap = makeSnapshot('sess_exp_home', emptyDir);
    const outPath = exportSessionToMarkdown(snap);
    expect(path.dirname(outPath)).toBe(getExportDir());
    expect(outPath.startsWith(tmpHome)).toBe(true);
    expect(fs.existsSync(outPath)).toBe(true);
  });

  it('relinks snapshots (keeping newer duplicates) and prunes only selected orphans', () => {
    const oldDir = path.join(tmpRoot, 'old-moved-cross-disk');
    const newDir = path.join(tmpRoot, 'new-target');
    const liveOtherDir = path.join(tmpRoot, 'live-other');
    const orphan2Dir = path.join(tmpRoot, 'orphan-two');
    fs.mkdirSync(oldDir, { recursive: true });
    fs.mkdirSync(newDir, { recursive: true });
    fs.mkdirSync(liveOtherDir, { recursive: true });
    fs.mkdirSync(orphan2Dir, { recursive: true });

    saveSessionSnapshot(makeSnapshot('sess_only_old', oldDir, { updatedAt: 1000 }));
    saveSessionSnapshot(makeSnapshot('sess_dup_older', oldDir, { updatedAt: 1000, preview: 'old version' }));
    saveSessionSnapshot(makeSnapshot('sess_dup_newer', oldDir, { updatedAt: 5000, preview: 'newer from old' }));

    saveSessionSnapshot(makeSnapshot('sess_dup_older', newDir, { updatedAt: 4000, preview: 'newer in target' }));
    saveSessionSnapshot(makeSnapshot('sess_dup_newer', newDir, { updatedAt: 2000, preview: 'older in target' }));

    saveSessionSnapshot(makeSnapshot('sess_live', liveOtherDir));
    saveSessionSnapshot(makeSnapshot('sess_orphan2', orphan2Dir));

    // Delete oldDir and orphan2Dir to simulate moved/deleted projects
    fs.rmSync(oldDir, { recursive: true, force: true });
    fs.rmSync(orphan2Dir, { recursive: true, force: true });

    const orphansBefore = listOrphanWorkspaces(newDir);
    expect(orphansBefore).toHaveLength(2);

    const oldEntry = orphansBefore.find((o) => o.rootPath === resolveCanonicalPath(oldDir))!;
    const orphan2Entry = orphansBefore.find((o) => o.rootPath === resolveCanonicalPath(orphan2Dir))!;

    // Relink oldDir into newDir
    const relinkRes = relinkWorkspaceSessions(oldEntry.id, newDir);
    expect(relinkRes).not.toBeNull();
    expect(relinkRes!.movedCount).toBe(2); // sess_only_old + newer sess_dup_newer
    expect(relinkRes!.skippedCount).toBe(1); // target's newer sess_dup_older kept

    const merged = listSessionSnapshots(newDir);
    expect(merged.map((s) => s.id).sort()).toEqual(['sess_dup_newer', 'sess_dup_older', 'sess_only_old']);
    expect(merged.find((s) => s.id === 'sess_dup_older')?.preview).toBe('newer in target');
    expect(merged.find((s) => s.id === 'sess_dup_newer')?.preview).toBe('newer from old');

    // Prune orphan2Dir; refuse pruning active workspace even if passed
    const index = JSON.parse(fs.readFileSync(getWorkspaceIndexPath(), 'utf-8')) as WorkspaceIndex;
    const activeId = index.byPath[resolveCanonicalPath(newDir)];
    const liveOtherId = index.byPath[resolveCanonicalPath(liveOtherDir)];

    const pruneRes = pruneWorkspacesByIds([orphan2Entry.id, activeId], newDir);
    expect(pruneRes.prunedCount).toBe(1);
    expect(pruneRes.deletedSnapshotCount).toBe(1);
    expect(pruneRes.prunedIds).toEqual([orphan2Entry.id]);

    const remainingAll = listAllSessionSnapshots();
    expect(remainingAll.some((s) => s.workspaceId === liveOtherId)).toBe(true);
    expect(remainingAll.some((s) => s.workspaceId === activeId)).toBe(true);
    expect(remainingAll.some((s) => s.workspaceId === orphan2Entry.id)).toBe(false);
  });

  it('caches resolved workspaces before realpathSync and negatively caches unregistered reads', () => {
    const dirA = path.join(tmpRoot, 'cached-project');
    const emptyDir = path.join(tmpRoot, 'unregistered-empty');
    fs.mkdirSync(dirA, { recursive: true });
    fs.mkdirSync(emptyDir, { recursive: true });

    saveSessionSnapshot(makeSnapshot('sess_cache_1', dirA));

    const readFileSpy = vi.spyOn(fs, 'readFileSync');
    const realpathSpy = vi.spyOn(fs, 'realpathSync');
    const readdirSpy = vi.spyOn(fs, 'readdirSync');

    // Positive cache hit skips realpathSync and workspaces.json reads
    expect(resolveWorkspace(dirA, { createIfMissing: false })).not.toBeNull();
    readFileSpy.mockClear();
    realpathSpy.mockClear();
    readdirSpy.mockClear();

    for (let i = 0; i < 3; i++) {
      expect(resolveWorkspace(dirA, { createIfMissing: false })).not.toBeNull();
    }
    const indexReadsPos = readFileSpy.mock.calls.filter((c) =>
      String(c[0]).endsWith('workspaces.json')
    ).length;
    expect(indexReadsPos).toBe(0);
    expect(realpathSpy).not.toHaveBeenCalled();

    // Negative cache hit skips realpathSync, readdirSync, and workspaces.json reads
    expect(resolveWorkspace(emptyDir, { createIfMissing: false })).toBeNull();
    readFileSpy.mockClear();
    realpathSpy.mockClear();
    readdirSpy.mockClear();

    expect(resolveWorkspace(emptyDir, { createIfMissing: false })).toBeNull();
    const indexReadsNeg = readFileSpy.mock.calls.filter((c) =>
      String(c[0]).endsWith('workspaces.json')
    ).length;
    expect(indexReadsNeg).toBe(0);
    expect(realpathSpy).not.toHaveBeenCalled();
    expect(readdirSpy).not.toHaveBeenCalled();
  });

  it('reads matched snapshot file only once in loadSessionSnapshot by name', () => {
    const dir = path.join(tmpRoot, 'single-read-project');
    fs.mkdirSync(dir, { recursive: true });
    saveSessionSnapshot(makeSnapshot('sess_single_read', dir, { name: 'alias-read' }));

    const readFileSpy = vi.spyOn(fs, 'readFileSync');
    const loaded = loadSessionSnapshot(dir, 'alias-read');
    expect(loaded?.id).toBe('sess_single_read');

    const snapshotReads = readFileSpy.mock.calls.filter((c) =>
      String(c[0]).endsWith('sess_single_read.json')
    ).length;
    expect(snapshotReads).toBe(1);
  });

  it('avoids N+1 workspaces.json reads in pruneWorkspacesByIds', () => {
    const orphanIds: string[] = [];
    for (let i = 0; i < 5; i++) {
      const d = path.join(tmpRoot, `bulk-orphan-${i}`);
      fs.mkdirSync(d, { recursive: true });
      saveSessionSnapshot(makeSnapshot(`sess_bulk_${i}`, d));
      const resolved = resolveWorkspace(d, { createIfMissing: false })!;
      orphanIds.push(resolved.record.id);
      fs.rmSync(d, { recursive: true, force: true });
    }

    clearWorkspaceIndexCache();
    const readFileSpy = vi.spyOn(fs, 'readFileSync');
    const res = pruneWorkspacesByIds(orphanIds);
    expect(res.prunedCount).toBe(5);
    expect(res.deletedSnapshotCount).toBe(5);

    const indexReads = readFileSpy.mock.calls.filter((c) =>
      String(c[0]).endsWith('workspaces.json')
    ).length;
    // 1 cached read for listing + 1 bypassed read inside removeWorkspacesFromIndex
    expect(indexReads).toBeLessThanOrEqual(2);
  });

  it('stops upward .git lookup at GIT_CEILING_DIRECTORIES', () => {
    const outerRepo = path.join(tmpRoot, 'ceiling-outer');
    const nestedDir = path.join(outerRepo, 'sandbox', 'project');
    fs.mkdirSync(path.join(outerRepo, '.git'), { recursive: true });
    fs.mkdirSync(nestedDir, { recursive: true });

    const prevCeiling = process.env.GIT_CEILING_DIRECTORIES;
    try {
      delete process.env.GIT_CEILING_DIRECTORIES;
      expect(resolveWorkspaceRoot(nestedDir)).toBe(resolveCanonicalPath(outerRepo));

      process.env.GIT_CEILING_DIRECTORIES = outerRepo;
      expect(resolveWorkspaceRoot(nestedDir)).toBe(resolveCanonicalPath(nestedDir));
    } finally {
      if (prevCeiling === undefined) delete process.env.GIT_CEILING_DIRECTORIES;
      else process.env.GIT_CEILING_DIRECTORIES = prevCeiling;
    }
  });
});
