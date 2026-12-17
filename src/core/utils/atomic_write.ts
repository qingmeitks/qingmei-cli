import fs from 'fs';
import path from 'path';
import crypto from 'crypto';

export interface AtomicWriteOptions {
  mode?: number;
}

/**
 * Atomically write text content to a file by writing to a sibling temporary file
 * and renaming it into place. Prevents half-written / corrupted JSON files on crash.
 */
export function atomicWriteFileSync(
  filePath: string,
  content: string,
  options: AtomicWriteOptions = {}
): void {
  const dir = path.dirname(filePath);
  if (!fs.existsSync(dir)) {
    fs.mkdirSync(dir, { recursive: true });
  }

  const suffix = `${process.pid}.${crypto.randomBytes(4).toString('hex')}.tmp`;
  const tmpPath = `${filePath}.${suffix}`;

  try {
    fs.writeFileSync(tmpPath, content, {
      encoding: 'utf-8',
      ...(options.mode !== undefined ? { mode: options.mode } : {}),
    });
    fs.renameSync(tmpPath, filePath);

    if (options.mode !== undefined && process.platform !== 'win32') {
      try {
        fs.chmodSync(filePath, options.mode);
      } catch {
        // Ignore chmod failures on filesystems that do not support POSIX permissions
      }
    }
  } catch (err) {
    try {
      if (fs.existsSync(tmpPath)) {
        fs.unlinkSync(tmpPath);
      }
    } catch {
      // Ignore cleanup error
    }
    throw err;
  }
}
