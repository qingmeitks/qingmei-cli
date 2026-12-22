import readline from 'readline';
import chalk from 'chalk';
import { getStringWidth, truncateAnsi } from './layout.js';
import { DiffLine } from '../../core/diff.js';

export interface ModalOption {
  value: string;
  label: string;
  hint?: string;
}

export type ModalState =
  | {
      type: 'select';
      title: string;
      options: ModalOption[];
      selectedIndex: number;
    }
  | {
      type: 'multiselect';
      title: string;
      options: ModalOption[];
      selectedIndex: number;
      selectedValues: Set<string>;
    }
  | {
      type: 'confirm';
      title: string;
      message: string;
      selectedIndex: number; // 0: Yes, 1: No
    }
  | {
      type: 'diff_confirm';
      title: string;
      summary: string;
      diffLines: DiffLine[];
      scrollOffset: number;
      selectedIndex: number; // 0: Yes (Apply), 1: No (Reject)
    }
  | {
      type: 'text';
      title: string;
      placeholder?: string;
      isPassword?: boolean;
      buffer: string;
      cursorIndex: number;
    };

export interface ModalHostCallbacks {
  setModal: (modal: ModalState | null) => void;
  render: () => void;
}

function renderModalFrame(
  styledTitle: string,
  modalWidth: number,
  bodyLines: string[]
): string[] {
  const modalInner = Math.max(10, modalWidth - 2);
  const modalRow = (text: string) => {
    const fitted = truncateAnsi(text, modalInner - 4);
    const vLen = getStringWidth(fitted);
    const pad = Math.max(0, modalInner - 4 - vLen);
    return `${chalk.cyan('│')}  ${fitted}${' '.repeat(pad)}  ${chalk.cyan('│')}`;
  };

  const titleText = ` ${styledTitle} `;
  const titleLen = getStringWidth(titleText);
  const topDashTotal = Math.max(0, modalInner - titleLen);
  const topDashLeft = 2;
  const topDashRight = Math.max(0, topDashTotal - topDashLeft);

  const topBorder = `${chalk.cyan('┌')}${chalk.cyan('─'.repeat(topDashLeft))}${titleText}${chalk.cyan('─'.repeat(topDashRight))}${chalk.cyan('┐')}`;
  const bottomBorder = `${chalk.cyan('└')}${chalk.cyan('─'.repeat(modalInner))}${chalk.cyan('┘')}`;

  return [topBorder, ...bodyLines.map(modalRow), bottomBorder];
}

