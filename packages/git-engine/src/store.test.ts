import { mkdtemp, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import {
  ConflictError,
  GitDocumentStore,
  InvalidDocumentPathError,
  PathCollisionError,
  validateDocumentPath,
} from './index.js';

const ALICE = { name: 'Alice', email: 'alice@didadi.local' };
const BOB = { name: 'Bob', email: 'bob@didadi.local' };

describe('@didadi/git-engine', () => {
  let rootDir: string;
  let store: GitDocumentStore;

  beforeEach(async () => {
    rootDir = await mkdtemp(join(tmpdir(), 'didadi-git-test-'));
    store = new GitDocumentStore({ rootDir });
    await store.init();
  });

  afterEach(async () => {
    await rm(rootDir, { recursive: true, force: true });
  });

  it('rejects traversal, .git segments, and non-markdown paths', () => {
    expect(validateDocumentPath('docs/architecture.md')).toBe('docs/architecture.md');
    expect(validateDocumentPath('中文文档/设计.md')).toBe('中文文档/设计.md');
    expect(() => validateDocumentPath('../escape.md')).toThrow(InvalidDocumentPathError);
    expect(() => validateDocumentPath('.git/config.md')).toThrow(InvalidDocumentPathError);
    expect(() => validateDocumentPath('notes.txt')).toThrow(InvalidDocumentPathError);
    expect(() => validateDocumentPath('CON.md')).toThrow(InvalidDocumentPathError);
  });

  it('creates, reads, updates, and lists documents in a bare repository', async () => {
    const created = await store.write({
      path: 'docs/spec.md',
      content: '# Spec\n\nLine 1\n',
      baseBlob: null,
      author: ALICE,
      subject: 'Create spec.md',
    });

    const snap = await store.read('docs/spec.md');
    expect(snap.content).toBe('# Spec\n\nLine 1\n');
    expect(snap.blobSha).toBe(created.blobSha);
    expect(await store.listPaths()).toEqual(['docs/spec.md']);

    await expect(
      store.write({
        path: 'docs/SPEC.md',
        content: '# Collision\n',
        baseBlob: null,
        author: BOB,
        subject: 'Case collision',
      }),
    ).rejects.toThrow(PathCollisionError);
  });

  it('auto-merges non-overlapping edits and rejects overlapping conflicts', async () => {
    const v1 = await store.write({
      path: 'plan.md',
      content: '# Plan\n\nSection A\n\nSection B\n',
      baseBlob: null,
      author: ALICE,
      subject: 'Initial plan',
    });

    const v2 = await store.write({
      path: 'plan.md',
      content: '# Plan\n\nSection A (Alice)\n\nSection B\n',
      baseBlob: v1.blobSha,
      author: ALICE,
      subject: 'Alice updates A',
    });

    // Bob edits Section B against v1 -> non-overlapping 3-way merge succeeds
    const v3 = await store.write({
      path: 'plan.md',
      content: '# Plan\n\nSection A\n\nSection B (Bob)\n',
      baseBlob: v1.blobSha,
      author: BOB,
      subject: 'Bob updates B',
      mergeNonOverlapping: true,
    });

    expect(v3.merged).toBe(true);
    expect(v3.content).toContain('Section A (Alice)');
    expect(v3.content).toContain('Section B (Bob)');

    // Overlapping edit on Section A against v1 -> fails with ConflictError + conflict markers
    await expect(
      store.write({
        path: 'plan.md',
        content: '# Plan\n\nSection A (Conflict)\n\nSection B\n',
        baseBlob: v1.blobSha,
        author: BOB,
        subject: 'Conflicting edit',
        mergeNonOverlapping: true,
      }),
    ).rejects.toThrow(ConflictError);

    // Ensure v2 is still readable at its immutable commit SHA
    const oldSnap = await store.read('plan.md', v2.commitSha);
    expect(oldSnap.content).toBe('# Plan\n\nSection A (Alice)\n\nSection B\n');
  });

  it('moves a document atomically and preserves follow history', async () => {
    const v1 = await store.write({
      path: 'drafts/a.md',
      content: '# Hello\n',
      baseBlob: null,
      author: ALICE,
      subject: 'Create a.md',
    });

    const moved = await store.move({
      sourcePath: 'drafts/a.md',
      targetPath: 'guides/b.md',
      baseBlob: v1.blobSha,
      author: ALICE,
    });

    expect(await store.listPaths()).toEqual(['guides/b.md']);
    const hist = await store.history('guides/b.md');
    expect(hist.length).toBeGreaterThanOrEqual(2);
    expect(hist[0]?.commitSha).toBe(moved.commitSha);
  });
});
