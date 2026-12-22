import fs from 'fs';
import path from 'path';
import { AgentTool } from '../types.js';

const BINARY_CHECK_BYTES = 8192;
const MAX_READABLE_FILE_BYTES = 5 * 1024 * 1024; // 5MB hard cap to prevent OOM
const MAX_OUTPUT_BYTES = 64 * 1024; // 64KB output cap per call

function isBinaryBuffer(buf: Buffer): boolean {
  const len = Math.min(buf.length, BINARY_CHECK_BYTES);
  for (let i = 0; i < len; i++) {
    if (buf[i] === 0) return true;
  }
  return false;
}

export const readFileTool: AgentTool = {
  name: 'read_file',
  description: 'Read the contents of a text file. Supports line range filtering and protects against binary or oversized files.',
  source: 'builtin',
  securityLevel: 'safe',
  parameters: {
    type: 'object',
    properties: {
      path: {
        type: 'string',
        description: 'The relative or absolute path of the file to read',
      },
      startLine: {
        type: 'number',
        description: 'Optional starting line number (1-indexed)',
      },
      endLine: {
        type: 'number',
        description: 'Optional ending line number (inclusive)',
      },
    },
    required: ['path'],
  },
  execute: async (args, context) => {
    try {
      const filePath = path.isAbsolute(args.path)
        ? args.path
        : path.resolve(context.workingDirectory, args.path);

      if (!fs.existsSync(filePath)) {
        return {
          success: false,
          output: `Error: File not found: ${args.path}`,
          error: 'FILE_NOT_FOUND',
        };
      }

      const stat = fs.statSync(filePath);
      if (stat.isDirectory()) {
        return {
          success: false,
          output: `Error: Path is a directory, not a file: ${args.path}`,
          error: 'IS_DIRECTORY',
        };
      }

      if (stat.size > MAX_READABLE_FILE_BYTES) {
        return {
          success: false,
          output: `Error: File "${args.path}" is too large (${(stat.size / (1024 * 1024)).toFixed(2)} MB, limit is 5 MB). Use grep_search or run_command to inspect specific slices.`,
          error: 'FILE_TOO_LARGE',
        };
      }

      const rawBuf = fs.readFileSync(filePath);
      if (isBinaryBuffer(rawBuf)) {
        return {
          success: false,
          output: `Error: "${args.path}" appears to be a binary file (${stat.size} bytes) and cannot be displayed as text.`,
          error: 'BINARY_FILE',
        };
      }

      const content = rawBuf.toString('utf-8');
      const lines = content.split('\n');

      let start = (args.startLine ?? 1) - 1;
      let end = args.endLine ?? lines.length;

      start = Math.max(0, start);
      end = Math.min(lines.length, end);

      const selectedLines = lines.slice(start, end);
      const outputLines: string[] = [];
      let totalBytes = 0;
      let truncated = false;
      let lastIncludedLine = start;

      for (let idx = 0; idx < selectedLines.length; idx++) {
        const lineNum = start + idx + 1;
        const formatted = `${lineNum}: ${selectedLines[idx]}`;
        const lineBytes = Buffer.byteLength(formatted, 'utf-8') + 1;

        if (totalBytes + lineBytes > MAX_OUTPUT_BYTES && outputLines.length > 0) {
          truncated = true;
          break;
        }

        outputLines.push(formatted);
        totalBytes += lineBytes;
        lastIncludedLine = lineNum;
      }

      let output = outputLines.join('\n');
      if (truncated) {
        output += `\n\n[... Output truncated at line ${lastIncludedLine} of ${lines.length} (${Math.round(MAX_OUTPUT_BYTES / 1024)}KB limit). Use startLine=${lastIncludedLine + 1} to read further ...]`;
      }

      return {
        success: true,
        output,
        metadata: {
          totalLines: lines.length,
          linesReturned: outputLines.length,
          truncated,
        },
      };
    } catch (err: any) {
      return {
        success: false,
        output: `Error reading file: ${err.message}`,
        error: String(err),
      };
    }
  },
};
