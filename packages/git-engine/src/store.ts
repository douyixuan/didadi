import { execFile } from 'node:child_process';
import { mkdir, mkdtemp, readFile, rm, writeFile, lstat, access } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
import { promisify } from 'node:util';
import { createTwoFilesPatch } from 'diff';
import {
  ConflictError,
  DocumentNotFoundError,
  InvalidDocumentPathError,
  PathCollisionError,
} from './errors.js';
import { validateDocumentPath } from './path.js';

const execFileAsync = promisify(execFile);

const SHA_RE = /^[0-9a-f]{40}$/;
const ZERO_SHA = '0'.repeat(40);
const MAX_DOCUMENT_BYTES = 262_144; // 256 KiB

export interface GitAuthor {
  name: string;
  email: string;
}

export interface GitDocumentSnapshot {
  path: string;
  content: string;
  commitSha: string;
  blobSha: string;
}

export interface GitWriteResult {
  path: string;
  commitSha: string;
  blobSha: string;
  content: string;
  merged: boolean;
}

export interface GitHistoryEntry {
  commitSha: string;
  blobSha: string;
  path: string;
  authorName: string;
  subject: string;
  committedAt: string;
}

class AsyncMutex {
  private queue: Promise<void> = Promise.resolve();

  async run<T>(fn: () => Promise<T>): Promise<T> {
    let release!: () => void;
    const next = new Promise<void>((r) => {
      release = r;
    });
    const prev = this.queue;
    this.queue = prev.then(() => next);
    await prev;
    try {
      return await fn();
    } finally {
      release();
    }
  }
}

export interface GitDocumentStoreOptions {
  rootDir: string;
  branch?: string;
}

/**
 * Service-owned bare Git document store.
 * Never checks out a working tree; all reads and mutations use Git plumbing
 * serialized per repository with compare-and-swap ref updates.
 */
export class GitDocumentStore {
  readonly rootDir: string;
  readonly branchRef: string;
  private readonly mutex = new AsyncMutex();
  private initialized = false;

  constructor(options: GitDocumentStoreOptions) {
    this.rootDir = resolve(options.rootDir);
    this.branchRef = options.branch ?? 'refs/heads/main';
  }

  async init(): Promise<void> {
    if (this.initialized) return;
    await this.mutex.run(async () => {
      if (this.initialized) return;
      await mkdir(this.rootDir, { recursive: true });
      const stat = await lstat(this.rootDir);
      if (stat.isSymbolicLink()) {
        throw new InvalidDocumentPathError(this.rootDir, 'Repository root cannot be a symlink');
      }
      const headPath = join(this.rootDir, 'HEAD');
      let hasHead = false;
      try {
        await access(headPath);
        hasHead = true;
      } catch {
        hasHead = false;
      }
      if (!hasHead) {
        await this.git(['init', '--bare', '--initial-branch=main', '-q']);
      }
      const isBare = (await this.git(['rev-parse', '--is-bare-repository'])).trim();
      if (isBare !== 'true') {
        throw new Error(`Expected a bare Git repository at ${this.rootDir}`);
      }
      this.initialized = true;
    });
  }

  async listPaths(commitSha?: string): Promise<string[]> {
    await this.init();
    const target = commitSha ?? (await this.headCommit());
    if (!target) return [];
    const output = await this.git(['ls-tree', '-r', '-z', target]);
    if (!output) return [];
    const paths: string[] = [];
    for (const entry of output.split('\0')) {
      if (!entry) continue;
      const tab = entry.indexOf('\t');
      if (tab === -1) continue;
      const meta = entry.slice(0, tab);
      const path = entry.slice(tab + 1);
      if (meta.startsWith('100644 blob ') && path.endsWith('.md')) {
        paths.push(path);
      }
    }
    return paths.sort();
  }

  async read(rawPath: string, commitSha?: string): Promise<GitDocumentSnapshot> {
    await this.init();
    const path = validateDocumentPath(rawPath);
    if (commitSha && !SHA_RE.test(commitSha)) {
      throw new InvalidDocumentPathError(commitSha, 'Commit SHA must be 40 hex characters');
    }
    const targetCommit = commitSha ?? (await this.headCommit());
    if (!targetCommit) {
      throw new DocumentNotFoundError(path);
    }
    const blobSha = await this.blobAt(path, targetCommit);
    if (!blobSha) {
      throw new DocumentNotFoundError(path);
    }
    const content = await this.git(['cat-file', 'blob', blobSha]);
    return { path, content, commitSha: targetCommit, blobSha };
  }

