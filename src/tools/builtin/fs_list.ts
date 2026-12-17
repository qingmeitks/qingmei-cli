import fs from 'fs';
import path from 'path';
import { AgentTool } from '../types.js';

const IGNORED_DIRS = new Set([
  'node_modules',
  '.git',
  'dist',
  'build',
  'coverage',
  '.next',
  '.nuxt',
  'target',
  '__pycache__',
]);

const MAX_DEPTH_LIMIT = 5;
const MAX_ENTRIES = 300;

export const listDirTool: AgentTool = {
  name: 'list_dir',
  description:
    'List the contents of a directory with optional recursive depth. Returns entries with their type (file/directory) and size.',
  source: 'builtin',
  securityLevel: 'safe',
  parameters: {
    type: 'object',
    properties: {
      path: {
        type: 'string',
        description: 'The directory path to list (defaults to current working directory)',
      },
      maxDepth: {
        type: 'number',
        description: 'Maximum depth to traverse (default: 1, max: 5)',
      },
    },
  },
  execute: async (args, context) => {
    try {
      const targetDir = args.path
        ? path.isAbsolute(args.path)
          ? args.path
          : path.resolve(context.workingDirectory, args.path)
        : context.workingDirectory;

      if (!fs.existsSync(targetDir)) {
        return {
          success: false,
          output: `Error: Directory not found: ${args.path || '.'}`,
          error: 'DIR_NOT_FOUND',
        };
      }

      const stat = fs.statSync(targetDir);
      if (!stat.isDirectory()) {
        return {
          success: false,
          output: `Error: Path is a file, not a directory: ${args.path || '.'}`,
          error: 'NOT_A_DIRECTORY',
        };
      }

      const maxDepth = Math.min(MAX_DEPTH_LIMIT, Math.max(1, Number(args.maxDepth) || 1));
      const items: string[] = [];
      let truncated = false;

      const walk = (dir: string, currentDepth: number) => {
        if (truncated) return;
        let entries: fs.Dirent[];
        try {
          entries = fs.readdirSync(dir, { withFileTypes: true });
        } catch {
          return;
        }

        // Sort: directories first, then alphabetical
        entries.sort((a, b) => {
          if (a.isDirectory() && !b.isDirectory()) return -1;
          if (!a.isDirectory() && b.isDirectory()) return 1;
          return a.name.localeCompare(b.name);
        });

        const indent = '  '.repeat(currentDepth - 1);

        for (const entry of entries) {
          if (items.length >= MAX_ENTRIES) {
            truncated = true;
            return;
          }

          if (entry.name.startsWith('.') && entry.name !== '.env.example') {
            continue;
          }

          const fullPath = path.join(dir, entry.name);

          if (entry.isDirectory()) {
            items.push(`${indent}[DIR]  ${entry.name}/`);
            if (currentDepth < maxDepth && !IGNORED_DIRS.has(entry.name)) {
              walk(fullPath, currentDepth + 1);
            }
          } else if (entry.isFile()) {
            try {
              const fileStat = fs.statSync(fullPath);
              items.push(`${indent}[FILE] ${entry.name} (${fileStat.size} bytes)`);
            } catch {
              items.push(`${indent}[FILE] ${entry.name}`);
            }
          }
        }
      };

      walk(targetDir, 1);

      let output = items.length > 0 ? items.join('\n') : '(empty directory)';
      if (truncated) {
        output += `\n\n[... Directory listing truncated at ${MAX_ENTRIES} entries ...]`;
      }

      return {
        success: true,
        output,
        metadata: { count: items.length, maxDepth, truncated },
      };
    } catch (err: any) {
      return {
        success: false,
        output: `Error listing directory: ${err.message}`,
        error: String(err),
      };
    }
  },
};
