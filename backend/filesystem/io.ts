import { Worker } from 'node:worker_threads';
import { existsSync } from 'node:fs';
import path from 'node:path';
import { TextFileError } from './text';

import type { SaveFileInput } from '../ipc/capabilities';

export type FileRequest =
  | { file: string; baseVersion?: string }
  | { copy: string; target: string }
  | { remove: string }
  | { root: string; changes?: string[] }
  | { initialize: string; journal: string; source: string; replaceExisting: boolean }
  | { cleanup: string; journal: string; committedId: string }
  | { save: string; input: SaveFileInput }
  | { create: string; content: string };

export class ProjectIO {
  private worker?: Worker;
  private sequence = 0;
  private pending = new Map<number, { resolve(value: unknown): void; reject(error: Error): void }>();

  constructor(private appPath: string) {}

  run<T>(request: FileRequest, fallback: () => T): Promise<T> {
    const entry = path.join(this.appPath, 'dist/main/io-worker.mjs');
    if (!existsSync(entry)) return Promise.resolve(fallback());
    if (!this.worker) {
      const worker = new Worker(entry);
      this.worker = worker;
      const failed = (reason: Error) => {
        if (this.worker !== worker) return;
        this.worker = undefined;
        for (const task of this.pending.values()) task.reject(reason);
        this.pending.clear();
      };
      worker.on('error', failed);
      worker.on('exit', () => failed(new Error('文件读取进程已退出')));
      worker.on('message', ({ id, value, error, textCode, code }) => {
        const task = this.pending.get(id);
        this.pending.delete(id);
        if (error !== undefined) task?.reject(textCode ? new TextFileError(textCode, error) : Object.assign(new Error(error), { code }));
        else task?.resolve(value);
        if (!this.pending.size) worker.unref();
      });
    }
    const id = ++this.sequence;
    const worker = this.worker;
    return new Promise<T>((resolve, reject) => {
      this.pending.set(id, { resolve: value => resolve(value as T), reject });
      worker.ref();
      worker.postMessage({ ...request, id });
    });
  }
}