export function renderModalOverlay(modal: ModalState | null, contentWidth: number): string[] {
  if (!modal) return [];

  if (modal.type === 'select') {
    const { title, options, selectedIndex } = modal;
    const modalWidth = Math.min(contentWidth - 4, 64);
    const body: string[] = [''];

    const maxDisplay = Math.min(options.length, 8);
    let startIndex = 0;
    if (selectedIndex >= maxDisplay) {
      startIndex = selectedIndex - maxDisplay + 1;
    }
    const visibleOpts = options.slice(startIndex, startIndex + maxDisplay);

    for (let i = 0; i < visibleOpts.length; i++) {
      const actualIdx = startIndex + i;
      const opt = visibleOpts[i];
      const isSelected = actualIdx === selectedIndex;
      const hintStr = opt.hint ? chalk.dim(` (${opt.hint})`) : '';

      if (isSelected) {
        body.push(`  ${chalk.cyanBright('>')} ${chalk.bold.cyanBright(opt.label)}${hintStr}`);
      } else {
        body.push(`    ${chalk.white(opt.label)}${hintStr}`);
      }
    }

    body.push('');
    body.push(chalk.dim('(Up/Down Select, Enter Confirm, Esc Cancel)'));
    return renderModalFrame(chalk.bold.cyanBright(title), modalWidth, body);
  }

  if (modal.type === 'multiselect') {
    const { title, options, selectedIndex, selectedValues } = modal;
    const modalWidth = Math.min(contentWidth - 4, 72);
    const body: string[] = [''];

    const maxDisplay = Math.min(options.length, 8);
    let startIndex = 0;
    if (selectedIndex >= maxDisplay) {
      startIndex = selectedIndex - maxDisplay + 1;
    }
    const visibleOpts = options.slice(startIndex, startIndex + maxDisplay);

    for (let i = 0; i < visibleOpts.length; i++) {
      const actualIdx = startIndex + i;
      const opt = visibleOpts[i];
      const isCursor = actualIdx === selectedIndex;
      const isChecked = selectedValues.has(opt.value);
      const checkMark = isChecked ? chalk.greenBright.bold('[x]') : chalk.dim('[ ]');
      const hintStr = opt.hint ? chalk.dim(` (${opt.hint})`) : '';

      if (isCursor) {
        body.push(`  ${chalk.cyanBright('>')} ${checkMark} ${chalk.bold.cyanBright(opt.label)}${hintStr}`);
      } else {
        body.push(`    ${checkMark} ${chalk.white(opt.label)}${hintStr}`);
      }
    }

    body.push('');
    const countStr = chalk.cyan(`(${selectedValues.size}/${options.length} selected)`);
    body.push(`${countStr} ${chalk.dim("Space toggle, 'a' all, Enter confirm, Esc cancel")}`);
    return renderModalFrame(chalk.bold.cyanBright(title), modalWidth, body);
  }

  if (modal.type === 'confirm') {
    const { title, message, selectedIndex } = modal;
    const modalWidth = Math.min(contentWidth - 4, Math.max(52, getStringWidth(message) + 12));
    const yesBtn = selectedIndex === 0 ? chalk.bgCyan.black.bold('  [ Yes ]  ') : chalk.dim('  [ Yes ]  ');
    const noBtn = selectedIndex === 1 ? chalk.bgRed.white.bold('  [ No ]  ') : chalk.dim('  [ No ]  ');

    const body = [
      '',
      chalk.whiteBright(message),
      '',
      `    ${yesBtn}      ${noBtn}`,
      '',
      chalk.dim('(Left/Right or Tab toggle, Enter Confirm, Esc Cancel)'),
    ];
    return renderModalFrame(chalk.bold.yellowBright(title), modalWidth, body);
  }

  if (modal.type === 'diff_confirm') {
    const { title, summary, diffLines, scrollOffset, selectedIndex } = modal;
    const modalWidth = Math.min(contentWidth - 4, 88);
    const maxVisibleDiff = 12;
    const total = diffLines.length;
    const maxScroll = Math.max(0, total - maxVisibleDiff);
    const clampedOffset = Math.max(0, Math.min(scrollOffset, maxScroll));
    const visible = diffLines.slice(clampedOffset, clampedOffset + maxVisibleDiff);

    const styleDiffLine = (line: DiffLine): string => {
      if (line.type === 'header') return chalk.cyanBright(line.text);
      if (line.type === 'add') return chalk.green(line.text);
      if (line.type === 'del') return chalk.red(line.text);
      if (line.type === 'info') return chalk.yellow.dim(line.text);
      return chalk.dim(line.text);
    };

    const body: string[] = ['', chalk.whiteBright(summary), ''];
    for (const dl of visible) {
      body.push(styleDiffLine(dl));
    }

    if (total > maxVisibleDiff) {
      const endLine = Math.min(total, clampedOffset + maxVisibleDiff);
      body.push(chalk.dim(`[lines ${clampedOffset + 1}-${endLine}/${total} — Up/Down to scroll]`));
    }

    body.push('');
    const yesBtn =
      selectedIndex === 0
        ? chalk.bgCyan.black.bold('  [ Yes (Apply) ]  ')
        : chalk.dim('  [ Yes (Apply) ]  ');
    const noBtn =
      selectedIndex === 1
        ? chalk.bgRed.white.bold('  [ No (Reject) ]  ')
        : chalk.dim('  [ No (Reject) ]  ');
    body.push(`    ${yesBtn}      ${noBtn}`);
    body.push('');
    body.push(chalk.dim('(Up/Down Scroll, Left/Right Toggle, y/n or Enter Confirm, Esc Reject)'));

    return renderModalFrame(chalk.bold.yellowBright(title), modalWidth, body);
  }

  if (modal.type === 'text') {
    const { title, placeholder, isPassword, buffer } = modal;
    const modalWidth = Math.min(contentWidth - 4, 60);
    const displayVal = isPassword ? '•'.repeat(buffer.length) : buffer;
    const shownVal = displayVal.length > 0 ? displayVal : placeholder ? chalk.dim(placeholder) : '';

    const body = [
      '',
      `${chalk.cyan('> ')}${shownVal}`,
      '',
      chalk.dim('(Enter Confirm, Esc Cancel)'),
    ];
    return renderModalFrame(chalk.bold.whiteBright(title), modalWidth, body);
  }

  return [];
}

function enableModalKeypressMode(): void {
  readline.emitKeypressEvents(process.stdin);
  if (process.stdin.isTTY) {
    process.stdin.setRawMode(true);
  }
  process.stdin.resume();
}

