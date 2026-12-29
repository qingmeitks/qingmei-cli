import fs from 'fs';
import path from 'path';
import { ChatMessage } from '../llm/types.js';
import { getSessionsDir, getExportDir } from '../../config/defaults.js';
import { atomicWriteFileSync } from '../utils/atomic_write.js';
import {
  computeLegacyWorkspaceHash,
  resolveWorkspace,
  listIndexedWorkspaces,
  getIndexedWorkspaceById,
  isWorkspacePathMissing,
  removeWorkspacesFromIndex,
  WorkspaceSummaryEntry,
} from './workspace_index.js';

export type SessionSnapshotState = 'idle' | 'running' | 'interrupted' | 'error';

export interface SessionSnapshot {
  id: string;
  name?: string;
  cwd: string;
  createdAt: number;
  updatedAt: number;
  messageCount: number;
  usedTokens: number;
  preview: string;
  lastState?: SessionSnapshotState;
  messages: ChatMessage[];
}

export interface CrossWorkspaceSessionSnapshot extends SessionSnapshot {
  workspaceId: string;
  workspaceRootPath: string;
  workspaceMissing: boolean;
}

export interface RelinkWorkspaceResult {
  movedCount: number;
  skippedCount: number;
  sourceRootPath: string;
  targetWorkspaceId: string;
}

export interface PruneWorkspacesResult {
  prunedCount: number;
  deletedSnapshotCount: number;
  prunedIds: string[];
}

export function getWorkspaceHash(cwd: string): string {
  return computeLegacyWorkspaceHash(cwd);
}

export function getWorkspaceSessionDir(cwd: string): string {
  const resolved = resolveWorkspace(cwd, { createIfMissing: false });
  if (resolved) {
    return path.join(getSessionsDir(), resolved.record.id);
  }
  return path.join(getSessionsDir(), getWorkspaceHash(cwd));
}

export function ensureWorkspaceSessionDir(cwd: string): string {
  const resolved = resolveWorkspace(cwd, { createIfMissing: true })!;
  const dir = path.join(getSessionsDir(), resolved.record.id);
  if (!fs.existsSync(dir)) {
    fs.mkdirSync(dir, { recursive: true });
  }
  return dir;
}

/**
 * Format timestamp / Date to 24-hour time string: HH:mm:ss (e.g. 09:50:40 or 14:30:15)
 */
export function formatTime24(dateInput?: number | Date | string | null): string {
  if (!dateInput) return '';
  const d = typeof dateInput === 'object' ? dateInput : new Date(dateInput);
  if (isNaN(d.getTime())) return '';
  const hours = String(d.getHours()).padStart(2, '0');
  const minutes = String(d.getMinutes()).padStart(2, '0');
  const seconds = String(d.getSeconds()).padStart(2, '0');
  return `${hours}:${minutes}:${seconds}`;
}

/**
 * Format timestamp / Date to 24-hour date-time string: YYYY-MM-DD HH:mm:ss (e.g. 2026-08-28 09:47:59)
 */
export function formatDateTime24(dateInput?: number | Date | string | null): string {
  if (!dateInput) return '';
  const d = typeof dateInput === 'object' ? dateInput : new Date(dateInput);
  if (isNaN(d.getTime())) return '';
  const year = d.getFullYear();
  const month = String(d.getMonth() + 1).padStart(2, '0');
  const day = String(d.getDate()).padStart(2, '0');
  const hours = String(d.getHours()).padStart(2, '0');
  const minutes = String(d.getMinutes()).padStart(2, '0');
  const seconds = String(d.getSeconds()).padStart(2, '0');
  return `${year}-${month}-${day} ${hours}:${minutes}:${seconds}`;
}

export function generateSessionId(): string {
  const now = new Date();
  const dateStr = now.toISOString().replace(/[-:T]/g, '').slice(0, 14);
  const rand = Math.random().toString(36).slice(2, 6);
  return `sess_${dateStr}_${rand}`;
}

export function extractPreview(messages: ChatMessage[]): string {
  for (const m of messages) {
    if (m.role === 'user' && m.content) {
      const firstLine = m.content.trim().split('\n')[0];
      if (firstLine) {
        return firstLine.slice(0, 80);
      }
    }
  }
  return 'Empty session';
}

