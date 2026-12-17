import fs from 'fs';
import path from 'path';

export interface FileChangeRecord {
  id: string;
  filePath: string;
  displayPath: string;
  toolName: 'edit_file' | 'write_file';
  existedBefore: boolean;
  previousContent: string | null;
  newContent: string;
  timestamp: number;
}

export interface UndoOperationResult {
  ok: boolean;
  displayPath: string;
  filePath: string;
  action: 'restored' | 'deleted' | 'failed';
  error?: string;
}

const MAX_UNDO_HISTORY = 50;

export class FileChangeTracker {
  private stack: FileChangeRecord[] = [];
  private seq = 0;

  record(entry: Omit<FileChangeRecord, 'id' | 'timestamp'>): FileChangeRecord {
    const rec: FileChangeRecord = {
      ...entry,
      id: `chg_${Date.now()}_${++this.seq}`,
      timestamp: Date.now(),
    };
    this.stack.push(rec);
    if (this.stack.length > MAX_UNDO_HISTORY) {
      this.stack.shift();
    }
    return rec;
  }

  get count(): number {
    return this.stack.length;
  }

  list(): FileChangeRecord[] {
    return [...this.stack];
  }

  peek(): FileChangeRecord | undefined {
    return this.stack[this.stack.length - 1];
  }

  clear(): void {
    this.stack = [];
  }

  undoLast(count = 1): UndoOperationResult[] {
    const steps = Math.max(1, Math.min(count, this.stack.length));
    const results: UndoOperationResult[] = [];

    for (let i = 0; i < steps; i++) {
      const rec = this.stack.pop();
      if (!rec) break;

      try {
        if (rec.existedBefore && rec.previousContent !== null) {
          const dir = path.dirname(rec.filePath);
          if (!fs.existsSync(dir)) {
            fs.mkdirSync(dir, { recursive: true });
          }
          fs.writeFileSync(rec.filePath, rec.previousContent, 'utf-8');
          results.push({
            ok: true,
            displayPath: rec.displayPath,
            filePath: rec.filePath,
            action: 'restored',
          });
        } else {
          if (fs.existsSync(rec.filePath)) {
            fs.unlinkSync(rec.filePath);
          }
          results.push({
            ok: true,
            displayPath: rec.displayPath,
            filePath: rec.filePath,
            action: 'deleted',
          });
        }
      } catch (err: any) {
        results.push({
          ok: false,
          displayPath: rec.displayPath,
          filePath: rec.filePath,
          action: 'failed',
          error: err?.message || String(err),
        });
      }
    }

    return results;
  }
}