export async function runSelectModal(
  options: {
    title: string;
    options: ModalOption[];
    initialValue?: string;
  },
  host: ModalHostCallbacks
): Promise<string | null> {
  if (!process.stdin.isTTY || options.options.length === 0) {
    return options.options[0]?.value || null;
  }

  return new Promise((resolve) => {
    let selectedIndex = 0;
    if (options.initialValue) {
      const found = options.options.findIndex((o) => o.value === options.initialValue);
      if (found >= 0) selectedIndex = found;
    }

    const update = () => {
      host.setModal({
        type: 'select',
        title: options.title,
        options: options.options,
        selectedIndex,
      });
      host.render();
    };

    enableModalKeypressMode();
    update();

    const cleanup = () => {
      process.stdin.removeListener('keypress', onKeypress);
    };

    const onKeypress = (_str: string | undefined, key: readline.Key) => {
      if (!key) return;

      if (key.name === 'up') {
        selectedIndex = (selectedIndex - 1 + options.options.length) % options.options.length;
        update();
        return;
      }

      if (key.name === 'down') {
        selectedIndex = (selectedIndex + 1) % options.options.length;
        update();
        return;
      }

      if (key.name === 'return') {
        cleanup();
        host.setModal(null);
        host.render();
        resolve(options.options[selectedIndex]?.value || null);
        return;
      }

      if (key.name === 'escape' || (key.ctrl && key.name === 'c')) {
        cleanup();
        host.setModal(null);
        host.render();
        resolve(null);
      }
    };

    process.stdin.on('keypress', onKeypress);
  });
}

export async function runMultiselectModal(
  options: {
    title: string;
    options: ModalOption[];
    initialValues?: string[];
  },
  host: ModalHostCallbacks
): Promise<string[] | null> {
  if (!process.stdin.isTTY || options.options.length === 0) {
    return options.initialValues || [];
  }

  return new Promise((resolve) => {
    let selectedIndex = 0;
    const selectedValues = new Set<string>(options.initialValues || []);

    const update = () => {
      host.setModal({
        type: 'multiselect',
        title: options.title,
        options: options.options,
        selectedIndex,
        selectedValues,
      });
      host.render();
    };

    enableModalKeypressMode();
    update();

    const cleanup = () => {
      process.stdin.removeListener('keypress', onKeypress);
    };

    const onKeypress = (str: string | undefined, key: readline.Key) => {
      if (!key) return;

      if (key.name === 'up') {
        selectedIndex = (selectedIndex - 1 + options.options.length) % options.options.length;
        update();
        return;
      }

      if (key.name === 'down') {
        selectedIndex = (selectedIndex + 1) % options.options.length;
        update();
        return;
      }

      if (key.name === 'space' || str === ' ') {
        const curVal = options.options[selectedIndex]?.value;
        if (curVal) {
          if (selectedValues.has(curVal)) {
            selectedValues.delete(curVal);
          } else {
            selectedValues.add(curVal);
          }
        }
        update();
        return;
      }

      if (str === 'a' || str === 'A') {
        if (selectedValues.size === options.options.length) {
          selectedValues.clear();
        } else {
          for (const opt of options.options) {
            selectedValues.add(opt.value);
          }
        }
        update();
        return;
      }

      if (key.name === 'return') {
        cleanup();
        host.setModal(null);
        host.render();
        resolve(Array.from(selectedValues));
        return;
      }

      if (key.name === 'escape' || (key.ctrl && key.name === 'c')) {
        cleanup();
        host.setModal(null);
        host.render();
        resolve(null);
      }
    };

    process.stdin.on('keypress', onKeypress);
  });
}

export async function runConfirmModal(
  options: {
    title: string;
    message: string;
    initialValue?: boolean;
  },
  host: ModalHostCallbacks
): Promise<boolean> {
  if (!process.stdin.isTTY) {
    return options.initialValue !== false;
  }

  return new Promise((resolve) => {
    let selectedIndex = options.initialValue !== false ? 0 : 1;

    const update = () => {
      host.setModal({
        type: 'confirm',
        title: options.title,
        message: options.message,
        selectedIndex,
      });
      host.render();
    };

    enableModalKeypressMode();
    update();

    const cleanup = () => {
      process.stdin.removeListener('keypress', onKeypress);
    };

    const onKeypress = (str: string | undefined, key: readline.Key) => {
      if (!key) return;

      if (
        key.name === 'left' ||
        key.name === 'right' ||
        key.name === 'tab' ||
        key.name === 'up' ||
        key.name === 'down'
      ) {
        selectedIndex = selectedIndex === 0 ? 1 : 0;
        update();
        return;
      }

      if (str === 'y' || str === 'Y') {
        cleanup();
        host.setModal(null);
        host.render();
        resolve(true);
        return;
      }

      if (str === 'n' || str === 'N') {
        cleanup();
        host.setModal(null);
        host.render();
        resolve(false);
        return;
      }

      if (key.name === 'return') {
        cleanup();
        host.setModal(null);
        host.render();
        resolve(selectedIndex === 0);
        return;
      }

      if (key.name === 'escape' || (key.ctrl && key.name === 'c')) {
        cleanup();
        host.setModal(null);
        host.render();
        resolve(false);
      }
    };

    process.stdin.on('keypress', onKeypress);
  });
}

