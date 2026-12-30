import fs from 'fs';
import os from 'os';
import path from 'path';
import { getQingmeiHome } from '../../config/defaults.js';
import { resolveCanonicalPath } from '../security/trust.js';
import { resolveWorkspaceRoot } from '../session/workspace_index.js';

export const AGENTS_FILE_CANDIDATES = [
  'AGENTS.override.md',
  'AGENTS.md',
  'agents.md',
  'AGENTS.markdown',
] as const;

export const GLOBAL_INSTRUCTION_CANDIDATES = [
  ...AGENTS_FILE_CANDIDATES,
  'QINGMEI.md',
] as const;

export const DEFAULT_INSTRUCTIONS_MAX_BYTES = 64 * 1024;
export const TRUNCATION_NOTICE = '\n\n[Truncated: exceeded instruction size budget]';

export type InstructionScope = 'global' | 'project';

export interface InstructionSource {
  scope: InstructionScope;
  filePath: string;
  displayPath: string;
  fileName: string;
  content: string;
  bytes: number;
  truncated: boolean;
}

export interface LoadedInstructions {
  globalSources: InstructionSource[];
  projectSources: InstructionSource[];
  allSources: InstructionSource[];
  projectRoot: string;
  totalBytes: number;
  truncated: boolean;
}

export interface LoadInstructionsOptions {
  maxBytes?: number;
  qingmeiHome?: string;
}

interface ReadFileInfo {
  fileKey: string;
  content: string;
  bytes: number;
}

interface FoundAgentsFile extends ReadFileInfo {
  filePath: string;
  fileName: string;
}

/**
 * Truncate UTF-8 text to fit within maxBytes without splitting multi-byte
 * characters or surrogate pairs.
 */
export function truncateUtf8ByBytes(
  text: string,
  maxBytes: number
): { content: string; truncated: boolean } {
  if (maxBytes <= 0) {
    return { content: '', truncated: text.length > 0 };
  }

  const totalBytes = Buffer.byteLength(text, 'utf-8');
  if (totalBytes <= maxBytes) {
    return { content: text, truncated: false };
  }

  const noticeBytes = Buffer.byteLength(TRUNCATION_NOTICE, 'utf-8');
  const includeNotice = maxBytes > noticeBytes;
  const contentBudget = includeNotice ? maxBytes - noticeBytes : maxBytes;

  let usedBytes = 0;
  let cutIndex = 0;
  for (const char of text) {
    const charBytes = Buffer.byteLength(char, 'utf-8');
    if (usedBytes + charBytes > contentBudget) {
      break;
    }
    usedBytes += charBytes;
    cutIndex += char.length;
  }

  const sliced = text.slice(0, cutIndex).trimEnd();
  return {
    content: includeNotice ? `${sliced}${TRUNCATION_NOTICE}` : sliced,
    truncated: true,
  };
}

function getFileIdentityKey(filePath: string): string {
  try {
    const stat = fs.statSync(filePath, { bigint: true });
    if (stat.dev !== 0n && stat.ino !== 0n) {
      return `ino:${stat.dev.toString()}:${stat.ino.toString()}`;
    }
  } catch {
    // Fall back to canonical path
  }
  return `path:${resolveCanonicalPath(filePath)}`;
}

function readRegularTextFile(filePath: string): ReadFileInfo | null {
  try {
    const stat = fs.statSync(filePath);
    if (!stat.isFile()) {
      return null;
    }
    const content = fs.readFileSync(filePath, 'utf-8').trim();
    if (!content) {
      return null;
    }
    const fileKey = getFileIdentityKey(filePath);
    const bytes = Buffer.byteLength(content, 'utf-8');
    return { fileKey, content, bytes };
  } catch {
    return null;
  }
}

function findFirstAgentsFileInDir(
  dir: string,
  seenFiles: Set<string>,
  candidates: readonly string[] = AGENTS_FILE_CANDIDATES
): FoundAgentsFile | null {
  for (const fileName of candidates) {
    const filePath = path.join(dir, fileName);
    const info = readRegularTextFile(filePath);
    if (!info) {
      continue;
    }
    if (seenFiles.has(info.fileKey)) {
      return null;
    }
    seenFiles.add(info.fileKey);
    return {
      filePath,
      fileName,
      fileKey: info.fileKey,
      content: info.content,
      bytes: info.bytes,
    };
  }
  return null;
}

function formatDisplayPathForGlobal(filePath: string): string {
  const homeDir = os.homedir();
  const normalizedHome = path.resolve(homeDir);
  const normalizedFile = path.resolve(filePath);
  if (
    normalizedFile === normalizedHome ||
    normalizedFile.startsWith(normalizedHome + path.sep)
  ) {
    const rel = path.relative(normalizedHome, normalizedFile).split(path.sep).join('/');
    return rel ? `~/${rel}` : '~';
  }
  return normalizedFile;
}

