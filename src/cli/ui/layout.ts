import os from 'os';
import path from 'path';

export function stripAnsi(str: string): string {
  return str.replace(/\x1b\[[0-9;]*[a-zA-Z]/g, '');
}

export function getCharWidth(char: string): number {
  const code = char.codePointAt(0) || 0;
  // Control characters
  if (code < 32 || (code >= 0x7f && code < 0xa0)) {
    return 0;
  }
  // East Asian Wide / Fullwidth characters & Common Emojis
  if (
    (code >= 0x1100 && code <= 0x115f) || // Hangul Jamo
    (code >= 0x2e80 && code <= 0xa4cf) || // CJK Radicals, Kangxi, Ideographs, Yi
    (code >= 0xac00 && code <= 0xd7a3) || // Hangul Syllables
    (code >= 0xf900 && code <= 0xfaff) || // CJK Compatibility Ideographs
    (code >= 0xfe10 && code <= 0xfe19) || // Vertical forms
    (code >= 0xfe30 && code <= 0xfe6f) || // CJK Compatibility Forms
    (code >= 0xff00 && code <= 0xff60) || // Fullwidth Forms
    (code >= 0xffe0 && code <= 0xffe6) || // Fullwidth Symbols
    (code >= 0x1f300 && code <= 0x1f64f) || // Misc Symbols and Pictographs, Emoticons
    (code >= 0x1f680 && code <= 0x1f6ff) || // Transport and Map
    (code >= 0x1f900 && code <= 0x1f9ff) || // Supplemental Symbols and Pictographs
    (code >= 0x20000 && code <= 0x3fffd) // CJK Extensions
  ) {
    return 2;
  }
  return 1;
}

export function getStringWidth(str: string): number {
  const clean = stripAnsi(str);
  let width = 0;
  for (const char of clean) {
    width += getCharWidth(char);
  }
  return width;
}

export function truncateAnsi(str: string, maxVisualWidth: number): string {
  if (maxVisualWidth <= 0) return '';
  const totalVisualWidth = getStringWidth(str);
  if (totalVisualWidth <= maxVisualWidth) return str;

  let currentWidth = 0;
  let result = '';
  let inEscape = false;

  for (let i = 0; i < str.length; i++) {
    if (str[i] === '\x1b') {
      inEscape = true;
      result += str[i];
    } else if (inEscape) {
      result += str[i];
      if (str[i].match(/[a-zA-Z]/)) {
        inEscape = false;
      }
    } else {
      const char = str[i];
      const charWidth = getCharWidth(char);
      if (currentWidth + charWidth <= maxVisualWidth - 1) {
        result += char;
        currentWidth += charWidth;
      } else {
        result += '…';
        currentWidth += 1;
        break;
      }
    }
  }
  return result + '\x1b[0m';
}

export function extractAnsiRange(str: string, startCol: number, endCol: number): string {
  if (startCol >= endCol || !str) return '';
  let curCol = 0;
  let result = '';
  let activeEscapes = '';

  for (let i = 0; i < str.length; i++) {
    if (str[i] === '\x1b') {
      let esc = '';
      while (i < str.length && str[i] !== 'm' && !str[i].match(/[a-zA-Z]/)) {
        esc += str[i];
        i++;
      }
      if (i < str.length) esc += str[i];
      if (esc === '\x1b[0m') {
        activeEscapes = '';
      } else {
        activeEscapes += esc;
      }
      if (curCol >= startCol && curCol < endCol) {
        result += esc;
      }
      continue;
    }

    const char = str[i];
    const charW = getCharWidth(char);

    if (curCol >= endCol) {
      break;
    }

    if (curCol >= startCol) {
      if (result.length === 0 && activeEscapes) {
        result += activeEscapes;
      }
      if (curCol + charW <= endCol) {
        result += char;
      } else {
        result += ' '.repeat(endCol - curCol);
        curCol = endCol;
        break;
      }
    } else if (curCol + charW > startCol) {
      result += ' '.repeat(curCol + charW - startCol);
    }

    curCol += charW;
  }

  return result ? result + '\x1b[0m' : '';
}

export function formatRelativePath(fullPath: string): string {
  const home = os.homedir();
  if (fullPath === home) {
    return '~';
  }
  if (fullPath.startsWith(home + path.sep) || fullPath.startsWith(home + '/')) {
    return '~' + fullPath.slice(home.length);
  }
  return fullPath;
}

function wrapAnsiLine(line: string, maxWidth: number): string[] {
  if (maxWidth <= 0) return [line];
  const totalWidth = getStringWidth(line);
  if (totalWidth <= maxWidth) {
    return [line];
  }

  const result: string[] = [];
  let curLine = '';
  let curWidth = 0;
  let activeEscapes = '';

  for (let i = 0; i < line.length; i++) {
    if (line[i] === '\x1b') {
      let escSeq = '';
      while (i < line.length && line[i] !== 'm' && !line[i].match(/[a-zA-Z]/)) {
        escSeq += line[i];
        i++;
      }
      if (i < line.length) escSeq += line[i];
      curLine += escSeq;
      if (escSeq === '\x1b[0m') {
        activeEscapes = '';
      } else {
        activeEscapes += escSeq;
      }
      continue;
    }

    const char = line[i];
    const charW = getCharWidth(char);

    if (curWidth + charW > maxWidth) {
      result.push(curLine + '\x1b[0m');
      curLine = activeEscapes + char;
      curWidth = charW;
    } else {
      curLine += char;
      curWidth += charW;
    }
  }

  if (curLine.length > 0 && stripAnsi(curLine).length > 0) {
    result.push(curLine);
  }

  return result.length > 0 ? result : [''];
}

export function wrapText(text: string, maxWidth: number): string[] {
  const rawLines = text.split(/\r?\n/);
  const wrapped: string[] = [];
  for (const raw of rawLines) {
    wrapped.push(...wrapAnsiLine(raw, maxWidth));
  }
  return wrapped;
}
