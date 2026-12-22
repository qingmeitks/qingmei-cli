import readline from 'readline';
import chalk from 'chalk';
import { SecurityMode, ModelMetadata, ThinkingEffort } from '../../config/types.js';
import {
  stripAnsi,
  getCharWidth,
  getStringWidth,
  truncateAnsi,
  extractAnsiRange,
  wrapText,
} from './layout.js';
import {
  SlashCommandInfo,
  MentionMatchResult,
  SLASH_COMMANDS,
  getMatchingSlashCommands,
  scanWorkspaceFiles,
  findMentionMatches,
} from './suggestions.js';
import {
  ModalOption,
  ModalState,
  renderModalOverlay,
  runSelectModal,
  runMultiselectModal,
  runConfirmModal,
  runDiffConfirmModal,
  runTextModal,
} from './modals.js';
import { DiffLine } from '../../core/diff.js';
import { renderScreenFrame } from './viewport_renderer.js';

// Re-export modular UI utilities & types for backward compatibility
export {
  SLASH_COMMANDS,
  scanWorkspaceFiles,
  stripAnsi,
  getCharWidth,
  getStringWidth,
  truncateAnsi,
  extractAnsiRange,
  wrapText,
};
export type { SlashCommandInfo, MentionMatchResult, ModalOption, ModalState };

export interface TuiPromptOptions {
  mode: SecurityMode;
  model: ModelMetadata;
  cwd: string;
  isWorkspaceTrusted?: boolean;
  thinkingEffort?: ThinkingEffort;
  contextUsage?: string;
  sessionBarText?: string;
}

export class TuiPrompt {
  private mode: SecurityMode;
  private model: ModelMetadata;
  private cwd: string;
  private isWorkspaceTrusted: boolean = true;
  private thinkingEffort: ThinkingEffort = 'medium';
  private contextUsage: string = '0/1M (<0.1%)';
  private sessionBarText: string = '';
  private history: string[] = [];
  private liveLines: string[] = [];
  private inputHistory: string[] = [];
  private scrollOffset: number = 0;

  // Workspace files cache for @mention completion
  private cachedFiles: string[] = [];
  private lastScanTime: number = 0;

  // Live Activity Spinner state
  private spinnerActive: boolean = false;
  private spinnerLabel: string = '';
  private spinnerStartTime: number = 0;
  private spinnerTimer: NodeJS.Timeout | null = null;
  private spinnerIndex: number = 0;
  private spinnerFrames: string[] = ['-', '\\', '|', '/'];

  // Native Centered Modal State
  private activeModal: ModalState | null = null;

  constructor(options: TuiPromptOptions) {
    this.mode = options.mode;
    this.model = options.model;
    this.cwd = options.cwd;
    this.isWorkspaceTrusted = options.isWorkspaceTrusted !== false;
    this.thinkingEffort = options.thinkingEffort || 'medium';
    this.contextUsage = options.contextUsage || '0/1M (<0.1%)';
    this.sessionBarText = options.sessionBarText || '';
  }

  getWorkspaceFiles(): string[] {
    const now = Date.now();
    if (now - this.lastScanTime > 5000 || this.cachedFiles.length === 0) {
      this.cachedFiles = scanWorkspaceFiles(this.cwd);
      this.lastScanTime = now;
    }
    return this.cachedFiles;
  }

  getMentionMatches(buffer: string, cursorIndex: number): MentionMatchResult | null {
    return findMentionMatches(buffer, cursorIndex, this.getWorkspaceFiles());
  }

  getMatchingCommands(input: string): SlashCommandInfo[] {
    return getMatchingSlashCommands(input);
  }

  startSpinner(label: string = 'Thinking...'): void {
    if (this.spinnerActive) return;
    this.spinnerActive = true;
    this.spinnerLabel = label;
    this.spinnerStartTime = Date.now();
    this.spinnerIndex = 0;

    this.spinnerTimer = setInterval(() => {
      this.spinnerIndex = (this.spinnerIndex + 1) % this.spinnerFrames.length;
      this.renderBox('', 0, 0);
    }, 100);
  }

  updateSpinner(label: string): void {
    this.spinnerLabel = label;
  }

  stopSpinner(): void {
    if (!this.spinnerActive) return;
    this.spinnerActive = false;
    if (this.spinnerTimer) {
      clearInterval(this.spinnerTimer);
      this.spinnerTimer = null;
    }
  }

