import chalk from 'chalk';
import { SecurityMode, ModelMetadata, ThinkingEffort } from '../../config/types.js';
import { theme, APP_VERSION, QINGMEI_LOGO_LINES } from './theme.js';
import {
  getStringWidth,
  truncateAnsi,
  extractAnsiRange,
  formatRelativePath,
  wrapText,
} from './layout.js';
import { ModalState, renderModalOverlay } from './modals.js';
import { MentionMatchResult, SlashCommandInfo } from './suggestions.js';

export interface ScreenRenderInput {
  mode: SecurityMode;
  model: ModelMetadata;
  cwd: string;
  isWorkspaceTrusted: boolean;
  thinkingEffort: ThinkingEffort;
  contextUsage: string;
  sessionBarText: string;
  history: string[];
  liveLines: string[];
  scrollOffset: number;
  spinner: {
    active: boolean;
    label: string;
    startTime: number;
    frameChar: string;
  };
  activeModal: ModalState | null;
  buffer: string;
  cursorIndex: number;
  selectedIndex: number;
  mentionMatches: MentionMatchResult | null;
  slashMatches: SlashCommandInfo[];
}

export interface ScreenRenderResult {
  clampedScrollOffset: number;
}

export function buildStatusBarFirstLine(input: {
  mode: SecurityMode;
  model: ModelMetadata;
  isWorkspaceTrusted: boolean;
  thinkingEffort: ThinkingEffort;
  contextUsage: string;
}): string {
  const modeBadge = theme.badgeMode(input.mode);
  const modelBadge = theme.badgeModel(input.model.id);
  const contextBadge = theme.badgeContext(input.model);
  const usageBadge = chalk.dim(`[${input.contextUsage}]`);

  const parts = [usageBadge, modeBadge, modelBadge];
  if (contextBadge) parts.push(contextBadge);
  if (input.model.supportsReasoning) {
    parts.push(chalk.magenta(`[${input.thinkingEffort}]`));
  }

  if (!input.isWorkspaceTrusted) {
    parts.push(chalk.redBright.bold('[untrusted]'));
  }

  return parts.join(' ');
}

export function buildPathBarText(cwd: string, maxContentWidth: number): string {
  const relPath = formatRelativePath(cwd);
  let shortPath = relPath;
  const visualLen = getStringWidth(shortPath);
  if (visualLen > maxContentWidth) {
    shortPath = `...${shortPath.slice(-(maxContentWidth - 3))}`;
  }
  return chalk.dim(shortPath);
}