export function saveSessionSnapshot(snapshot: SessionSnapshot): void {
  const dir = ensureWorkspaceSessionDir(snapshot.cwd);
  const filePath = path.join(dir, `${snapshot.id}.json`);
  atomicWriteFileSync(filePath, JSON.stringify(snapshot, null, 2));
}

/**
 * Pure helper that returns a message list with synthetic `role: 'tool'` entries
 * appended for any dangling trailing assistant `tool_calls` lacking responses.
 * Returns the original array unchanged when no closure is needed.
 */
export function appendMissingToolCallResults(
  messages: ChatMessage[],
  reason: string
): ChatMessage[] {
  if (messages.length === 0) return messages;

  const answeredIds = new Set<string>();
  let idx = messages.length - 1;
  while (idx >= 0 && messages[idx].role === 'tool') {
    const tcId = messages[idx].tool_call_id;
    if (tcId) answeredIds.add(tcId);
    idx--;
  }

  if (idx < 0) return messages;
  const candidate = messages[idx];
  if (candidate.role !== 'assistant' || !candidate.tool_calls || candidate.tool_calls.length === 0) {
    return messages;
  }

  const missing = candidate.tool_calls.filter((tc) => !answeredIds.has(tc.id));
  if (missing.length === 0) return messages;

  return [
    ...messages,
    ...missing.map((tc) => ({
      role: 'tool' as const,
      name: tc.function.name,
      tool_call_id: tc.id,
      content: `[${reason}]`,
    })),
  ];
}

export function findMatchingSnapshot(snapshots: SessionSnapshot[], query: string): SessionSnapshot | undefined {
  const q = query.trim().toLowerCase();
  if (!q) return undefined;

  // 1. Exact match on ID
  const exactId = snapshots.find((s) => s.id.toLowerCase() === q);
  if (exactId) return exactId;

  // 2. Exact match on Name
  const exactName = snapshots.find((s) => s.name && s.name.toLowerCase() === q);
  if (exactName) return exactName;

  // 3. StartsWith ID or Name
  const startsWith = snapshots.find(
    (s) => s.id.toLowerCase().startsWith(q) || (s.name && s.name.toLowerCase().startsWith(q))
  );
  if (startsWith) return startsWith;

  // 4. Substring / Suffix match on ID or Name
  const includes = snapshots.find(
    (s) => s.id.toLowerCase().includes(q) || (s.name && s.name.toLowerCase().includes(q))
  );
  if (includes) return includes;

  return undefined;
}

export function loadSessionSnapshot(cwd: string, sessionIdOrQuery: string): SessionSnapshot | null {
  const dir = getWorkspaceSessionDir(cwd);
  const directPath = path.join(dir, `${sessionIdOrQuery}.json`);

  if (fs.existsSync(directPath)) {
    try {
      const content = fs.readFileSync(directPath, 'utf-8');
      return JSON.parse(content) as SessionSnapshot;
    } catch {
      return null;
    }
  }

  // Fallback already reads and parses all snapshots in `dir`, so return directly
  const all = listSessionSnapshots(cwd);
  return findMatchingSnapshot(all, sessionIdOrQuery) || null;
}

function countJsonSnapshotsInDir(dirPath: string): number {
  if (!fs.existsSync(dirPath)) return 0;
  try {
    return fs.readdirSync(dirPath).filter((f) => f.endsWith('.json')).length;
  } catch {
    return 0;
  }
}

function readSnapshotsInDir(dirPath: string): SessionSnapshot[] {
  if (!fs.existsSync(dirPath)) {
    return [];
  }

  const results: SessionSnapshot[] = [];
  try {
    const files = fs.readdirSync(dirPath);
    for (const file of files) {
      if (file.endsWith('.json')) {
        try {
          const filePath = path.join(dirPath, file);
          const content = fs.readFileSync(filePath, 'utf-8');
          const data = JSON.parse(content) as SessionSnapshot;
          results.push(data);
        } catch {
          // ignore corrupted files
        }
      }
    }
  } catch {
    return [];
  }

  return results;
}

