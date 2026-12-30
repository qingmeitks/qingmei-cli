import fs from 'fs';
import path from 'path';
import crypto from 'crypto';
import { getSessionsDir } from '../../config/defaults.js';
import { resolveCanonicalPath } from '../security/trust.js';
import { atomicWriteFileSync } from '../utils/atomic_write.js';

export interface WorkspaceDirIdentity {
  dev: string;
  ino: string;
  birthtimeMs?: number;
}

export interface WorkspaceRecord {
  id: string;
  rootPath: string;
  dev?: string;
  ino?: string;
  birthtimeMs?: number;
  gitFingerprint?: string;
  legacy?: boolean;
  createdAt: number;
  updatedAt: number;
}

export interface WorkspaceIndex {
  version: 1;
  byPath: Record<string, string>;
  byInode: Record<string, string>;
  workspaces: Record<string, WorkspaceRecord>;
}

export interface WorkspaceResolutionResult {
  record: WorkspaceRecord;
  reboundFrom?: string;
  adoptedLegacy?: boolean;
}

export interface WorkspaceSummaryEntry {
  id: string;
  rootPath: string;
  missing: boolean;
  snapshotCount: number;
  updatedAt: number;
  legacy?: boolean;
}

interface CacheEntry {
  record: WorkspaceRecord | null;
  rootPath: string;
  indexMtimeMs: number;
  sessionsDirMtimeMs?: number;
}

const INDEX_FILE_NAME = 'workspaces.json';
const BIRTHTIME_TOLERANCE_MS = 1000;

const resolutionCache = new Map<string, CacheEntry>();
let parsedIndexCache: { sessionsDir: string; mtimeMs: number; index: WorkspaceIndex } | null = null;

export function clearWorkspaceIndexCache(): void {
  resolutionCache.clear();
  parsedIndexCache = null;
}

export function computeLegacyWorkspaceHash(cwd: string): string {
  const normalized = path.resolve(cwd);
  return crypto.createHash('sha256').update(normalized).digest('hex').slice(0, 16);
}

export function getWorkspaceIndexPath(sessionsDir?: string): string {
  return path.join(sessionsDir || getSessionsDir(), INDEX_FILE_NAME);
}

export function makeInodeKey(dev: string, ino: string): string {
  return `${dev}:${ino}`;
}

export function isValidInode(identity?: Partial<Pick<WorkspaceDirIdentity, 'dev' | 'ino'>> | null): boolean {
  return Boolean(
    identity &&
      identity.dev &&
      identity.ino &&
      identity.dev !== '0' &&
      identity.ino !== '0'
  );
}

/**
 * Resolve a working directory to its workspace copy root.
 * Uses the nearest ancestor containing `.git` (directory for normal clones,
 * file for git worktrees) so clones and worktrees remain strictly isolated
 * while subdirectories within the same copy share sessions.
 */
export function resolveWorkspaceRoot(cwd: string): string {
  const canonicalCwd = resolveCanonicalPath(cwd);
  const rawCeiling = process.env.GIT_CEILING_DIRECTORIES || '';
  const ceilingDirs = new Set<string>();
  if (rawCeiling) {
    for (const entry of rawCeiling.split(path.delimiter)) {
      const trimmed = entry.trim();
      if (trimmed) {
        ceilingDirs.add(resolveCanonicalPath(trimmed));
      }
    }
  }
  let current = canonicalCwd;

  while (true) {
    try {
      if (fs.existsSync(path.join(current, '.git'))) {
        return current;
      }
    } catch {
      // Ignore permission errors while walking upward
    }
    const parent = path.dirname(current);
    if (parent === current || ceilingDirs.has(parent)) {
      return canonicalCwd;
    }
    current = parent;
  }
}

