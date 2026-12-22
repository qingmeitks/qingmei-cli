import fs from 'fs';
import path from 'path';

export interface DiffLine {
  type: 'header' | 'add' | 'del' | 'context' | 'info';
  text: string;
}

export interface DiffPreview {
  title: string;
  summary: string;
  lines: DiffLine[];
}

const MAX_PREVIEW_DIFF_LINES = 80;

/**
 * Build structured diff preview lines for an edit_file operation.
 */
export function buildEditDiffPreview(
  targetPath: string,
  oldText: string,
  newText: string,
  workingDirectory: string,
  replaceAll = false
): DiffPreview {
  const absPath = path.isAbsolute(targetPath)
    ? targetPath
    : path.resolve(workingDirectory, targetPath);

  const normOld = oldText.replace(/\r\n/g, '\n');
  const normNew = newText.replace(/\r\n/g, '\n');
  const oldLines = normOld.split('\n');
  const newLines = normNew.split('\n');

  let firstMatchLine = 1;
  let beforeContext: string[] = [];
  let afterContext: string[] = [];
  let matchCount = 1;

  try {
    if (fs.existsSync(absPath) && fs.statSync(absPath).isFile()) {
      const content = fs.readFileSync(absPath, 'utf-8').replace(/\r\n/g, '\n');
      const idx = content.indexOf(normOld);
      if (idx >= 0) {
        const prefix = content.slice(0, idx);
        const prefixLines = prefix.split('\n');
        firstMatchLine = prefixLines.length;

        // Gather up to 2 context lines before & after
        const allLines = content.split('\n');
        const startIdx = firstMatchLine - 1;
        beforeContext = allLines.slice(Math.max(0, startIdx - 2), startIdx);
        const endIdx = startIdx + oldLines.length;
        afterContext = allLines.slice(endIdx, Math.min(allLines.length, endIdx + 2));

        // Count total occurrences
        let count = 0;
        let pos = 0;
        while (normOld.length > 0) {
          const found = content.indexOf(normOld, pos);
          if (found === -1) break;
          count++;
          pos = found + normOld.length;
        }
        if (count > 0) matchCount = count;
      }
    }
  } catch {
    // Fallback to context-free diff
  }

  const lines: DiffLine[] = [];
  const occNote = replaceAll && matchCount > 1 ? ` (${matchCount} occurrences)` : '';
  lines.push({
    type: 'header',
    text: `@@ line ${firstMatchLine} @@ (-${oldLines.length} / +${newLines.length} lines)${occNote}`,
  });

  for (const ctx of beforeContext) {
    lines.push({ type: 'context', text: `  ${ctx}` });
  }
  for (const l of oldLines) {
    lines.push({ type: 'del', text: `- ${l}` });
  }
  for (const l of newLines) {
    lines.push({ type: 'add', text: `+ ${l}` });
  }
  for (const ctx of afterContext) {
    lines.push({ type: 'context', text: `  ${ctx}` });
  }

  const capped = capDiffLines(lines);

  return {
    title: `Confirm File Edit: ${targetPath}`,
    summary: `Edit "${targetPath}" (-${oldLines.length}/+${newLines.length} lines${occNote})`,
    lines: capped,
  };
}

/**
 * Build structured diff preview lines for a write_file operation (new file or overwrite).
 */
export function buildWriteDiffPreview(
  targetPath: string,
  newContent: string,
  workingDirectory: string
): DiffPreview {
  const absPath = path.isAbsolute(targetPath)
    ? targetPath
    : path.resolve(workingDirectory, targetPath);

  const normNew = newContent.replace(/\r\n/g, '\n');
  const newLines = normNew.split('\n');
  const newBytes = Buffer.byteLength(newContent, 'utf-8');

  let existingContent: string | null = null;
  try {
    if (fs.existsSync(absPath) && fs.statSync(absPath).isFile()) {
      existingContent = fs.readFileSync(absPath, 'utf-8').replace(/\r\n/g, '\n');
    }
  } catch {
    existingContent = null;
  }

  if (existingContent === null) {
    const lines: DiffLine[] = [
      { type: 'header', text: `@@ new file @@ (+${newLines.length} lines, ${newBytes} bytes)` },
      ...newLines.map((l): DiffLine => ({ type: 'add', text: `+ ${l}` })),
    ];
    return {
      title: `Confirm New File: ${targetPath}`,
      summary: `Create "${targetPath}" (+${newLines.length} lines, ${newBytes} bytes)`,
      lines: capDiffLines(lines),
    };
  }

  const oldLines = existingContent.split('\n');

  // Trim shared prefix and suffix to focus the preview on the changed region
  let prefixLen = 0;
  const minLen = Math.min(oldLines.length, newLines.length);
  while (prefixLen < minLen && oldLines[prefixLen] === newLines[prefixLen]) {
    prefixLen++;
  }

  let suffixLen = 0;
  while (
    suffixLen < minLen - prefixLen &&
    oldLines[oldLines.length - 1 - suffixLen] === newLines[newLines.length - 1 - suffixLen]
  ) {
    suffixLen++;
  }

  const removedSlice = oldLines.slice(prefixLen, oldLines.length - suffixLen);
  const addedSlice = newLines.slice(prefixLen, newLines.length - suffixLen);
  const startLine = prefixLen + 1;

  const lines: DiffLine[] = [
    {
      type: 'header',
      text: `@@ line ${startLine} @@ (-${removedSlice.length} / +${addedSlice.length} lines, ${newBytes} bytes)`,
    },
  ];

  if (prefixLen > 0) {
    lines.push({ type: 'context', text: `  ${oldLines[prefixLen - 1]}` });
  }
  for (const l of removedSlice) {
    lines.push({ type: 'del', text: `- ${l}` });
  }
  for (const l of addedSlice) {
    lines.push({ type: 'add', text: `+ ${l}` });
  }
  if (suffixLen > 0) {
    lines.push({ type: 'context', text: `  ${oldLines[oldLines.length - suffixLen]}` });
  }

  return {
    title: `Confirm File Overwrite: ${targetPath}`,
    summary: `Overwrite "${targetPath}" (-${removedSlice.length}/+${addedSlice.length} lines, ${newBytes} bytes)`,
    lines: capDiffLines(lines),
  };
}

function capDiffLines(lines: DiffLine[]): DiffLine[] {
  if (lines.length <= MAX_PREVIEW_DIFF_LINES) {
    return lines;
  }
  const omitted = lines.length - MAX_PREVIEW_DIFF_LINES;
  return [
    ...lines.slice(0, MAX_PREVIEW_DIFF_LINES),
    { type: 'info', text: `... (${omitted} more lines omitted from preview)` },
  ];
}