export function listSessionSnapshots(cwd: string): SessionSnapshot[] {
  const dir = getWorkspaceSessionDir(cwd);
  const results = readSnapshotsInDir(dir);

  // Sort by updatedAt descending (newest first)
  return results.sort((a, b) => (b.updatedAt || 0) - (a.updatedAt || 0));
}

export function getLatestSessionSnapshot(cwd: string): SessionSnapshot | null {
  const resolved = resolveWorkspace(cwd, { createIfMissing: false });
  if (!resolved) {
    return null;
  }

  const dir = path.join(getSessionsDir(), resolved.record.id);
  if (!fs.existsSync(dir)) {
    return null;
  }

  const candidates: { fullPath: string; mtimeMs: number }[] = [];
  try {
    const files = fs.readdirSync(dir);
    for (const file of files) {
      if (!file.endsWith('.json')) continue;
      const fullPath = path.join(dir, file);
      try {
        const stat = fs.statSync(fullPath);
        if (stat.isFile()) {
          candidates.push({ fullPath, mtimeMs: stat.mtimeMs });
        }
      } catch {
        // ignore unreadable files
      }
    }
  } catch {
    return null;
  }

  if (candidates.length === 0) return null;
  candidates.sort((a, b) => b.mtimeMs - a.mtimeMs);

  for (const item of candidates) {
    try {
      const content = fs.readFileSync(item.fullPath, 'utf-8');
      return JSON.parse(content) as SessionSnapshot;
    } catch {
      // Fallback to next newest if corrupted
    }
  }

  return null;
}

export function findRecentInterruptedSnapshot(
  cwd: string,
  maxAgeMs = 24 * 60 * 60 * 1000
): SessionSnapshot | null {
  const latest = getLatestSessionSnapshot(cwd);
  if (!latest) return null;
  if (latest.lastState !== 'running' && latest.lastState !== 'interrupted') {
    return null;
  }
  const msgCount = latest.messageCount || latest.messages?.length || 0;
  if (msgCount <= 0) return null;
  const ts = latest.updatedAt || latest.createdAt || 0;
  if (Date.now() - ts > maxAgeMs) {
    return null;
  }
  return latest;
}

export function formatRelativeAge(timestampMs: number, nowMs = Date.now()): string {
  const diffMs = Math.max(0, nowMs - timestampMs);
  const diffSec = Math.floor(diffMs / 1000);
  if (diffSec < 60) return 'just now';
  const diffMin = Math.floor(diffSec / 60);
  if (diffMin < 60) return `${diffMin}m ago`;
  const diffHour = Math.floor(diffMin / 60);
  if (diffHour < 24) return `${diffHour}h ago`;
  const diffDay = Math.floor(diffHour / 24);
  return `${diffDay}d ago`;
}

export function listAllSessionSnapshots(): CrossWorkspaceSessionSnapshot[] {
  const sessionsDir = getSessionsDir();
  const workspaces = listIndexedWorkspaces();
  const results: CrossWorkspaceSessionSnapshot[] = [];

  for (const rec of workspaces) {
    const dir = path.join(sessionsDir, rec.id);
    const missing = isWorkspacePathMissing(rec);
    const snaps = readSnapshotsInDir(dir);
    for (const snap of snaps) {
      results.push({
        ...snap,
        workspaceId: rec.id,
        workspaceRootPath: rec.rootPath,
        workspaceMissing: missing,
      });
    }
  }

  return results.sort((a, b) => (b.updatedAt || 0) - (a.updatedAt || 0));
}

export function listOtherWorkspaces(currentCwd: string): WorkspaceSummaryEntry[] {
  const sessionsDir = getSessionsDir();
  const currentResolved = resolveWorkspace(currentCwd, { createIfMissing: false });
  const currentId = currentResolved?.record.id;
  const workspaces = listIndexedWorkspaces();

  const entries: WorkspaceSummaryEntry[] = [];
  for (const rec of workspaces) {
    if (rec.id === currentId) continue;
    const dir = path.join(sessionsDir, rec.id);
    entries.push({
      id: rec.id,
      rootPath: rec.rootPath,
      missing: isWorkspacePathMissing(rec),
      snapshotCount: countJsonSnapshotsInDir(dir),
      updatedAt: rec.updatedAt || rec.createdAt || 0,
      legacy: rec.legacy,
    });
  }

  // Sort missing/orphan workspaces first, then most recently updated
  return entries.sort((a, b) => {
    if (a.missing !== b.missing) return a.missing ? -1 : 1;
    return b.updatedAt - a.updatedAt;
  });
}