  async readBlobAtCommit(
    rawPath: string,
    commitSha?: string,
  ): Promise<{ content: string; blobSha: string; commitSha: string }> {
    await this.init();
    const targetCommit = commitSha ?? (await this.headCommit());
    if (!targetCommit) {
      throw new DocumentNotFoundError(rawPath);
    }
    if (!SHA_RE.test(targetCommit)) {
      throw new InvalidDocumentPathError(targetCommit, 'Commit SHA must be 40 hex characters');
    }
    const cleanPath = rawPath.trim().replace(/^\/+/, '');
    if (!cleanPath || cleanPath.includes('..')) {
      throw new InvalidDocumentPathError(rawPath, 'Invalid path traversal');
    }
    const blobSha = await this.blobAt(cleanPath, targetCommit);
    if (!blobSha) {
      throw new DocumentNotFoundError(cleanPath);
    }
    const content = await this.git(['cat-file', 'blob', blobSha]);
    return { content, blobSha, commitSha: targetCommit };
  }

  async write(params: {
    path: string;
    content: string;
    baseBlob: string | null;
    author: GitAuthor;
    subject: string;
    mergeNonOverlapping?: boolean;
  }): Promise<GitWriteResult> {
    await this.init();
    const path = validateDocumentPath(params.path);
    if (Buffer.byteLength(params.content, 'utf8') > MAX_DOCUMENT_BYTES) {
      throw new InvalidDocumentPathError(path, `Document exceeds ${MAX_DOCUMENT_BYTES} byte limit`);
    }
    if (params.baseBlob !== null && !SHA_RE.test(params.baseBlob)) {
      throw new InvalidDocumentPathError(params.baseBlob, 'baseBlob must be a 40-char SHA or null');
    }

    return this.mutex.run(async () => {
      const head = await this.headCommit();
      const existingPaths = head ? await this.listPathsInternal(head) : [];
      const collision = existingPaths.find(
        (existing) => existing !== path && existing.toLowerCase() === path.toLowerCase(),
      );
      if (collision) {
        throw new PathCollisionError(path);
      }

      const currentBlob = head ? await this.blobAt(path, head) : null;
      let finalContent = params.content;
      let merged = false;

      if (currentBlob !== params.baseBlob) {
        if (
          params.mergeNonOverlapping &&
          currentBlob !== null &&
          params.baseBlob !== null &&
          head !== null &&
          (await this.isBlobInHistory(path, params.baseBlob, head))
        ) {
          const baseContent = await this.git(['cat-file', 'blob', params.baseBlob]);
          const currentContent = await this.git(['cat-file', 'blob', currentBlob]);
          const mergeResult = await this.threeWayMerge(baseContent, currentContent, params.content);
          if (!mergeResult.clean) {
            throw new ConflictError(
              'Overlapping edits detected. Review conflict markers and save again.',
              currentBlob,
              mergeResult.content,
            );
          }
          finalContent = mergeResult.content;
          merged = true;
        } else {
          throw new ConflictError(
            currentBlob === null
              ? `Document ${path} does not exist yet`
              : `Document ${path} changed concurrently (expected ${params.baseBlob ?? 'null'}, found ${currentBlob})`,
            currentBlob,
          );
        }
      }

      const blobSha = (
        await this.git(['hash-object', '-w', '--stdin'], { stdin: finalContent })
      ).trim();

      const treeSha = await this.buildTreeWithMutation(head, (indexFile) =>
        this.git(
          ['update-index', '--add', '--cacheinfo', `100644,${blobSha},${path}`],
          { env: { GIT_INDEX_FILE: indexFile } },
        ),
      );

      const commitSha = await this.commitTree(treeSha, head, params.author, params.subject);
      await this.casUpdateRef(commitSha, head);

      return { path, commitSha, blobSha, content: finalContent, merged };
    });
  }

