import crypto from 'node:crypto';
import fs from 'node:fs';
import path from 'node:path';

export interface WriteAtomicOptions {
  mode?: number;
  encoding?: BufferEncoding;
}

/**
 * Atomically write a UTF-8 string or binary Buffer to `targetPath` via a
 * same-directory temporary file + `chmodSync` (when `mode` is set) + `renameSync`.
 * Prevents half-written JSON/Markdown corruption on crash or power loss.
 */
export function writeFileAtomicSync(
  targetPath: string,
  content: string | Buffer,
  options?: WriteAtomicOptions
): void {
  const dir = path.dirname(targetPath);
  fs.mkdirSync(dir, { recursive: true });
  const suffix = `${process.pid}.${Date.now()}.${crypto.randomBytes(4).toString('hex')}`;
  const tmpPath = path.join(dir, `.${path.basename(targetPath)}.${suffix}.tmp`);

  try {
    if (typeof content === 'string') {
      fs.writeFileSync(tmpPath, content, {
        encoding: options?.encoding ?? 'utf8',
        ...(options?.mode !== undefined ? { mode: options.mode } : {}),
      });
    } else {
      fs.writeFileSync(
        tmpPath,
        content,
        options?.mode !== undefined ? { mode: options.mode } : undefined
      );
    }
    if (options?.mode !== undefined) {
      try {
        fs.chmodSync(tmpPath, options.mode);
      } catch {
        // Ignore on filesystems that do not support POSIX chmod
      }
    }
    fs.renameSync(tmpPath, targetPath);
  } catch (err) {
    try {
      if (fs.existsSync(tmpPath)) {
        fs.unlinkSync(tmpPath);
      }
    } catch {
      // Best-effort cleanup
    }
    throw err;
  }
}

/**
 * In-process async FIFO serialization queue keyed by string resource ID
 * (e.g. `paper:<paperId>` or `note:<notePath>`). Prevents concurrent
 * read-modify-write races on NOTES.md, marks, and chat threads.
 */
export class KeyedMutex {
  private readonly queues = new Map<string, Promise<void>>();

  async runExclusive<T>(key: string, fn: () => Promise<T> | T): Promise<T> {
    const prev = this.queues.get(key) ?? Promise.resolve();
    let release!: () => void;
    const gate = new Promise<void>((resolve) => {
      release = resolve;
    });
    const tail = prev.then(() => gate);
    this.queues.set(key, tail);

    await prev;
    try {
      return await fn();
    } finally {
      release();
      if (this.queues.get(key) === tail) {
        this.queues.delete(key);
      }
    }
  }
}