function buildProjectDirectoryChain(workingDirectory: string): {
  projectRoot: string;
  directories: string[];
} {
  const canonicalCwd = resolveCanonicalPath(workingDirectory);
  const projectRoot = resolveWorkspaceRoot(canonicalCwd);
  const rel = path.relative(projectRoot, canonicalCwd);

  if (!rel) {
    return { projectRoot, directories: [projectRoot] };
  }

  if (rel.startsWith('..') || path.isAbsolute(rel)) {
    return { projectRoot: canonicalCwd, directories: [canonicalCwd] };
  }

  const segments = rel.split(path.sep).filter(Boolean);
  const directories: string[] = [projectRoot];
  let current = projectRoot;
  for (const segment of segments) {
    current = path.join(current, segment);
    directories.push(current);
  }

  return { projectRoot, directories };
}

function discoverGlobalInstructionsInternal(
  options: LoadInstructionsOptions | undefined,
  seenFiles: Set<string>
): InstructionSource[] {
  const homeDir = options?.qingmeiHome ?? getQingmeiHome();
  const found = findFirstAgentsFileInDir(
    homeDir,
    seenFiles,
    GLOBAL_INSTRUCTION_CANDIDATES
  );

  if (!found) {
    return [];
  }

  return [
    {
      scope: 'global',
      filePath: found.filePath,
      displayPath: formatDisplayPathForGlobal(found.filePath),
      fileName: found.fileName,
      content: found.content,
      bytes: found.bytes,
      truncated: false,
    },
  ];
}

function discoverProjectInstructionsInternal(
  workingDirectory: string,
  seenCanonicalPaths: Set<string>
): { projectRoot: string; sources: InstructionSource[] } {
  const { projectRoot, directories } = buildProjectDirectoryChain(workingDirectory);
  const sources: InstructionSource[] = [];

  for (const dir of directories) {
    const found = findFirstAgentsFileInDir(dir, seenCanonicalPaths);
    if (!found) {
      continue;
    }
    const rel = path.relative(projectRoot, found.filePath).split(path.sep).join('/');
    sources.push({
      scope: 'project',
      filePath: found.filePath,
      displayPath: rel || found.fileName,
      fileName: found.fileName,
      content: found.content,
      bytes: found.bytes,
      truncated: false,
    });
  }

  return { projectRoot, sources };
}

function applyByteBudget(
  sources: InstructionSource[],
  maxBytes: number
): { sources: InstructionSource[]; totalBytes: number; truncated: boolean } {
  let remaining = maxBytes;
  let totalBytes = 0;
  let anyTruncated = false;
  const budgeted: InstructionSource[] = [];

  for (const source of sources) {
    if (remaining <= 0) {
      anyTruncated = true;
      break;
    }

    if (source.bytes <= remaining) {
      budgeted.push(source);
      totalBytes += source.bytes;
      remaining -= source.bytes;
    } else {
      const result = truncateUtf8ByBytes(source.content, remaining);
      if (result.content) {
        const truncatedBytes = Buffer.byteLength(result.content, 'utf-8');
        budgeted.push({
          ...source,
          content: result.content,
          bytes: truncatedBytes,
          truncated: true,
        });
        totalBytes += truncatedBytes;
        remaining -= truncatedBytes;
      }
      anyTruncated = true;
      break;
    }
  }

  return { sources: budgeted, totalBytes, truncated: anyTruncated };
}

/**
 * Discover global instruction sources from QINGMEI_HOME (~/.qingmei):
 * QINGMEI.md (legacy/compatible) and AGENTS.override.md / AGENTS.md / agents.md / AGENTS.markdown.
 */
export function discoverGlobalInstructions(
  options?: LoadInstructionsOptions
): InstructionSource[] {
  const seen = new Set<string>();
  return discoverGlobalInstructionsInternal(options, seen);
}

/**
 * Discover hierarchical project instruction files from the nearest Git root
 * (clone or worktree) down to workingDirectory.
 */
export function discoverProjectInstructions(
  workingDirectory: string,
  _options?: LoadInstructionsOptions
): { projectRoot: string; sources: InstructionSource[] } {
  const seen = new Set<string>();
  return discoverProjectInstructionsInternal(workingDirectory, seen);
}

/**
 * Load all global and project instruction files with canonical deduplication
 * and a shared UTF-8-safe byte budget.
 */
export function loadLayeredInstructions(
  workingDirectory: string,
  options?: LoadInstructionsOptions
): LoadedInstructions {
  const maxBytes = options?.maxBytes ?? DEFAULT_INSTRUCTIONS_MAX_BYTES;
  const seen = new Set<string>();

  const rawGlobal = discoverGlobalInstructionsInternal(options, seen);
  const { projectRoot, sources: rawProject } = discoverProjectInstructionsInternal(
    workingDirectory,
    seen
  );

  const combined = applyByteBudget([...rawGlobal, ...rawProject], maxBytes);
  const globalSources = combined.sources.filter((s) => s.scope === 'global');
  const projectSources = combined.sources.filter((s) => s.scope === 'project');

  return {
    globalSources,
    projectSources,
    allSources: combined.sources,
    projectRoot,
    totalBytes: combined.totalBytes,
    truncated: combined.truncated,
  };
}

/**
 * Format discovered instruction sources for System Prompt injection.
 * Preserves exact content verbatim when there is only a single source.
 */
export function formatInstructionSources(sources: InstructionSource[]): string | null {
  if (sources.length === 0) {
    return null;
  }
  if (sources.length === 1) {
    return sources[0].content;
  }
  return sources.map((src) => `### ${src.displayPath}\n${src.content}`).join('\n\n');
}
