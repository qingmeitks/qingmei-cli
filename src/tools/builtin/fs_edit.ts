import fs from 'fs';
import path from 'path';
import { AgentTool } from '../types.js';

const BINARY_CHECK_BYTES = 8192;

function isBinaryBuffer(buf: Buffer): boolean {
  const len = Math.min(buf.length, BINARY_CHECK_BYTES);
  for (let i = 0; i < len; i++) {
    if (buf[i] === 0) return true;
  }
  return false;
}

function buildCompactDiffPreview(
  oldText: string,
  newText: string,
  firstMatchLine: number,
  maxPreviewLines = 16
): string {
  const oldLines = oldText.split('\n');
  const newLines = newText.split('\n');
  const lines: string[] = [`@@ line ${firstMatchLine} @@`];

  const halfBudget = Math.max(2, Math.floor(maxPreviewLines / 2));
  const shownOld = oldLines.slice(0, halfBudget);
  for (const l of shownOld) {
    lines.push(`- ${l}`);
  }
  if (oldLines.length > halfBudget) {
    lines.push(`- ... (${oldLines.length - halfBudget} more lines removed)`);
  }

  const shownNew = newLines.slice(0, halfBudget);
  for (const l of shownNew) {
    lines.push(`+ ${l}`);
  }
  if (newLines.length > halfBudget) {
    lines.push(`+ ... (${newLines.length - halfBudget} more lines added)`);
  }

  return lines.join('\n');
}

export const editFileTool: AgentTool = {
  name: 'edit_file',
  description:
    'Edit an existing file by replacing an exact target text block with new text. Safer and more token-efficient than rewriting the entire file.',
  source: 'builtin',
  securityLevel: 'mutating',
  parameters: {
    type: 'object',
    properties: {
      path: {
        type: 'string',
        description: 'The relative or absolute path of the file to edit',
      },
      oldText: {
        type: 'string',
        description: 'The exact existing text in the file to replace',
      },
      newText: {
        type: 'string',
        description: 'The replacement text (use empty string to delete oldText)',
      },
      replaceAll: {
        type: 'boolean',
        description: 'Replace all occurrences instead of requiring a unique match (default: false)',
      },
    },
    required: ['path', 'oldText', 'newText'],
  },
  execute: async (args, context) => {
    try {
      const targetPath = args.path;
      const oldText = args.oldText;
      const newText = args.newText;
      const replaceAll = Boolean(args.replaceAll);

      if (typeof targetPath !== 'string' || !targetPath.trim()) {
        return {
          success: false,
          output: 'Error: "path" must be a non-empty string.',
          error: 'INVALID_ARGUMENTS',
        };
      }

      if (typeof oldText !== 'string' || oldText.length === 0) {
        return {
          success: false,
          output: 'Error: "oldText" must be a non-empty string.',
          error: 'INVALID_ARGUMENTS',
        };
      }

      if (typeof newText !== 'string') {
        return {
          success: false,
          output: 'Error: "newText" must be a string.',
          error: 'INVALID_ARGUMENTS',
        };
      }

      if (oldText === newText) {
        return {
          success: false,
          output: 'Error: "oldText" and "newText" are identical; no changes to apply.',
          error: 'NO_CHANGES',
        };
      }

      const filePath = path.isAbsolute(targetPath)
        ? targetPath
        : path.resolve(context.workingDirectory, targetPath);

      if (!fs.existsSync(filePath)) {
        return {
          success: false,
          output: `Error: File not found: ${targetPath}`,
          error: 'FILE_NOT_FOUND',
        };
      }

      const stat = fs.statSync(filePath);
      if (stat.isDirectory()) {
        return {
          success: false,
          output: `Error: Path is a directory, not a file: ${targetPath}`,
          error: 'IS_DIRECTORY',
        };
      }

      const rawBuf = fs.readFileSync(filePath);
      if (isBinaryBuffer(rawBuf)) {
        return {
          success: false,
          output: `Error: Refusing to edit binary file: ${targetPath}`,
          error: 'BINARY_FILE',
        };
      }

      const originalContent = rawBuf.toString('utf-8');
      const usesCRLF = originalContent.includes('\r\n');

      // Normalize CRLF -> LF for matching if needed, then restore original EOL
      const normalizedContent = usesCRLF ? originalContent.replace(/\r\n/g, '\n') : originalContent;
      const normalizedOld = oldText.replace(/\r\n/g, '\n');
      const normalizedNew = newText.replace(/\r\n/g, '\n');

      // Count occurrences
      let occurrences = 0;
      let searchPos = 0;
      let firstIndex = -1;
      while (true) {
        const idx = normalizedContent.indexOf(normalizedOld, searchPos);
        if (idx === -1) break;
        if (firstIndex === -1) firstIndex = idx;
        occurrences++;
        searchPos = idx + normalizedOld.length;
      }

      if (occurrences === 0) {
        return {
          success: false,
          output: `Error: Could not find exact match for "oldText" in ${targetPath}. Read the file first to verify exact whitespace and content.`,
          error: 'TARGET_NOT_FOUND',
        };
      }

      if (occurrences > 1 && !replaceAll) {
        return {
          success: false,
          output: `Error: Found ${occurrences} occurrences of "oldText" in ${targetPath}. Provide more surrounding context to make it unique, or set "replaceAll": true.`,
          error: 'AMBIGUOUS_MATCH',
        };
      }

      const firstMatchLine = normalizedContent.slice(0, firstIndex).split('\n').length;

      const updatedNormalized = replaceAll
        ? normalizedContent.split(normalizedOld).join(normalizedNew)
        : normalizedContent.slice(0, firstIndex) +
          normalizedNew +
          normalizedContent.slice(firstIndex + normalizedOld.length);

      const finalContent = usesCRLF ? updatedNormalized.replace(/\n/g, '\r\n') : updatedNormalized;
      fs.writeFileSync(filePath, finalContent, 'utf-8');

      context.onFileMutated?.({
        filePath,
        displayPath: targetPath,
        toolName: 'edit_file',
        existedBefore: true,
        previousContent: originalContent,
        newContent: finalContent,
      });

      const preview = buildCompactDiffPreview(normalizedOld, normalizedNew, firstMatchLine);

      return {
        success: true,
        output: `File edited successfully: ${targetPath} (${occurrences} replacement${occurrences > 1 ? 's' : ''})\n${preview}`,
        metadata: {
          path: filePath,
          replacements: occurrences,
          firstMatchLine,
          bytes: Buffer.byteLength(finalContent, 'utf-8'),
        },
      };
    } catch (err: any) {
      return {
        success: false,
        output: `Error editing file: ${err.message}`,
        error: String(err),
      };
    }
  },
};