export function renderScreenFrame(state: ScreenRenderInput): ScreenRenderResult {
  if (!process.stdin.isTTY) {
    return { clampedScrollOffset: state.scrollOffset };
  }

  const cols = process.stdout.columns || 80;
  const rows = process.stdout.rows || 24;

  const contentWidth = Math.max(20, cols);
  const totalBoxHeight = Math.max(12, rows - 1);

  const formatRow = (content: string): string => {
    const fittedContent = truncateAnsi(content, contentWidth);
    return fittedContent + '\x1b[K';
  };

  const innerDivider = formatRow(chalk.dim('─'.repeat(contentWidth)));

  // Top Section: Title & Subtitle
  const topLines: string[] = [
    formatRow(chalk.bold.cyanBright(QINGMEI_LOGO_LINES[0]) + '   ' + chalk.bold.whiteBright(APP_VERSION)),
    formatRow(
      chalk.bold.cyanBright(QINGMEI_LOGO_LINES[1]) +
        '   ' +
        chalk.dim('Type your request, @file, !cmd, or slash commands (e.g. /help, /mode, /model, /exit)')
    ),
    formatRow(''),
  ];

  // Bottom Dock: Multiline-aware input prompt
  let inputPrompt: string;
  let visualCursorOffset = 0;

  if (state.buffer.includes('\n')) {
    const lines = state.buffer.split('\n');
    const firstLine = lines[0];
    const totalCount = lines.length;
    inputPrompt = `${chalk.cyan('> ')}${firstLine} ${chalk.cyanBright.dim(`(+${totalCount - 1} lines)`)}`;
    visualCursorOffset = getStringWidth(firstLine);
  } else {
    inputPrompt = `${chalk.cyan('> ')}${state.buffer}`;
    visualCursorOffset = getStringWidth(state.buffer.slice(0, state.cursorIndex));
  }

  const secondStatusLine = state.sessionBarText || buildPathBarText(state.cwd, contentWidth);

  const bottomDockLines: string[] = [
    formatRow(''),
    innerDivider,
    formatRow(inputPrompt),
    innerDivider,
    formatRow(buildStatusBarFirstLine(state)),
    formatRow(secondStatusLine),
  ];

  const usedLines = topLines.length + bottomDockLines.length;
  const viewportHeight = Math.max(0, totalBoxHeight - usedLines);

  // Dynamic lines: live activity lines + live spinner line
  const dynamicLines: string[] = [];
  for (const l of state.liveLines) {
    dynamicLines.push(...wrapText(l, contentWidth));
  }
  if (state.spinner.active) {
    const elapsed = ((Date.now() - state.spinner.startTime) / 1000).toFixed(1);
    const spinnerChar = chalk.cyanBright(state.spinner.frameChar);
    dynamicLines.push(`${spinnerChar} ${chalk.bold.cyan(state.spinner.label)} ${chalk.dim(`(${elapsed}s)`)}`);
  }

  const allHistoryLines = [...state.history, ...dynamicLines];
  const totalHistory = allHistoryLines.length;
  const maxScroll = Math.max(0, totalHistory - viewportHeight);
  let clampedScrollOffset = state.scrollOffset;
  if (clampedScrollOffset > maxScroll) clampedScrollOffset = maxScroll;
  if (clampedScrollOffset < 0) clampedScrollOffset = 0;

  const startIndex = Math.max(0, totalHistory - viewportHeight - clampedScrollOffset);
  const visibleSlice = allHistoryLines.slice(startIndex, startIndex + viewportHeight);

  const middleLines: string[] = [];
  for (const hLine of visibleSlice) {
    middleLines.push(formatRow(hLine));
  }
  while (middleLines.length < viewportHeight) {
    middleLines.push(formatRow(''));
  }

  // Scrollback indicator badge
  if (clampedScrollOffset > 0 && middleLines.length > 0) {
    const scrollBadge = chalk.bgYellow.black.bold(
      ` ▲ Scrolled back ${clampedScrollOffset} lines [${startIndex + 1}-${Math.min(startIndex + viewportHeight, totalHistory)}/${totalHistory}] (Shift+Down to return) `
    );
    middleLines[middleLines.length - 1] = formatRow(scrollBadge);
  }

  // Floating overlay rendering (Modal > @mention > /slash)
  if (state.activeModal) {
    const modalRows = renderModalOverlay(state.activeModal, contentWidth);
    const modalHeight = modalRows.length;
    const startInject = Math.max(0, Math.floor((viewportHeight - modalHeight) / 2));

    for (let i = 0; i < modalHeight && startInject + i < middleLines.length; i++) {
      const modalLine = modalRows[i];
      const modalW = getStringWidth(modalLine);
      const leftSpace = Math.max(0, Math.floor((contentWidth - modalW) / 2));
      const bgLine = middleLines[startInject + i] || '';
      const leftBg = extractAnsiRange(bgLine, 0, leftSpace);
      const leftPad = ' '.repeat(Math.max(0, leftSpace - getStringWidth(leftBg)));
      const rightBg = extractAnsiRange(bgLine, leftSpace + modalW, contentWidth);
      middleLines[startInject + i] = formatRow(`${leftBg}${leftPad}${modalLine}${rightBg}`);
    }
  } else if (state.mentionMatches && state.mentionMatches.matches.length > 0) {
    const matches = state.mentionMatches.matches;
    const maxOverlay = Math.min(matches.length, 5);
    const overlayRows: string[] = [];

    for (let i = 0; i < maxOverlay; i++) {
      const file = matches[i];
      const isSelected = i === state.selectedIndex;
      overlayRows.push(
        isSelected ? chalk.bgCyan.black.bold(` > @${file} `) : chalk.dim(`   @${file} `)
      );
    }

    const injectStart = Math.max(0, middleLines.length - overlayRows.length);
    for (let i = 0; i < overlayRows.length; i++) {
      middleLines[injectStart + i] = formatRow(overlayRows[i]);
    }
  } else if (state.slashMatches.length > 0) {
    const maxOverlay = Math.min(state.slashMatches.length, 5);
    const overlayRows: string[] = [];

    for (let i = 0; i < maxOverlay; i++) {
      const cmd = state.slashMatches[i];
      const isSelected = i === state.selectedIndex;
      overlayRows.push(
        isSelected
          ? chalk.bgCyan.black.bold(` > ${cmd.command} `) + chalk.cyanBright(` - ${cmd.description}`)
          : chalk.cyan(`   ${cmd.command}`) + chalk.dim(` - ${cmd.description}`)
      );
    }

    const injectStart = Math.max(0, middleLines.length - overlayRows.length);
    for (let i = 0; i < overlayRows.length; i++) {
      middleLines[injectStart + i] = formatRow(overlayRows[i]);
    }
  }

  // Atomic full-screen draw with \x1b[J to erase any residual rows below
  const allScreenRows = [...topLines, ...middleLines, ...bottomDockLines];
  const outputBuffer = '\x1b[?25l\x1b[H' + allScreenRows.join('\n') + '\n\x1b[J';
  process.stdout.write(outputBuffer);

  // Reposition cursor in input box
  const cursorRow = topLines.length + viewportHeight + 3;
  const cursorCol = 1 + 2 + visualCursorOffset;
  process.stdout.write(`\x1b[${cursorRow};${cursorCol}H\x1b[?25h`);

  return { clampedScrollOffset };
}