export function getDirIdentity(dirPath: string): WorkspaceDirIdentity | null {
  try {
    const stat = fs.statSync(dirPath, { bigint: true });
    const dev = stat.dev.toString();
    const ino = stat.ino.toString();
    let birthtimeMs: number | undefined;
    if (typeof stat.birthtimeNs === 'bigint' && stat.birthtimeNs > 0n) {
      birthtimeMs = Number(stat.birthtimeNs / 1_000_000n);
    } else if (Number(stat.birthtimeMs) > 0) {
      birthtimeMs = Math.floor(Number(stat.birthtimeMs));
    }
    return {
      dev,
      ino,
      ...(birthtimeMs !== undefined ? { birthtimeMs } : {}),
    };
  } catch {
    return null;
  }
}

function normalizeGitRemoteUrl(rawUrl: string): string | undefined {
  let url = rawUrl.trim();
  if (!url) return undefined;

  url = url.replace(/\.git$/i, '');

  // Handle SCP-like syntax: git@host:org/repo
  if (!url.includes('://')) {
    const scpMatch = url.match(/^(?:[^@/\s]+@)?([^:/\s]+):(.+)$/);
    if (scpMatch) {
      return `${scpMatch[1]}/${scpMatch[2]}`.replace(/\/+$/, '').toLowerCase();
    }
  }

  // Strip scheme (https://, ssh://, git://, etc.) and optional userinfo
  url = url.replace(/^[a-zA-Z][a-zA-Z0-9+.-]*:\/\//, '');
  url = url.replace(/^[^@/]+@/, '');
  url = url.replace(/\/+$/, '');

  return url ? url.toLowerCase() : undefined;
}

/**
 * Lightweight zero-subprocess extraction of the normalized `origin` remote URL
 * from `.git/config` (supporting git worktree `.git` pointer files and `commondir`).
 * Used solely for anti-false-positive verification and orphan hints, never as primary key.
 */
export function getGitFingerprint(rootPath: string): string | undefined {
  const dotGitPath = path.join(rootPath, '.git');
  let configPath: string;

  try {
    const stat = fs.statSync(dotGitPath);
    if (stat.isDirectory()) {
      configPath = path.join(dotGitPath, 'config');
    } else if (stat.isFile()) {
      const content = fs.readFileSync(dotGitPath, 'utf-8');
      const gitDirMatch = content.match(/^gitdir:\s*(.+)$/m);
      if (!gitDirMatch) return undefined;
      const gitDir = path.resolve(rootPath, gitDirMatch[1].trim());
      const commonDirFile = path.join(gitDir, 'commondir');
      if (fs.existsSync(commonDirFile)) {
        const commonRel = fs.readFileSync(commonDirFile, 'utf-8').trim();
        const commonDir = path.resolve(gitDir, commonRel);
        configPath = path.join(commonDir, 'config');
      } else {
        configPath = path.join(gitDir, 'config');
      }
    } else {
      return undefined;
    }

    if (!fs.existsSync(configPath)) return undefined;
    const configContent = fs.readFileSync(configPath, 'utf-8');
    const lines = configContent.split(/\r?\n/);
    let inOriginRemote = false;

    for (const line of lines) {
      const trimmed = line.trim();
      if (!trimmed || trimmed.startsWith('#') || trimmed.startsWith(';')) continue;
      if (trimmed.startsWith('[')) {
        inOriginRemote = /^\[remote\s+"origin"\]$/i.test(trimmed);
        continue;
      }
      if (inOriginRemote) {
        const urlMatch = trimmed.match(/^url\s*=\s*(.+)$/i);
        if (urlMatch) {
          return normalizeGitRemoteUrl(urlMatch[1]);
        }
      }
    }
  } catch {
    return undefined;
  }

  return undefined;
}

export function generateWorkspaceId(rootPath: string, existingIds: Set<string>): string {
  const rawBase = path.basename(rootPath) || 'workspace';
  const sanitized = rawBase
    .toLowerCase()
    .replace(/[^a-z0-9._-]+/g, '-')
    .replace(/-+/g, '-')
    .replace(/^-+|-+$/g, '')
    .slice(0, 24);
  const prefix = sanitized || 'ws';

  while (true) {
    const suffix = crypto.randomBytes(4).toString('hex');
    const candidate = `${prefix}_${suffix}`;
    if (!existingIds.has(candidate)) {
      return candidate;
    }
  }
}

function createEmptyIndex(): WorkspaceIndex {
  return {
    version: 1,
    byPath: {},
    byInode: {},
    workspaces: {},
  };
}

function getDirMtimeMs(dirPath: string): number {
  try {
    return fs.statSync(dirPath).mtimeMs;
  } catch {
    return -1;
  }
}

function getIndexMtimeMs(sessionsDir: string): number {
  return getDirMtimeMs(getWorkspaceIndexPath(sessionsDir));
}

function isPlainObject(value: unknown): value is Record<string, any> {
  return typeof value === 'object' && value !== null && !Array.isArray(value);
}

function readRawIndex(sessionsDir: string, options: { bypassCache?: boolean } = {}): WorkspaceIndex | null {
  const indexPath = getWorkspaceIndexPath(sessionsDir);
  const currentMtime = getDirMtimeMs(indexPath);
  if (currentMtime === -1) {
    if (parsedIndexCache && parsedIndexCache.sessionsDir === sessionsDir) {
      parsedIndexCache = null;
    }
    return null;
  }

  if (
    !options.bypassCache &&
    parsedIndexCache &&
    parsedIndexCache.sessionsDir === sessionsDir &&
    parsedIndexCache.mtimeMs === currentMtime
  ) {
    return parsedIndexCache.index;
  }

  try {
    const parsed = JSON.parse(fs.readFileSync(indexPath, 'utf-8'));
    if (
      !isPlainObject(parsed) ||
      parsed.version !== 1 ||
      !isPlainObject(parsed.byPath) ||
      !isPlainObject(parsed.byInode) ||
      !isPlainObject(parsed.workspaces)
    ) {
      return null;
    }
    const index = parsed as WorkspaceIndex;
    if (!options.bypassCache) {
      parsedIndexCache = {
        sessionsDir,
        mtimeMs: currentMtime,
        index,
      };
    }
    return index;
  } catch {
    return null;
  }
}

function writeRawIndex(sessionsDir: string, index: WorkspaceIndex): void {
  const indexPath = getWorkspaceIndexPath(sessionsDir);
  atomicWriteFileSync(indexPath, JSON.stringify(index, null, 2));
  clearWorkspaceIndexCache();
}

function dirHasJsonFiles(dirPath: string): boolean {
  try {
    const entries = fs.readdirSync(dirPath);
    return entries.some((name) => name.endsWith('.json'));
  } catch {
    return false;
  }
}

interface LegacyScanResult {
  cwd: string;
  createdAt: number;
  updatedAt: number;
}

function readNewestLegacySnapshotMeta(dirPath: string): LegacyScanResult | null {
  let jsonFiles: { fullPath: string; mtimeMs: number }[] = [];
  try {
    const files = fs.readdirSync(dirPath);
    for (const file of files) {
      if (!file.endsWith('.json')) continue;
      const fullPath = path.join(dirPath, file);
      try {
        const stat = fs.statSync(fullPath);
        if (stat.isFile()) {
          jsonFiles.push({ fullPath, mtimeMs: stat.mtimeMs });
        }
      } catch {
        // Ignore unreadable file
      }
    }
  } catch {
    return null;
  }

  if (jsonFiles.length === 0) return null;
  jsonFiles.sort((a, b) => b.mtimeMs - a.mtimeMs);

  for (const item of jsonFiles) {
    try {
      const parsed = JSON.parse(fs.readFileSync(item.fullPath, 'utf-8'));
      if (isPlainObject(parsed) && typeof parsed.cwd === 'string' && parsed.cwd.trim().length > 0) {
        const now = Date.now();
        const updatedAt = typeof parsed.updatedAt === 'number' ? parsed.updatedAt : item.mtimeMs || now;
        const createdAt = typeof parsed.createdAt === 'number' ? parsed.createdAt : updatedAt;
        return { cwd: parsed.cwd, createdAt, updatedAt };
      }
    } catch {
      // Skip corrupted snapshot and try next newest
    }
  }

  return null;
}

/**
 * On first run after upgrading (when `workspaces.json` does not exist yet),
 * perform a single read-only scan of existing session subdirectories and
 * adopt them in-place WITHOUT renaming directories or rewriting snapshots.
 */
function bootstrapLegacyWorkspacesIfNeeded(
  sessionsDir: string,
  options: { bypassCache?: boolean } = {}
): WorkspaceIndex {
  const existing = readRawIndex(sessionsDir, options);
  if (existing) return existing;

  const index = createEmptyIndex();
  if (!fs.existsSync(sessionsDir)) {
    return index;
  }

  let entries: fs.Dirent[] = [];
  try {
    entries = fs.readdirSync(sessionsDir, { withFileTypes: true });
  } catch {
    return index;
  }

  const winnerMeta = new Map<string, { isExactRoot: boolean; updatedAt: number; id: string }>();

  for (const entry of entries) {
    if (!entry.isDirectory() || entry.name.startsWith('.')) continue;
    const dirName = entry.name;
    const dirPath = path.join(sessionsDir, dirName);
    const meta = readNewestLegacySnapshotMeta(dirPath);
    if (!meta) continue;

    let pathExists = false;
    try {
      pathExists = fs.existsSync(meta.cwd);
    } catch {
      pathExists = false;
    }

    const rootPath = pathExists ? resolveWorkspaceRoot(meta.cwd) : path.resolve(meta.cwd);
    const identity = pathExists ? getDirIdentity(rootPath) : null;
    const gitFingerprint = pathExists ? getGitFingerprint(rootPath) : undefined;

    const record: WorkspaceRecord = {
      id: dirName,
      rootPath,
      ...(isValidInode(identity)
        ? {
            dev: identity!.dev,
            ino: identity!.ino,
            ...(identity!.birthtimeMs !== undefined ? { birthtimeMs: identity!.birthtimeMs } : {}),
          }
        : {}),
      ...(gitFingerprint ? { gitFingerprint } : {}),
      legacy: true,
      createdAt: meta.createdAt,
      updatedAt: meta.updatedAt,
    };

    // Always preserve every legacy workspace entry in `workspaces` (zero data loss)
    index.workspaces[dirName] = record;

    if (pathExists) {
      const isExactRoot = resolveCanonicalPath(meta.cwd) === rootPath;
      const prevWinner = winnerMeta.get(rootPath);
      const shouldBind =
        !prevWinner ||
        (isExactRoot && !prevWinner.isExactRoot) ||
        (isExactRoot === prevWinner.isExactRoot && meta.updatedAt > prevWinner.updatedAt);

      if (shouldBind) {
        if (prevWinner) {
          const prevRec = index.workspaces[prevWinner.id];
          if (prevRec && isValidInode(prevRec)) {
            const prevKey = makeInodeKey(prevRec.dev!, prevRec.ino!);
            if (index.byInode[prevKey] === prevWinner.id) {
              delete index.byInode[prevKey];
            }
          }
        }
        index.byPath[rootPath] = dirName;
        if (isValidInode(identity)) {
          index.byInode[makeInodeKey(identity!.dev, identity!.ino)] = dirName;
        }
        winnerMeta.set(rootPath, { isExactRoot, updatedAt: meta.updatedAt, id: dirName });
      }
    }
  }

  if (Object.keys(index.workspaces).length > 0) {
    writeRawIndex(sessionsDir, index);
  }

  return index;
}

function mutateWorkspaceIndex<T>(
  sessionsDir: string,
  mutator: (index: WorkspaceIndex) => { changed: boolean; result: T }
): T {
  const latest = bootstrapLegacyWorkspacesIfNeeded(sessionsDir, { bypassCache: true });
  const { changed, result } = mutator(latest);
  if (changed) {
    writeRawIndex(sessionsDir, latest);
  }
  return result;
}

function setPositiveCache(
  cacheKey: string,
  sessionsDir: string,
  rootPath: string,
  record: WorkspaceRecord
): void {
  resolutionCache.set(cacheKey, {
    record: { ...record },
    rootPath,
    indexMtimeMs: getIndexMtimeMs(sessionsDir),
  });
}

function setNegativeCache(cacheKey: string, sessionsDir: string, rootPath: string): void {
  const indexMtimeMs = getIndexMtimeMs(sessionsDir);
  resolutionCache.set(cacheKey, {
    record: null,
    rootPath,
    indexMtimeMs,
    sessionsDirMtimeMs: indexMtimeMs === -1 ? getDirMtimeMs(sessionsDir) : undefined,
  });
}

function canAutoRebind(
  candidate: WorkspaceRecord,
  newIdentity: WorkspaceDirIdentity,
  newGitFingerprint: string | undefined
): boolean {
  // Guard 1: old path must no longer exist on disk
  try {
    if (fs.existsSync(candidate.rootPath)) {
      return false;
    }
  } catch {
    return false;
  }

  // Guard 2: birthtime consistency when both sides report a valid creation timestamp
  if (
    candidate.birthtimeMs !== undefined &&
    candidate.birthtimeMs > 0 &&
    newIdentity.birthtimeMs !== undefined &&
    newIdentity.birthtimeMs > 0
  ) {
    if (Math.abs(candidate.birthtimeMs - newIdentity.birthtimeMs) > BIRTHTIME_TOLERANCE_MS) {
      return false;
    }
  }

  // Guard 3: git fingerprint must not conflict when both sides have one
  if (candidate.gitFingerprint && newGitFingerprint && candidate.gitFingerprint !== newGitFingerprint) {
    return false;
  }

  return true;
}

/**
 * Resolve a working directory to its indexed WorkspaceRecord using:
 *   1. O(1) canonical root path lookup (`byPath`)
 *   2. O(1) on-demand legacy 16-char hash adoption (in-place, lossless)
 *   3. O(1) inode auto-rebind (`byInode`) with triple anti-false-positive guard
 *   4. Lazy registration on writes only (`createIfMissing: true`)
 */
export function resolveWorkspace(
  cwd: string,
  options: { createIfMissing?: boolean } = {}
): WorkspaceResolutionResult | null {
  const createIfMissing = Boolean(options.createIfMissing);
  const sessionsDir = getSessionsDir();
  const rawCwdKey = `${sessionsDir}\0${path.resolve(cwd)}`;

  // Fast process-local cache hit BEFORE running realpathSync / upward `.git` walks
  const cached = resolutionCache.get(rawCwdKey);
  if (cached) {
    const currentIndexMtime = getIndexMtimeMs(sessionsDir);
    if (cached.indexMtimeMs === currentIndexMtime) {
      if (cached.record !== null) {
        const needsInodeRefresh =
          createIfMissing && !isValidInode(cached.record) && fs.existsSync(cached.rootPath);
        if (!needsInodeRefresh) {
          return { record: cached.record };
        }
      } else if (!createIfMissing) {
        if (currentIndexMtime !== -1 || getDirMtimeMs(sessionsDir) === cached.sessionsDirMtimeMs) {
          return null;
        }
      }
    }
  }

  const rootPath = resolveWorkspaceRoot(cwd);
  const index = bootstrapLegacyWorkspacesIfNeeded(sessionsDir);

  // Step 1: O(1) exact rootPath lookup
  const pathHitId = index.byPath[rootPath];
  if (pathHitId && index.workspaces[pathHitId]) {
    let rec = index.workspaces[pathHitId];
    if (createIfMissing && !isValidInode(rec) && fs.existsSync(rootPath)) {
      const identity = getDirIdentity(rootPath);
      const gitFingerprint = rec.gitFingerprint || getGitFingerprint(rootPath);
      if (isValidInode(identity) || (gitFingerprint && !rec.gitFingerprint)) {
        rec = mutateWorkspaceIndex(sessionsDir, (latest) => {
          const target = latest.workspaces[pathHitId];
          if (!target) {
            return { changed: false, result: rec };
          }
          if (isValidInode(identity)) {
            target.dev = identity!.dev;
            target.ino = identity!.ino;
            if (identity!.birthtimeMs !== undefined) {
              target.birthtimeMs = identity!.birthtimeMs;
            }
            const inodeKey = makeInodeKey(identity!.dev, identity!.ino);
            if (!latest.byInode[inodeKey]) {
              latest.byInode[inodeKey] = target.id;
            }
          }
          if (gitFingerprint && !target.gitFingerprint) {
            target.gitFingerprint = gitFingerprint;
          }
          target.updatedAt = Date.now();
          return { changed: true, result: target };
        });
      }
    }
    setPositiveCache(rawCwdKey, sessionsDir, rootPath, rec);
    return { record: rec };
  }

  // Step 2: O(1) on-demand legacy 16-char hash adoption (in-place, lossless)
  const candidateLegacyHashes = Array.from(
    new Set([computeLegacyWorkspaceHash(cwd), computeLegacyWorkspaceHash(rootPath)])
  );
  for (const legacyHash of candidateLegacyHashes) {
    if (index.workspaces[legacyHash]) continue;
    const legacyDir = path.join(sessionsDir, legacyHash);
    if (!fs.existsSync(legacyDir) || !dirHasJsonFiles(legacyDir)) continue;

    const pathExists = fs.existsSync(rootPath);
    const identity = pathExists ? getDirIdentity(rootPath) : null;
    const gitFingerprint = pathExists ? getGitFingerprint(rootPath) : undefined;
    const adopted = mutateWorkspaceIndex(sessionsDir, (latest) => {
      if (latest.workspaces[legacyHash]) {
        return { changed: false, result: latest.workspaces[legacyHash] };
      }
      const now = Date.now();
      const meta = readNewestLegacySnapshotMeta(legacyDir);
      const record: WorkspaceRecord = {
        id: legacyHash,
        rootPath,
        ...(isValidInode(identity)
          ? {
              dev: identity!.dev,
              ino: identity!.ino,
              ...(identity!.birthtimeMs !== undefined ? { birthtimeMs: identity!.birthtimeMs } : {}),
            }
          : {}),
        ...(gitFingerprint ? { gitFingerprint } : {}),
        legacy: true,
        createdAt: meta?.createdAt ?? now,
        updatedAt: meta?.updatedAt ?? now,
      };
      latest.workspaces[legacyHash] = record;
      if (!latest.byPath[rootPath]) {
        latest.byPath[rootPath] = legacyHash;
      }
      if (isValidInode(identity)) {
        const inodeKey = makeInodeKey(identity!.dev, identity!.ino);
        if (!latest.byInode[inodeKey]) {
          latest.byInode[inodeKey] = legacyHash;
        }
      }
      return { changed: true, result: record };
    });

    setPositiveCache(rawCwdKey, sessionsDir, rootPath, adopted);
    return { record: adopted, adoptedLegacy: true };
  }

  // Step 3: O(1) inode auto-rebind with triple anti-false-positive guard
  const rootPathExists = fs.existsSync(rootPath);
  if (rootPathExists) {
    const identity = getDirIdentity(rootPath);
    if (isValidInode(identity)) {
      const inodeKey = makeInodeKey(identity!.dev, identity!.ino);
      const candidateId = index.byInode[inodeKey];
      const candidate = candidateId ? index.workspaces[candidateId] : undefined;

      if (candidate) {
        const currentGitFp = getGitFingerprint(rootPath);
        if (canAutoRebind(candidate, identity!, currentGitFp)) {
          const rebound = mutateWorkspaceIndex(sessionsDir, (latest) => {
            const target = latest.workspaces[candidate.id];
            if (!target) {
              return { changed: false, result: null };
            }
            if (!canAutoRebind(target, identity!, currentGitFp)) {
              return { changed: false, result: null };
            }
            const oldRootPath = target.rootPath;
            if (latest.byPath[oldRootPath] === target.id) {
              delete latest.byPath[oldRootPath];
            }
            target.rootPath = rootPath;
            target.dev = identity!.dev;
            target.ino = identity!.ino;
            if (identity!.birthtimeMs !== undefined) {
              target.birthtimeMs = identity!.birthtimeMs;
            }
            if (!target.gitFingerprint && currentGitFp) {
              target.gitFingerprint = currentGitFp;
            }
            target.updatedAt = Date.now();
            latest.byPath[rootPath] = target.id;
            latest.byInode[inodeKey] = target.id;
            return { changed: true, result: { record: target, reboundFrom: oldRootPath } };
          });

          if (rebound) {
            setPositiveCache(rawCwdKey, sessionsDir, rootPath, rebound.record);
            return rebound;
          }
        }
      }
    }
  }

  // Step 4: Lazy registration — do NOT write anything for read-only lookups
  if (!createIfMissing) {
    if (rootPathExists) {
      setNegativeCache(rawCwdKey, sessionsDir, rootPath);
    }
    return null;
  }

  const identity = rootPathExists ? getDirIdentity(rootPath) : null;
  const gitFingerprint = rootPathExists ? getGitFingerprint(rootPath) : undefined;

  const created = mutateWorkspaceIndex(sessionsDir, (latest) => {
    const existingId = latest.byPath[rootPath];
    if (existingId && latest.workspaces[existingId]) {
      return { changed: false, result: latest.workspaces[existingId] };
    }

    const id = generateWorkspaceId(rootPath, new Set(Object.keys(latest.workspaces)));
    const now = Date.now();
    const record: WorkspaceRecord = {
      id,
      rootPath,
      ...(isValidInode(identity)
        ? {
            dev: identity!.dev,
            ino: identity!.ino,
            ...(identity!.birthtimeMs !== undefined ? { birthtimeMs: identity!.birthtimeMs } : {}),
          }
        : {}),
      ...(gitFingerprint ? { gitFingerprint } : {}),
      createdAt: now,
      updatedAt: now,
    };

    latest.workspaces[id] = record;
    latest.byPath[rootPath] = id;
    if (isValidInode(identity)) {
      latest.byInode[makeInodeKey(identity!.dev, identity!.ino)] = id;
    }

    return { changed: true, result: record };
  });

  setPositiveCache(rawCwdKey, sessionsDir, rootPath, created);
  return { record: created };
}

export function listIndexedWorkspaces(): WorkspaceRecord[] {
  const sessionsDir = getSessionsDir();
  const index = bootstrapLegacyWorkspacesIfNeeded(sessionsDir);
  return Object.values(index.workspaces).sort((a, b) => (b.updatedAt || 0) - (a.updatedAt || 0));
}

export function getIndexedWorkspaceById(workspaceId: string): WorkspaceRecord | null {
  const sessionsDir = getSessionsDir();
  const index = bootstrapLegacyWorkspacesIfNeeded(sessionsDir);
  return index.workspaces[workspaceId] || null;
}

export function isWorkspacePathMissing(record: WorkspaceRecord): boolean {
  try {
    return !fs.existsSync(record.rootPath);
  } catch {
    return true;
  }
}

export function removeWorkspacesFromIndex(workspaceIds: string[]): string[] {
  if (workspaceIds.length === 0) return [];
  const sessionsDir = getSessionsDir();
  const idSet = new Set(workspaceIds);

  return mutateWorkspaceIndex(sessionsDir, (index) => {
    const removed: string[] = [];

    for (const id of idSet) {
      if (index.workspaces[id]) {
        const rec = index.workspaces[id];
        if (index.byPath[rec.rootPath] === id) {
          delete index.byPath[rec.rootPath];
        }
        if (isValidInode(rec)) {
          const inodeKey = makeInodeKey(rec.dev!, rec.ino!);
          if (index.byInode[inodeKey] === id) {
            delete index.byInode[inodeKey];
          }
        }
        delete index.workspaces[id];
        removed.push(id);
      }
    }

    // Defensive cleanup for any dangling pointer entries
    for (const [p, targetId] of Object.entries(index.byPath)) {
      if (idSet.has(targetId)) delete index.byPath[p];
    }
    for (const [k, targetId] of Object.entries(index.byInode)) {
      if (idSet.has(targetId)) delete index.byInode[k];
    }

    return { changed: removed.length > 0, result: removed };
  });
}