  async move(params: {
    sourcePath: string;
    targetPath: string;
    baseBlob: string;
    author: GitAuthor;
    subject?: string;
  }): Promise<{ path: string; commitSha: string; blobSha: string }> {
    await this.init();
    const sourcePath = validateDocumentPath(params.sourcePath);
    const targetPath = validateDocumentPath(params.targetPath);
    if (sourcePath === targetPath) {
      throw new InvalidDocumentPathError(targetPath, 'Target path must differ from source path');
    }

    return this.mutex.run(async () => {
      const head = await this.headCommit();
      if (!head) throw new DocumentNotFoundError(sourcePath);

      const currentBlob = await this.blobAt(sourcePath, head);
      if (!currentBlob) throw new DocumentNotFoundError(sourcePath);
      if (currentBlob !== params.baseBlob) {
        throw new ConflictError('Document changed before move', currentBlob);
      }

      const existingPaths = await this.listPathsInternal(head);
      const targetCollision = existingPaths.find(
        (existing) =>
          existing !== sourcePath && existing.toLowerCase() === targetPath.toLowerCase(),
      );
      if (targetCollision) {
        throw new PathCollisionError(targetPath);
      }

      const treeSha = await this.buildTreeWithMutation(head, async (indexFile) => {
        const env = { GIT_INDEX_FILE: indexFile };
        await this.git(['update-index', '--index-info'], {
          env,
          stdin: `0 ${ZERO_SHA}\t${sourcePath}\n100644 ${currentBlob}\t${targetPath}\n`,
        });
      });

      const subject = params.subject ?? `Move ${sourcePath} to ${targetPath}`;
      const commitSha = await this.commitTree(treeSha, head, params.author, subject);
      await this.casUpdateRef(commitSha, head);

      return { path: targetPath, commitSha, blobSha: currentBlob };
    });
  }

  async history(rawPath: string, limit = 50): Promise<GitHistoryEntry[]> {
    await this.init();
    const path = validateDocumentPath(rawPath);
    const head = await this.headCommit();
    if (!head) return [];

    const out = await this.git([
      'log',
      `--max-count=${Math.max(1, Math.min(limit, 200))}`,
      '--follow',
      '--format=%H%x1f%an%x1f%aI%x1f%s',
      '--name-only',
      head,
      '--',
      path,
    ]);
    if (!out.trim()) return [];

    const entries: GitHistoryEntry[] = [];
    const lines = out.split('\n');
    let i = 0;
    while (i < lines.length) {
      const header = lines[i]?.trim();
      if (!header) {
        i++;
        continue;
      }
      const parts = header.split('\x1f');
      if (parts.length !== 4) {
        i++;
        continue;
      }
      const [commitSha, authorName, committedAt, subject] = parts as [
        string,
        string,
        string,
        string,
      ];
      i++;
      while (i < lines.length && lines[i] === '') {
        i++;
      }
      let filePath = path;
      while (i < lines.length && lines[i] !== '' && !lines[i]?.includes('\x1f')) {
        const candidate = lines[i]?.trim();
        if (candidate) filePath = candidate;
        i++;
      }
      const blobSha = await this.blobAt(filePath, commitSha);
      if (blobSha) {
        entries.push({ commitSha, blobSha, path: filePath, authorName, subject, committedAt });
      }
    }
    return entries;
  }

  static unifiedDiff(path: string, oldContent: string, newContent: string): string {
    return createTwoFilesPatch(`a/${path}`, `b/${path}`, oldContent, newContent, '', '', {
      context: 3,
    });
  }

  private async headCommit(): Promise<string | null> {
    const out = await this.git(['rev-parse', '--verify', this.branchRef], { allowFailure: true });
    const sha = out.trim();
    return SHA_RE.test(sha) ? sha : null;
  }

  private async listPathsInternal(commitSha: string): Promise<string[]> {
    const output = await this.git(['ls-tree', '-r', '-z', commitSha]);
    if (!output) return [];
    const paths: string[] = [];
    for (const entry of output.split('\0')) {
      if (!entry) continue;
      const tab = entry.indexOf('\t');
      if (tab === -1) continue;
      paths.push(entry.slice(tab + 1));
    }
    return paths;
  }

  private async blobAt(path: string, commitSha: string): Promise<string | null> {
    const segments = path.split('/');
    for (let i = 1; i < segments.length; i++) {
      const prefix = segments.slice(0, i).join('/');
      const parent = (await this.git(['ls-tree', commitSha, '--', prefix])).trim();
      if (parent && !parent.startsWith('040000 tree ')) {
        throw new InvalidDocumentPathError(path, 'Parent path must be a Git tree');
      }
    }
    const entry = (await this.git(['ls-tree', commitSha, '--', path])).trim();
    if (!entry) return null;
    const match = /^100[67]44 blob ([0-9a-f]{40})\t/.exec(entry);
    if (!match?.[1]) {
      throw new InvalidDocumentPathError(path, 'Only regular 100644/100744 blobs are supported');
    }
    return match[1];
  }

  private async isBlobInHistory(path: string, targetBlob: string, head: string): Promise<boolean> {
    const commits = (
      await this.git(['rev-list', '--max-count=200', head, '--', path], { allowFailure: true })
    )
      .trim()
      .split('\n')
      .filter(Boolean);
    for (const commit of commits) {
      const blob = await this.blobAt(path, commit);
      if (blob === targetBlob) return true;
    }
    return false;
  }