  updateState(
    mode?: SecurityMode,
    model?: ModelMetadata,
    isWorkspaceTrusted?: boolean,
    thinkingEffort?: ThinkingEffort,
    contextUsage?: string,
    sessionBarText?: string
  ): void {
    if (mode) this.mode = mode;
    if (model) this.model = model;
    if (isWorkspaceTrusted !== undefined) this.isWorkspaceTrusted = isWorkspaceTrusted;
    if (thinkingEffort) this.thinkingEffort = thinkingEffort;
    if (contextUsage) this.contextUsage = contextUsage;
    if (sessionBarText !== undefined) this.sessionBarText = sessionBarText;
  }

  addHistory(text: string | string[]): void {
    const cols = process.stdout.columns || 80;
    const contentWidth = Math.max(20, cols);

    if (Array.isArray(text)) {
      for (const t of text) {
        this.history.push(...wrapText(t, contentWidth));
      }
    } else {
      this.history.push(...wrapText(text, contentWidth));
    }
    this.scrollOffset = 0;
  }

  setLiveLines(lines: string | string[]): void {
    this.liveLines = Array.isArray(lines) ? lines : [lines];
    this.scrollOffset = 0;
    this.renderBox('', 0, 0);
  }

  clearLiveLines(): void {
    this.liveLines = [];
    this.renderBox('', 0, 0);
  }

  commitLiveLines(): void {
    if (this.liveLines.length > 0) {
      this.addHistory(this.liveLines);
      this.liveLines = [];
      this.renderBox('', 0, 0);
    }
  }

  clearHistory(): void {
    this.history = [];
    this.liveLines = [];
    this.scrollOffset = 0;
  }

  getHistory(): string[] {
    return this.history;
  }

  getInputHistory(): string[] {
    return [...this.inputHistory];
  }

  addInputHistory(cmd: string): void {
    if (cmd && (this.inputHistory.length === 0 || this.inputHistory[this.inputHistory.length - 1] !== cmd)) {
      this.inputHistory.push(cmd);
    }
  }

  clearInputHistory(): void {
    this.inputHistory = [];
  }

  renderModalOverlay(contentWidth: number): string[] {
    return renderModalOverlay(this.activeModal, contentWidth);
  }

  renderBox(buffer: string = '', cursorIndex: number = 0, selectedIndex: number = 0): void {
    const mentionMatches = this.activeModal ? null : this.getMentionMatches(buffer, cursorIndex);
    const slashMatches =
      !this.activeModal && (!mentionMatches || mentionMatches.matches.length === 0) && buffer.startsWith('/') && !buffer.includes(' ')
        ? this.getMatchingCommands(buffer)
        : [];

    const { clampedScrollOffset } = renderScreenFrame({
      mode: this.mode,
      model: this.model,
      cwd: this.cwd,
      isWorkspaceTrusted: this.isWorkspaceTrusted,
      thinkingEffort: this.thinkingEffort,
      contextUsage: this.contextUsage,
      sessionBarText: this.sessionBarText,
      history: this.history,
      liveLines: this.liveLines,
      scrollOffset: this.scrollOffset,
      spinner: {
        active: this.spinnerActive,
        label: this.spinnerLabel,
        startTime: this.spinnerStartTime,
        frameChar: this.spinnerFrames[this.spinnerIndex],
      },
      activeModal: this.activeModal,
      buffer,
      cursorIndex,
      selectedIndex,
      mentionMatches,
      slashMatches,
    });

    this.scrollOffset = clampedScrollOffset;
  }

  private getModalHost() {
    return {
      setModal: (modal: ModalState | null) => {
        this.activeModal = modal;
      },
      render: () => {
        this.renderBox('', 0, 0);
      },
    };
  }

  async selectModal(options: {
    title: string;
    options: ModalOption[];
    initialValue?: string;
  }): Promise<string | null> {
    return runSelectModal(options, this.getModalHost());
  }

  async multiselectModal(options: {
    title: string;
    options: ModalOption[];
    initialValues?: string[];
  }): Promise<string[] | null> {
    return runMultiselectModal(options, this.getModalHost());
  }

  async confirmModal(options: {
    title: string;
    message: string;
    initialValue?: boolean;
  }): Promise<boolean> {
    return runConfirmModal(options, this.getModalHost());
  }

  async diffConfirmModal(options: {
    title: string;
    summary: string;
    diffLines: DiffLine[];
    initialValue?: boolean;
  }): Promise<boolean> {
    return runDiffConfirmModal(options, this.getModalHost());
  }

  async textModal(options: {
    title: string;
    placeholder?: string;
    isPassword?: boolean;
    initialValue?: string;
  }): Promise<string | null> {
    return runTextModal(options, this.getModalHost());
  }

