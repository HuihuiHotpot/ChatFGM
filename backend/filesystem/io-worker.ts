import { parentPort } from 'node:worker_threads';
import path from 'node:path';
import { copyPath, removePath } from './operations';
import { scanDiskTree } from './tree';
import { ProjectCreation } from '../projects/creation';
import { decodeTextFile, TextFileError, saveDocument, createDocumentFile } from './text';
import type { FileRequest } from './io';
import type { LogPrefix } from './text';
import type { DiskNode } from './types';

// Only hash checkpoints and metadata are retained, never the log strings.
const logs = new Map<string, LogPrefix>();
let cached: { root: string; nodes: DiskNode[] } | undefined;

function perform(request: FileRequest) {
  if ('initialize' in request || 'cleanup' in request) {
    const target = 'initialize' in request ? request.initialize : request.cleanup;
    const creation = new ProjectCreation(target, request.journal, {
      info() {}, warn() {}, error() {},
    });
    if ('cleanup' in request) {
      return creation.recover(id => {
        if (id !== request.committedId) throw new Error('项目初始化记录已更改，已保留备份。');
        return true;
      });
    }
    const projectId = creation.initialize(request.source, undefined, {
      replaceExisting: request.replaceExisting,
    });
    cached = undefined;
    return { projectId, nodes: scanDiskTree(target) };
  }
  if ('copy' in request) return copyPath(request.copy, request.target);
  if ('remove' in request) return removePath(request.remove);
  if ('save' in request) return saveDocument(request.save, request.input);
  if ('create' in request) return createDocumentFile(request.create, request.content);
  if ('file' in request) {
    if (!/\.log$/i.test(request.file)) return decodeTextFile(request.file);
    const logPrefix = logs.get(request.file) ?? {};
    logs.delete(request.file);
    if (logs.size >= 32) logs.delete(logs.keys().next().value!);
    logs.set(request.file, logPrefix);
    return decodeTextFile(request.file, { logPrefix, baseVersion: request.baseVersion });
  }
  const { root, changes } = request;
  // Rescan affected directories and their ancestors. A full scan replaces
  // the baseline on open, explicit refresh, finalization and watcher loss.
  const dirs = new Set<string>();
  if (changes && cached?.root === root) {
    for (const relative of changes) {
      let dir = path.resolve(root, relative);
      while (dir.startsWith(root + path.sep)) {
        dirs.add(dir);
        dir = path.dirname(dir);
      }
      dirs.add(root);
    }
  }
  const nodes = scanDiskTree(root, undefined, dirs.size ? cached?.nodes : undefined, dirs);
  cached = { root, nodes };
  return nodes;
}

parentPort!.on('message', (request: FileRequest & { id: number }) => {
  const { id } = request;
  try {
    parentPort!.postMessage({ id, value: perform(request) });
  } catch (error) {
    cached = undefined;
    parentPort!.postMessage({
      id,
      error: error instanceof Error ? error.message : String(error),
      code: (error as NodeJS.ErrnoException).code,
      textCode: error instanceof TextFileError ? error.code : undefined,
    });
  }
});
