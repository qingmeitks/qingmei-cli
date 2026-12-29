import fs from 'fs';
import path from 'path';

export interface SlashCommandInfo {
  command: string;
  description: string;
}

export interface MentionMatchResult {
  query: string;
  startIndex: number;
  matches: string[];
}

export const SLASH_COMMANDS: SlashCommandInfo[] = [
  { command: '/new', description: 'Create and switch to a new session' },
  { command: '/switch', description: 'Switch active session' },
  { command: '/sessions', description: 'List sessions, or relink/prune workspaces (/sessions relink|prune)' },
  { command: '/rename', description: 'Rename current active session' },
  { command: '/close', description: 'Close current or specified session' },
  { command: '/save', description: 'Save current session snapshot to disk' },
  { command: '/resume', description: 'Resume a saved snapshot (/resume [id|--all])' },
  { command: '/delete', description: 'Delete one or more saved snapshots from disk' },
  { command: '/rm', description: 'Delete one or more saved snapshots from disk' },
  { command: '/export', description: 'Export current session to Markdown report' },
  { command: '/mode', description: 'Switch mode: interactive, auto, readonly, chat' },
  { command: '/model', description: 'Switch AI model & provider' },
  { command: '/key', description: 'Manage AI provider API keys (view, update, remove)' },
  { command: '/effort', description: 'Set reasoning effort: off, low, medium, high' },
  { command: '/skills', description: 'View and toggle active skills' },
  { command: '/mcp', description: 'Check MCP server connections and tools' },
  { command: '/trust', description: 'Trust current workspace to enable full tools' },
  { command: '/untrust', description: 'Untrust workspace (restricted mode)' },
  { command: '/undo', description: 'Rollback recent file edits/writes (/undo [count|list])' },
  { command: '/compact', description: 'Compact and optimize context memory' },
  { command: '/usage', description: 'Show Token consumption and cache hit rate metrics' },
  { command: '/stats', description: 'Show session activity diagnostics and tool statistics' },
  { command: '/session', description: 'Session commands (new, switch, list, save, resume, relink, prune, delete, export)' },
  { command: '/clear', description: 'Clear screen viewport (retains session memory)' },
  { command: '/config', description: 'Show current configuration' },
  { command: '/help', description: 'Show help message' },
  { command: '/exit', description: 'Exit Qingmei REPL' },
  { command: '/quit', description: 'Exit Qingmei REPL' },
];

export function getMatchingSlashCommands(input: string): SlashCommandInfo[] {
  if (!input.startsWith('/')) return [];
  const prefix = input.split(/\s+/)[0].toLowerCase();
  return SLASH_COMMANDS.filter((cmd) => cmd.command.toLowerCase().startsWith(prefix));
}

export function scanWorkspaceFiles(workspaceRoot: string, maxFiles: number = 300): string[] {
  const results: string[] = [];
  const ignoredDirs = new Set([
    'node_modules',
    '.git',
    'dist',
    'build',
    '.next',
    '.turbo',
    '.cache',
    '.DS_Store',
    '.venv',
    'venv',
    'env',
    '.env',
    '__pycache__',
    '.pytest_cache',
    '.idea',
    '.vscode',
    'target',
    'coverage',
  ]);

  function walk(currentDir: string, depth: number) {
    if (depth > 6 || results.length >= maxFiles) return;

    let entries: fs.Dirent[] = [];
    try {
      entries = fs.readdirSync(currentDir, { withFileTypes: true });
    } catch {
      return;
    }

    for (const entry of entries) {
      if (entry.name.startsWith('.') && entry.name !== '.env.example') {
        if (entry.name === '.git' || entry.name === '.DS_Store' || entry.name.startsWith('.venv')) continue;
      }
      if (ignoredDirs.has(entry.name) || entry.name.startsWith('.venv') || entry.name.startsWith('__pycache__')) {
        continue;
      }

      const fullPath = path.join(currentDir, entry.name);
      const relPath = path.relative(workspaceRoot, fullPath);

      if (entry.isDirectory()) {
        walk(fullPath, depth + 1);
      } else if (entry.isFile()) {
        results.push(relPath);
        if (results.length >= maxFiles) break;
      }
    }
  }

  walk(workspaceRoot, 0);
  return results;
}

export function findMentionMatches(
  buffer: string,
  cursorIndex: number,
  files: string[]
): MentionMatchResult | null {
  const textBeforeCursor = buffer.slice(0, cursorIndex);
  const match = /@([^\s@]*)$/.exec(textBeforeCursor);
  if (!match) return null;

  const query = match[1].toLowerCase();
  const matches = files
    .filter((f) => f.toLowerCase().includes(query))
    .slice(0, 6);

  return {
    query,
    startIndex: match.index,
    matches,
  };
}
