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
];

export const findFilesTool: AgentTool = {
  name: 'find_files',
  description:
    'Find files in the workspace matching a glob pattern or filename substring. Automatically ignores node_modules, .git, and build directories.',
  source: 'builtin',
  securityLevel: 'safe',
  parameters: {
    type: 'object',
    properties: {
      pattern: {
        type: 'string',
        description:
          'Glob pattern (e.g. "**/*.ts", "src/**/*.test.ts") or simple filename substring (e.g. "config")',
      },
      path: {
        type: 'string',
        description: 'Optional relative or absolute directory path to search inside (defaults to workspace root)',
      },
      includeHidden: {
        type: 'boolean',
        description: 'Include hidden files starting with a dot (default: false)',
      },
      maxResults: {
        type: 'number',
        description: 'Maximum number of file paths to return (default: 100, max: 500)',
      },
    },
    required: ['pattern'],
  },
  execute: async (args, context) => {
    try {
      const rawPattern = args.pattern;
      if (typeof rawPattern !== 'string' || !rawPattern.trim()) {
        return {
          success: false,
          output: 'Error: "pattern" must be a non-empty string.',
          error: 'INVALID_ARGUMENTS',
        };
      }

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
          output: `Error: Path is not a directory: ${args.path || '.'}`,
          error: 'NOT_A_DIRECTORY',
        };
      }

      const includeHidden = Boolean(args.includeHidden);
      const maxResults = Math.min(500, Math.max(1, Number(args.maxResults) || 100));

      // If user provides a plain word without glob metacharacters or slashes, wrap as substring glob
      const trimmed = rawPattern.trim();
      const hasGlobChars = /[*?[\]{}/]/.test(trimmed);
      const effectivePattern = hasGlobChars ? trimmed : `**/*${trimmed}*`;

      const matched = await globby(effectivePattern, {
        cwd: targetDir,
        absolute: true,
        onlyFiles: true,
        dot: includeHidden,
        ignore: DEFAULT_IGNORE_PATTERNS,
      });

      if (context.signal?.aborted) {
        return {
          success: false,
          output: 'File search cancelled.',
          error: 'ABORTED',
        };
      }

      const relPaths = matched
        .map((p) => path.relative(context.workingDirectory, p))
        .sort();

      if (relPaths.length === 0) {
        return {
          success: true,
          output: `No files matched pattern "${rawPattern}".`,
          metadata: { count: 0, total: 0, truncated: false },
        };
      }

      const truncated = relPaths.length > maxResults;
      const shown = truncated ? relPaths.slice(0, maxResults) : relPaths;
      const header = truncated
        ? `Found ${relPaths.length} files (showing first ${maxResults}):`
        : `Found ${relPaths.length} file${relPaths.length > 1 ? 's' : ''}:`;

      return {
        success: true,
        output: `${header}\n${shown.join('\n')}`,
        metadata: {
          count: shown.length,
          total: relPaths.length,
          truncated,
        },
      };
    } catch (err: any) {
      return {
        success: false,
        output: `Error finding files: ${err.message}`,
        error: String(err),
      };
    }
  },
};
