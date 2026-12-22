import fs from 'fs';
import path from 'path';
import { globby } from 'globby';
import { AgentTool } from '../types.js';

const DEFAULT_IGNORE_PATTERNS = [
  '**/node_modules/**',
  '**/.git/**',
  '**/dist/**',
  '**/build/**',
  '**/coverage/**',
  '**/.next/**',
  '**/.nuxt/**',
  '**/target/**',
  '**/__pycache__/**',
  '**/*.min.js',
  '**/*.map',
  '**/package-lock.json',
  '**/yarn.lock',
  '**/pnpm-lock.yaml',
];

const MAX_FILE_SIZE_BYTES = 1024 * 1024; // 1MB per file
const BINARY_CHECK_BYTES = 4096;
const MAX_LINE_LENGTH = 300;

function isBinaryBuffer(buf: Buffer): boolean {
  const len = Math.min(buf.length, BINARY_CHECK_BYTES);
  for (let i = 0; i < len; i++) {
    if (buf[i] === 0) return true;
  }
  return false;
}

function escapeRegExp(str: string): string {
  return str.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
}

export const grepSearchTool: AgentTool = {
  name: 'grep_search',
  description:
    'Search for a text pattern or regular expression across files in the workspace. Automatically skips node_modules, .git, build outputs, and binary files.',
  source: 'builtin',
  securityLevel: 'safe',
  parameters: {
    type: 'object',
    properties: {
      pattern: {
        type: 'string',
        description: 'The text or regular expression pattern to search for',
      },
      path: {
        type: 'string',
        description: 'Optional relative or absolute file/directory path to restrict the search (defaults to workspace root)',
      },
      glob: {
        type: 'string',
        description: 'Optional glob pattern to filter files (e.g. "**/*.ts", "src/**/*.tsx")',
      },
      isRegex: {
        type: 'boolean',
        description: 'Treat pattern as a regular expression (default: false, literal substring search)',
      },
      caseSensitive: {
        type: 'boolean',
        description: 'Whether matching is case-sensitive (default: true)',
      },
      contextLines: {
        type: 'number',
        description: 'Number of surrounding context lines to include before and after each match (0-3, default: 0)',
      },
      maxResults: {
        type: 'number',
        description: 'Maximum number of matching lines to return (default: 50, max: 200)',
      },
    },
    required: ['pattern'],
  },
  execute: async (args, context) => {
    try {
      const pattern = args.pattern;
      if (typeof pattern !== 'string' || pattern.length === 0) {
        return {
          success: false,
          output: 'Error: "pattern" must be a non-empty string.',
          error: 'INVALID_ARGUMENTS',
        };
      }

      const isRegex = Boolean(args.isRegex);
      const caseSensitive = args.caseSensitive !== false;
      const contextLines = Math.min(3, Math.max(0, Number(args.contextLines) || 0));
      const maxResults = Math.min(200, Math.max(1, Number(args.maxResults) || 50));

      let regex: RegExp;
      try {
        const source = isRegex ? pattern : escapeRegExp(pattern);
        regex = new RegExp(source, caseSensitive ? '' : 'i');
      } catch (err: any) {
        return {
          success: false,
          output: `Error: Invalid regular expression "${pattern}": ${err.message}`,
          error: 'INVALID_REGEX',
        };
      }

      const targetPath = args.path
        ? path.isAbsolute(args.path)
          ? args.path
          : path.resolve(context.workingDirectory, args.path)
        : context.workingDirectory;

      if (!fs.existsSync(targetPath)) {
        return {
          success: false,
          output: `Error: Search path not found: ${args.path || '.'}`,
          error: 'PATH_NOT_FOUND',
        };
      }

      const stat = fs.statSync(targetPath);
      let filesToSearch: string[] = [];

      if (stat.isFile()) {
        filesToSearch = [targetPath];
      } else if (stat.isDirectory()) {
        const globPattern = typeof args.glob === 'string' && args.glob.trim() ? args.glob.trim() : '**/*';
        filesToSearch = await globby(globPattern, {
          cwd: targetPath,
          absolute: true,
          onlyFiles: true,
          dot: false,
          ignore: DEFAULT_IGNORE_PATTERNS,
        });
        filesToSearch.sort();
      } else {
        return {
          success: false,
          output: `Error: Unsupported search path type: ${args.path || '.'}`,
          error: 'INVALID_PATH',
        };
      }

      const matches: string[] = [];
      let matchCount = 0;
      let filesMatched = 0;
      let truncated = false;

      for (const file of filesToSearch) {
        if (context.signal?.aborted) {
          return {
            success: false,
            output: 'Search cancelled.',
            error: 'ABORTED',
          };
        }

        let fileStat: fs.Stats;
        try {
          fileStat = fs.statSync(file);
        } catch {
          continue;
        }
        if (fileStat.size > MAX_FILE_SIZE_BYTES || fileStat.size === 0) {
          continue;
        }

        let rawBuf: Buffer;
        try {
          rawBuf = fs.readFileSync(file);
        } catch {
          continue;
        }
        if (isBinaryBuffer(rawBuf)) {
          continue;
        }

        const content = rawBuf.toString('utf-8');
        const lines = content.split(/\r?\n/);
        let fileHasMatch = false;
        const relPath = path.relative(context.workingDirectory, file) || path.basename(file);

        for (let i = 0; i < lines.length; i++) {
          if (regex.test(lines[i])) {
            if (!fileHasMatch) {
              fileHasMatch = true;
              filesMatched++;
            }
            matchCount++;

            if (contextLines > 0) {
              const start = Math.max(0, i - contextLines);
              const end = Math.min(lines.length - 1, i + contextLines);
              const block: string[] = [];
              for (let j = start; j <= end; j++) {
                const marker = j === i ? ':' : '-';
                const lineText =
                  lines[j].length > MAX_LINE_LENGTH
                    ? lines[j].slice(0, MAX_LINE_LENGTH) + '...'
                    : lines[j];
                block.push(`${relPath}${marker}${j + 1}${marker} ${lineText}`);
              }
              matches.push(block.join('\n'));
            } else {
              const lineText =
                lines[i].length > MAX_LINE_LENGTH
                  ? lines[i].slice(0, MAX_LINE_LENGTH) + '...'
                  : lines[i];
              matches.push(`${relPath}:${i + 1}: ${lineText}`);
            }

            if (matchCount >= maxResults) {
              truncated = true;
              break;
            }
          }
        }

        if (truncated) break;
      }

      if (matchCount === 0) {
        return {
          success: true,
          output: `No matches found for "${pattern}".`,
          metadata: { matchCount: 0, filesMatched: 0, filesScanned: filesToSearch.length },
        };
      }

      const header = truncated
        ? `Found ${matchCount}+ matches across ${filesMatched} file(s) (capped at ${maxResults}):`
        : `Found ${matchCount} match${matchCount > 1 ? 'es' : ''} across ${filesMatched} file(s):`;

      const separator = contextLines > 0 ? '\n--\n' : '\n';
      return {
        success: true,
        output: `${header}\n${matches.join(separator)}`,
        metadata: {
          matchCount,
          filesMatched,
          filesScanned: filesToSearch.length,
          truncated,
        },
      };
    } catch (err: any) {
      return {
        success: false,
        output: `Error during grep search: ${err.message}`,
        error: String(err),
      };
    }
  },
};