  async readLine(callbacks?: { onEmptyTab?: () => void }): Promise<string> {
    if (!process.stdin.isTTY) {
      return new Promise((resolve) => {
        const rl = readline.createInterface({
          input: process.stdin,
          output: process.stdout,
        });
        rl.question('> ', (ans) => {
          rl.close();
          resolve(ans.trim());
        });
      });
    }

    return new Promise((resolve) => {
      let buffer = '';
      let cursorIndex = 0;
      let selectedIndex = 0;
      let historyIndex = -1;
      let savedInputBuffer = '';

      const render = () => {
        this.renderBox(buffer, cursorIndex, selectedIndex);
      };

      readline.emitKeypressEvents(process.stdin);
      if (process.stdin.isTTY) {
        process.stdin.setRawMode(true);
      }
      process.stdin.resume();

      // Enable Bracketed Paste Mode
      process.stdout.write('\x1b[?2004h');

      const onResize = () => {
        process.stdout.write('\x1b[2J\x1b[3J\x1b[H');
        render();
      };
      process.stdout.on('resize', onResize);

      let isBracketedPasting = false;

      const onRawData = (data: Buffer) => {
        const str = data.toString();
        if (str.includes('\x1b[200~')) isBracketedPasting = true;
        if (str.includes('\x1b[201~')) isBracketedPasting = false;
      };
      process.stdin.on('data', onRawData);

      render();

      const onKeypress = (str: string | undefined, key: readline.Key) => {
        if (!key) return;
        if (
          key.sequence === '\x1b[200~' ||
          key.sequence === '\x1b[201~' ||
          str === '\x1b[200~' ||
          str === '\x1b[201~'
        ) {
          return;
        }

        // Ignore mouse reporting escape sequences or terminal status responses
        if (
          key.sequence?.startsWith('\x1b[<') ||
          key.sequence?.includes('<') ||
          str?.startsWith('\x1b[<') ||
          str?.includes('<') ||
          (str && !isBracketedPasting && /^[0-9;]+[Mm]$/.test(str))
        ) {
          return;
        }

        if (key.ctrl && key.name === 'c') {
          if (buffer.length > 0) {
            buffer = '';
            cursorIndex = 0;
            selectedIndex = 0;
            historyIndex = -1;
            render();
            return;
          }
          this.addHistory(chalk.dim('(To exit, use /exit)'));
          render();
          return;
        }

        if (key.ctrl && key.name === 'd') {
          this.addHistory(chalk.dim('(To exit, use /exit)'));
          render();
          return;
        }

        if (key.name === 'escape') {
          if (buffer.length > 0) {
            buffer = '';
            cursorIndex = 0;
            selectedIndex = 0;
            historyIndex = -1;
            render();
          } else if (this.scrollOffset > 0) {
            this.scrollOffset = 0;
            render();
          }
          return;
        }

        const totalHistory = this.history.length + this.liveLines.length;
        const maxScroll = Math.max(0, totalHistory - 3);

        // Shift+Up: scroll up history viewport
        const isShiftUp = (key.name === 'up' && key.shift) || key.sequence === '\x1b[1;2A';
        if (isShiftUp) {
          this.scrollOffset = Math.min(maxScroll, this.scrollOffset + 3);
          render();
          return;
        }

        // Shift+Down: scroll down history viewport
        const isShiftDown = (key.name === 'down' && key.shift) || key.sequence === '\x1b[1;2B';
        if (isShiftDown) {
          this.scrollOffset = Math.max(0, this.scrollOffset - 3);
          render();
          return;
        }

        if (key.name === 'up') {
          if (historyIndex === -1 && buffer.startsWith('/') && !buffer.includes(' ')) {
            const matches = this.getMatchingCommands(buffer);
            if (matches.length > 1) {
              selectedIndex = (selectedIndex - 1 + matches.length) % matches.length;
              render();
              return;
            }
          }

          const mentionData = this.getMentionMatches(buffer, cursorIndex);
          if (historyIndex === -1 && mentionData && mentionData.matches.length > 1) {
            selectedIndex = (selectedIndex - 1 + mentionData.matches.length) % mentionData.matches.length;
            render();
            return;
          }

          if (this.inputHistory.length > 0) {
            if (historyIndex === -1) {
              savedInputBuffer = buffer;
              historyIndex = this.inputHistory.length - 1;
            } else if (historyIndex > 0) {
              historyIndex--;
            }
            buffer = this.inputHistory[historyIndex];
            cursorIndex = buffer.length;
            selectedIndex = 0;
            render();
            return;
          }
          return;
        }

        if (key.name === 'down') {
          if (historyIndex === -1 && buffer.startsWith('/') && !buffer.includes(' ')) {
            const matches = this.getMatchingCommands(buffer);
            if (matches.length > 1) {
              selectedIndex = (selectedIndex + 1) % matches.length;
              render();
              return;
            }
          }

          const mentionData = this.getMentionMatches(buffer, cursorIndex);
          if (historyIndex === -1 && mentionData && mentionData.matches.length > 1) {
            selectedIndex = (selectedIndex + 1) % mentionData.matches.length;
            render();
            return;
          }

          if (historyIndex !== -1) {
            if (historyIndex < this.inputHistory.length - 1) {
              historyIndex++;
              buffer = this.inputHistory[historyIndex];
              cursorIndex = buffer.length;
            } else {
              historyIndex = -1;
              buffer = savedInputBuffer;
              cursorIndex = buffer.length;
            }
            selectedIndex = 0;
            render();
            return;
          }
          return;
        }

        if (key.name === 'return' || key.name === 'enter') {
          if (isBracketedPasting) {
            buffer = buffer.slice(0, cursorIndex) + '\n' + buffer.slice(cursorIndex);
            cursorIndex++;
            selectedIndex = 0;
            historyIndex = -1;
            render();
            return;
          }

          const mentionData = this.getMentionMatches(buffer, cursorIndex);
          if (mentionData && mentionData.matches.length > 0) {
            const chosenFile = mentionData.matches[selectedIndex] || mentionData.matches[0];
            const before = buffer.slice(0, mentionData.startIndex);
            const after = buffer.slice(cursorIndex);
            buffer = `${before}@${chosenFile} ${after}`;
            cursorIndex = (before + '@' + chosenFile + ' ').length;
            selectedIndex = 0;
            render();
            return;
          }

          let chosen = buffer.trim();
          if (buffer.startsWith('/')) {
            const matches = this.getMatchingCommands(buffer);
            if (matches.length > 0 && !buffer.includes(' ')) {
              chosen = matches[selectedIndex]?.command || buffer.trim();
            }
          }

          if (chosen) {
            this.addInputHistory(chosen);
          }

          cleanup();
          resolve(chosen);
          return;
        }

        // Tab Autocomplete or Empty-Tab Switch
        if (key.name === 'tab') {
          if (buffer.length === 0) {
            if (callbacks?.onEmptyTab) {
              callbacks.onEmptyTab();
              render();
              return;
            }
          }

          const mentionData = this.getMentionMatches(buffer, cursorIndex);
          if (mentionData && mentionData.matches.length > 0) {
            const chosenFile = mentionData.matches[selectedIndex] || mentionData.matches[0];
            const before = buffer.slice(0, mentionData.startIndex);
            const after = buffer.slice(cursorIndex);
            buffer = `${before}@${chosenFile} ${after}`;
            cursorIndex = (before + '@' + chosenFile + ' ').length;
            selectedIndex = 0;
            render();
            return;
          }

          if (buffer.startsWith('/')) {
            const matches = this.getMatchingCommands(buffer);
            if (matches.length > 0) {
              const selectedCmd = matches[selectedIndex]?.command || matches[0].command;
              buffer = selectedCmd + ' ';
              cursorIndex = buffer.length;
              selectedIndex = 0;
              render();
            }
          }
          return;
        }

        if (key.name === 'backspace') {
          if (cursorIndex > 0) {
            buffer = buffer.slice(0, cursorIndex - 1) + buffer.slice(cursorIndex);
            cursorIndex--;
            selectedIndex = 0;
            historyIndex = -1;
            this.scrollOffset = 0;
            render();
          }
          return;
        }

        if (key.name === 'left') {
          if (cursorIndex > 0) {
            cursorIndex--;
            render();
          }
          return;
        }
        if (key.name === 'right') {
          if (cursorIndex < buffer.length) {
            cursorIndex++;
            render();
          }
          return;
        }

        if (str && !key.ctrl && !key.meta && !str.startsWith('\x1b') && !str.includes('\x1b')) {
          if (
            !isBracketedPasting &&
            (/^[0-9;]+[Mm]$/.test(str) || (str.length > 2 && str.includes(';') && /[A-Za-z]$/.test(str)))
          ) {
            return;
          }
          buffer = buffer.slice(0, cursorIndex) + str + buffer.slice(cursorIndex);
          cursorIndex += str.length;
          selectedIndex = 0;
          historyIndex = -1;
          this.scrollOffset = 0;
          render();
        }
      };

      const cleanup = () => {
        process.stdout.write('\x1b[?2004l');
        process.stdin.removeListener('keypress', onKeypress);
        process.stdin.removeListener('data', onRawData);
        process.stdout.removeListener('resize', onResize);
        if (process.stdin.isTTY) {
          process.stdin.setRawMode(false);
        }
        process.stdin.resume();
      };

      process.stdin.on('keypress', onKeypress);
    });
  }
}