export function relinkWorkspaceSessions(
  sourceWorkspaceId: string,
  targetCwd: string
): RelinkWorkspaceResult | null {
  const sourceRec = getIndexedWorkspaceById(sourceWorkspaceId);
  if (!sourceRec) return null;

  const targetResolved = resolveWorkspace(targetCwd, { createIfMissing: true })!;
  const targetRec = targetResolved.record;
  if (sourceRec.id === targetRec.id) {
    return null;
  }

  const sessionsDir = getSessionsDir();
  const sourceDir = path.join(sessionsDir, sourceRec.id);
  const targetDir = path.join(sessionsDir, targetRec.id);
  if (!fs.existsSync(targetDir)) {
    fs.mkdirSync(targetDir, { recursive: true });
  }

  let movedCount = 0;
  let skippedCount = 0;

  if (fs.existsSync(sourceDir)) {
    const files = fs.readdirSync(sourceDir).filter((f) => f.endsWith('.json'));
    for (const file of files) {
      const srcPath = path.join(sourceDir, file);
      try {
        const raw = fs.readFileSync(srcPath, 'utf-8');
        const snap = JSON.parse(raw) as SessionSnapshot;
        const targetFileName = snap?.id ? `${snap.id}.json` : file;
        const destPath = path.join(targetDir, targetFileName);

        if (fs.existsSync(destPath)) {
          try {
            const existingSnap = JSON.parse(fs.readFileSync(destPath, 'utf-8')) as SessionSnapshot;
            if ((existingSnap.updatedAt || 0) >= (snap.updatedAt || 0)) {
              skippedCount++;
              continue;
            }
          } catch {
            // Overwrite corrupted target file
          }
        }

        atomicWriteFileSync(destPath, raw);
        movedCount++;
      } catch {
        // Ignore unreadable/corrupted source files
      }
    }

    fs.rmSync(sourceDir, { recursive: true, force: true });
  }

  removeWorkspacesFromIndex([sourceRec.id]);

  return {
    movedCount,
    skippedCount,
    sourceRootPath: sourceRec.rootPath,
    targetWorkspaceId: targetRec.id,
  };
}

export function listOrphanWorkspaces(currentCwd?: string): WorkspaceSummaryEntry[] {
  const sessionsDir = getSessionsDir();
  const currentId = currentCwd
    ? resolveWorkspace(currentCwd, { createIfMissing: false })?.record.id
    : undefined;
  const workspaces = listIndexedWorkspaces();

  const orphans: WorkspaceSummaryEntry[] = [];
  for (const rec of workspaces) {
    if (rec.id === currentId) continue;
    if (!isWorkspacePathMissing(rec)) continue;
    const dir = path.join(sessionsDir, rec.id);
    orphans.push({
      id: rec.id,
      rootPath: rec.rootPath,
      missing: true,
      snapshotCount: countJsonSnapshotsInDir(dir),
      updatedAt: rec.updatedAt || rec.createdAt || 0,
      legacy: rec.legacy,
    });
  }

  return orphans.sort((a, b) => b.updatedAt - a.updatedAt);
}

export function pruneWorkspacesByIds(
  workspaceIds: string[],
  currentCwd?: string
): PruneWorkspacesResult {
  const sessionsDir = getSessionsDir();
  const currentId = currentCwd
    ? resolveWorkspace(currentCwd, { createIfMissing: false })?.record.id
    : undefined;

  const uniqueIds = Array.from(new Set(workspaceIds));
  const indexedMap = new Map(listIndexedWorkspaces().map((rec) => [rec.id, rec]));
  const prunedIds: string[] = [];
  let deletedSnapshotCount = 0;

  for (const id of uniqueIds) {
    if (id === currentId) continue;
    if (!indexedMap.has(id)) continue;

    const dir = path.join(sessionsDir, id);
    deletedSnapshotCount += countJsonSnapshotsInDir(dir);
    if (fs.existsSync(dir)) {
      fs.rmSync(dir, { recursive: true, force: true });
    }
    prunedIds.push(id);
  }

  if (prunedIds.length > 0) {
    removeWorkspacesFromIndex(prunedIds);
  }

  return {
    prunedCount: prunedIds.length,
    deletedSnapshotCount,
    prunedIds,
  };
}