  private async threeWayMerge(
    base: string,
    current: string,
    incoming: string,
  ): Promise<{ clean: boolean; content: string }> {
    const dir = await mkdtemp(join(tmpdir(), 'didadi-merge-'));
    try {
      const baseFile = join(dir, 'base.md');
      const currentFile = join(dir, 'current.md');
      const incomingFile = join(dir, 'incoming.md');
      await Promise.all([
        writeFile(baseFile, base, 'utf8'),
        writeFile(currentFile, current, 'utf8'),
        writeFile(incomingFile, incoming, 'utf8'),
      ]);

      try {
        await execFileAsync(
          'git',
          [
            'merge-file',
            '-L', 'latest',
            '-L', 'base',
            '-L', 'yours',
            currentFile,
            baseFile,
            incomingFile,
          ],
          { encoding: 'utf8', timeout: 10_000 },
        );
        const merged = await readFile(currentFile, 'utf8');
        return { clean: true, content: merged };
      } catch (err: unknown) {
        const exitCode = (err as { code?: number }).code;
        if (typeof exitCode === 'number' && exitCode > 0 && exitCode < 128) {
          const conflicted = await readFile(currentFile, 'utf8');
          return { clean: false, content: conflicted };
        }
        throw err;
      }
    } finally {
      await rm(dir, { recursive: true, force: true });
    }
  }

  private async buildTreeWithMutation(
    head: string | null,
    mutate: (indexFile: string) => Promise<unknown>,
  ): Promise<string> {
    const dir = await mkdtemp(join(tmpdir(), 'didadi-idx-'));
    const indexFile = join(dir, 'index');
    try {
      if (head) {
        await this.git(['read-tree', head], { env: { GIT_INDEX_FILE: indexFile } });
      }
      await mutate(indexFile);
      return (await this.git(['write-tree'], { env: { GIT_INDEX_FILE: indexFile } })).trim();
    } finally {
      await rm(dir, { recursive: true, force: true });
    }
  }

  private async commitTree(
    treeSha: string,
    parent: string | null,
    author: GitAuthor,
    subject: string,
  ): Promise<string> {
    const args = ['commit-tree', treeSha];
    if (parent) {
      args.push('-p', parent);
    }
    const cleanSubject = subject.replace(/[\r\n]+/g, ' ').trim() || 'Update document';
    return (
      await this.git(args, {
        stdin: `${cleanSubject}\n`,
        env: {
          GIT_AUTHOR_NAME: author.name,
          GIT_AUTHOR_EMAIL: author.email,
          GIT_COMMITTER_NAME: 'Didadi Document Service',
          GIT_COMMITTER_EMAIL: 'docs@didadi.local',
        },
      })
    ).trim();
  }

  private async casUpdateRef(newCommit: string, expectedOld: string | null): Promise<void> {
    await this.git(['update-ref', this.branchRef, newCommit, expectedOld ?? ZERO_SHA]);
  }

  private async git(
    args: string[],
    options?: { stdin?: string; env?: Record<string, string>; allowFailure?: boolean },
  ): Promise<string> {
    const env: Record<string, string> = {};
    for (const [key, val] of Object.entries(process.env)) {
      if (!key.startsWith('GIT_') && val !== undefined) {
        env[key] = val;
      }
    }
    env.GIT_LITERAL_PATHSPECS = '1';
    env.GIT_NO_REPLACE_OBJECTS = '1';
    env.GIT_TERMINAL_PROMPT = '0';
    if (options?.env) {
      Object.assign(env, options.env);
    }

    const fullArgs = [
      '-c', 'core.hooksPath=/dev/null',
      '-c', 'commit.gpgsign=false',
      '-C', this.rootDir,
      ...args,
    ];

    try {
      const child = execFileAsync('git', fullArgs, {
        env,
        maxBuffer: 16 * 1024 * 1024,
        timeout: 30_000,
      });
      if (options?.stdin !== undefined && child.child.stdin) {
        child.child.stdin.write(options.stdin, 'utf8');
        child.child.stdin.end();
      }
      const { stdout } = await child;
      return stdout;
    } catch (err: unknown) {
      if (options?.allowFailure) {
        return '';
      }
      const stderr = (err as { stderr?: string }).stderr ?? String(err);
      throw new Error(`git ${args[0]} failed: ${stderr.trim()}`);
    }
  }
}