export async function runTextModal(
  options: {
    title: string;
    placeholder?: string;
    isPassword?: boolean;
    initialValue?: string;
  },
  host: ModalHostCallbacks
): Promise<string | null> {
  if (!process.stdin.isTTY) {
    return options.initialValue || null;
  }

  return new Promise((resolve) => {
    let buffer = options.initialValue || '';
    let cursorIndex = buffer.length;

    const update = () => {
      host.setModal({
        type: 'text',
        title: options.title,
        placeholder: options.placeholder,
        isPassword: options.isPassword,
        buffer,
        cursorIndex,
      });
      host.render();
    };

    enableModalKeypressMode();
    update();

    const cleanup = () => {
      process.stdin.removeListener('keypress', onKeypress);
    };

    const onKeypress = (str: string | undefined, key: readline.Key) => {
      if (!key) return;

      if (key.name === 'backspace') {
        if (cursorIndex > 0) {
          buffer = buffer.slice(0, cursorIndex - 1) + buffer.slice(cursorIndex);
          cursorIndex--;
          update();
        }
        return;
      }

      if (key.name === 'left') {
        if (cursorIndex > 0) {
          cursorIndex--;
          update();
        }
        return;
      }

      if (key.name === 'right') {
        if (cursorIndex < buffer.length) {
          cursorIndex++;
          update();
        }
        return;
      }

      if (key.name === 'return') {
        cleanup();
        host.setModal(null);
        host.render();
        resolve(buffer.trim() || null);
        return;
      }

      if (key.name === 'escape' || (key.ctrl && key.name === 'c')) {
        cleanup();
        host.setModal(null);
        host.render();
        resolve(null);
        return;
      }

      if (
        key.sequence === '\x1b[200~' ||
        key.sequence === '\x1b[201~' ||
        str === '\x1b[200~' ||
        str === '\x1b[201~'
      ) {
        return;
      }

      if (str && !key.ctrl && !key.meta && !str.startsWith('\x1b') && str.length === 1) {
        buffer = buffer.slice(0, cursorIndex) + str + buffer.slice(cursorIndex);
        cursorIndex++;
        update();
      }
    };

    process.stdin.on('keypress', onKeypress);
  });
}

export async function runDiffConfirmModal(
  options: {
    title: string;
    summary: string;
    diffLines: DiffLine[];
    initialValue?: boolean;
  },
  host: ModalHostCallbacks
): Promise<boolean> {
  if (!process.stdin.isTTY) {
    return options.initialValue !== false;
  }

  return new Promise((resolve) => {
    let selectedIndex = options.initialValue !== false ? 0 : 1;
    let scrollOffset = 0;
    const maxVisibleDiff = 12;
    const maxScroll = Math.max(0, options.diffLines.length - maxVisibleDiff);

    const update = () => {
      host.setModal({
        type: 'diff_confirm',
        title: options.title,
        summary: options.summary,
        diffLines: options.diffLines,
        scrollOffset,
        selectedIndex,
      });
      host.render();
    };

    enableModalKeypressMode();
    update();

    const cleanup = () => {
      process.stdin.removeListener('keypress', onKeypress);
    };

    const onKeypress = (str: string | undefined, key: readline.Key) => {
      if (!key) return;

      if (key.name === 'up') {
        if (scrollOffset > 0) {
          scrollOffset = Math.max(0, scrollOffset - 1);
          update();
        }
        return;
      }

      if (key.name === 'down') {
        if (scrollOffset < maxScroll) {
          scrollOffset = Math.min(maxScroll, scrollOffset + 1);
          update();
        }
        return;
      }

      if (key.name === 'pageup') {
        scrollOffset = Math.max(0, scrollOffset - maxVisibleDiff);
        update();
        return;
      }

      if (key.name === 'pagedown') {
        scrollOffset = Math.min(maxScroll, scrollOffset + maxVisibleDiff);
        update();
        return;
      }

      if (key.name === 'left' || key.name === 'right' || key.name === 'tab') {
        selectedIndex = selectedIndex === 0 ? 1 : 0;
        update();
        return;
      }

      if (str === 'y' || str === 'Y') {
        cleanup();
        host.setModal(null);
        host.render();
        resolve(true);
        return;
      }

      if (str === 'n' || str === 'N') {
        cleanup();
        host.setModal(null);
        host.render();
        resolve(false);
        return;
      }

      if (key.name === 'return') {
        cleanup();
        host.setModal(null);
        host.render();
        resolve(selectedIndex === 0);
        return;
      }

      if (key.name === 'escape' || (key.ctrl && key.name === 'c')) {
        cleanup();
        host.setModal(null);
        host.render();
        resolve(false);
      }
    };

    process.stdin.on('keypress', onKeypress);
  });
}