export function deleteSessionSnapshot(cwd: string, sessionIdOrQuery: string): boolean {
  const dir = getWorkspaceSessionDir(cwd);
  let filePath = path.join(dir, `${sessionIdOrQuery}.json`);

  if (!fs.existsSync(filePath)) {
    const all = listSessionSnapshots(cwd);
    const found = findMatchingSnapshot(all, sessionIdOrQuery);
    if (found) {
      filePath = path.join(dir, `${found.id}.json`);
    } else {
      return false;
    }
  }

  try {
    fs.unlinkSync(filePath);
    return true;
  } catch {
    return false;
  }
}

export function deleteAllSessionSnapshots(cwd: string): number {
  const dir = getWorkspaceSessionDir(cwd);
  if (!fs.existsSync(dir)) {
    return 0;
  }

  let count = 0;
  try {
    const files = fs.readdirSync(dir);
    for (const file of files) {
      if (file.endsWith('.json')) {
        try {
          fs.unlinkSync(path.join(dir, file));
          count++;
        } catch {
          // ignore
        }
      }
    }
  } catch {
    return count;
  }
  return count;
}

export function exportSessionToMarkdown(snapshot: SessionSnapshot, customTargetPath?: string): string {
  let targetPath = customTargetPath;
  if (!targetPath) {
    const exportDir = getExportDir();
    if (!fs.existsSync(exportDir)) {
      fs.mkdirSync(exportDir, { recursive: true });
    }
    targetPath = path.join(exportDir, `${snapshot.id}.md`);
  } else {
    targetPath = path.resolve(targetPath);
    const parent = path.dirname(targetPath);
    if (!fs.existsSync(parent)) {
      fs.mkdirSync(parent, { recursive: true });
    }
  }

  const lines: string[] = [];
  const sessionName = snapshot.name ? ` - ${snapshot.name}` : '';
  lines.push(`# Qingmei AI Session Export${sessionName}`);
  lines.push('');
  lines.push(`- **Session ID**: \`${snapshot.id}\``);
  lines.push(`- **Workspace**: \`${snapshot.cwd}\``);
  lines.push(`- **Created At**: ${formatDateTime24(snapshot.createdAt)}`);
  lines.push(`- **Updated At**: ${formatDateTime24(snapshot.updatedAt)}`);
  lines.push(`- **Message Count**: ${snapshot.messageCount}`);
  lines.push(`- **Estimated Tokens**: ~${snapshot.usedTokens}`);
  lines.push('');
  lines.push('---');
  lines.push('');

  for (const msg of snapshot.messages) {
    if (msg.role === 'user') {
      lines.push(`### User`);
      lines.push('');
      lines.push(msg.content || '');
      lines.push('');
    } else if (msg.role === 'assistant') {
      lines.push(`### Qingmei Agent`);
      lines.push('');
      if (msg.reasoning_content) {
        lines.push('> **Thinking / Reasoning**:');
        lines.push('>');
        lines.push(`> ${msg.reasoning_content.replace(/\n/g, '\n> ')}`);
        lines.push('');
      }
      if (msg.content) {
        lines.push(msg.content);
        lines.push('');
      }
      if (msg.tool_calls && msg.tool_calls.length > 0) {
        lines.push('**Tool Calls**:');
        for (const tc of msg.tool_calls) {
          lines.push(`- \`${tc.function.name}\` with arguments: \`${tc.function.arguments}\``);
        }
        lines.push('');
      }
    } else if (msg.role === 'tool') {
      lines.push(`#### Tool Output (${msg.name || 'tool'})`);
      lines.push('```');
      lines.push(msg.content || '');
      lines.push('```');
      lines.push('');
    }
  }

  atomicWriteFileSync(targetPath, lines.join('\n'));
  return targetPath;
}
