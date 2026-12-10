import { createHash } from 'node:crypto';
import fs from 'node:fs/promises';
import path from 'node:path';
import { atomicWriteFile } from '../shared/atomic-io.js';
import { frameworkError, type FrameworkErrorKind } from '../shared/framework-error.js';
import { isCollaborationFeatureId, type CollaborationContext, type FeatureArtifactSnapshot } from './contracts.js';
import type { CollaborationRouter } from './router.js';

export interface CollaborationArtifactReceipt {
  readonly version: 1;
  readonly kind: 'artifact';
  readonly id: string;
  readonly delegationId: string;
  readonly feature: string;
  readonly issuedAt: string;
  readonly artifact: FeatureArtifactSnapshot;
}

const idPattern = /^a-[0-9a-f]{64}$/;
const opaqueId = /^[a-zA-Z0-9][a-zA-Z0-9._:-]{0,159}$/;
const pending = new Map<string, Promise<CollaborationArtifactReceipt>>();

export function isArtifactReceiptId(value: string): boolean { return idPattern.test(value); }

export class CollaborationArtifactReceipts {
  constructor(private readonly dataDir: string, private readonly router: CollaborationRouter) {}

  async issue(delegationId: string, feature: string, resourceId: string, revision: string,
    context: CollaborationContext): Promise<CollaborationArtifactReceipt> {
    const artifact = normalize(await this.router.readArtifact(feature, resourceId, revision, context));
    const id = receiptId(delegationId, feature, artifact);
    const file = this.file(delegationId, id);
    const prior = pending.get(file);
    if (prior) return structuredClone(await prior);
    const write = this.persist(file, { version: 1, kind: 'artifact', id, delegationId, feature,
      issuedAt: new Date().toISOString(), artifact });
    pending.set(file, write);
    try { return structuredClone(await write); }
    finally { if (pending.get(file) === write) pending.delete(file); }
  }

  async read(delegationId: string, id: string): Promise<CollaborationArtifactReceipt> {
    const receipt = await this.readStored(this.file(delegationId, id), delegationId, id);
    if (!receipt) throw artifactError('ARTIFACT_RECEIPT_NOT_FOUND', 'not_found', '未找到此委托的产物回执');
    return receipt;
  }

  /** Resolve and check the exact source version again before a receiving side effect. */
  async redeem(receipt: CollaborationArtifactReceipt, context: CollaborationContext): Promise<FeatureArtifactSnapshot> {
    const { delegationId, id, feature, artifact } = receipt;
    const current = normalize(await this.router.readArtifact(feature, artifact.artifactId, artifact.revision, context));
    if (receiptId(delegationId, feature, current) !== id) throw artifactError(
      'ARTIFACT_RECEIPT_VERSION_CHANGED', 'conflict', '来源内容已变化，需要重新签发产物回执');
    return current;
  }

  private async persist(file: string, receipt: CollaborationArtifactReceipt) {
    const existing = await this.readStored(file, receipt.delegationId, receipt.id);
    if (existing) return existing;
    try {
      await fs.mkdir(path.dirname(file), { recursive: true });
      await atomicWriteFile(file, JSON.stringify(receipt));
      return receipt;
    } catch (error) {
      throw artifactError('ARTIFACT_RECEIPT_WRITE_FAILED', 'io', '无法保存产物回执', error);
    }
  }

  private async readStored(file: string, delegationId: string, id: string): Promise<CollaborationArtifactReceipt | undefined> {
    let raw: string;
    try { raw = await fs.readFile(file, 'utf8'); }
    catch (error) {
      if ((error as NodeJS.ErrnoException).code === 'ENOENT') return;
      throw artifactError('ARTIFACT_RECEIPT_READ_FAILED', 'io', '无法读取产物回执', error);
    }
    try {
      const receipt = JSON.parse(raw) as CollaborationArtifactReceipt;
      if (receipt.version !== 1 || receipt.kind !== 'artifact' || receipt.id !== id
        || receipt.delegationId !== delegationId || !isCollaborationFeatureId(receipt.feature)
        || typeof receipt.issuedAt !== 'string' || !Number.isFinite(Date.parse(receipt.issuedAt))
        || receiptId(delegationId, receipt.feature, normalize(receipt.artifact)) !== id) {
        throw new Error('Invalid stored artifact receipt');
      }
      return receipt;
    } catch (error) {
      throw artifactError('ARTIFACT_RECEIPT_CORRUPT', 'io', '产物回执损坏，原文件已保留', error);
    }
  }

  private file(delegationId: string, id: string): string {
    if (!opaqueId.test(delegationId) || !isArtifactReceiptId(id)) throw artifactError(
      'ARTIFACT_RECEIPT_ID_INVALID', 'validation', '委托或产物回执标识无效');
    return path.join(this.dataDir, 'collaboration', 'receipts', sha(delegationId), `${id}.json`);
  }
}

function normalize(value: FeatureArtifactSnapshot): FeatureArtifactSnapshot {
  try {
    const { artifactId, revision, schemaVersion, type, data } = value;
    if (typeof artifactId !== 'string' || !opaqueId.test(artifactId)
      || typeof revision !== 'string' || !opaqueId.test(revision) || typeof type !== 'string' || !opaqueId.test(type)
      || !Number.isSafeInteger(schemaVersion) || schemaVersion < 1 || !data || typeof data !== 'object' || Array.isArray(data)) {
      throw new Error('Invalid feature artifact data');
    }
    const encoded = JSON.stringify({ artifactId, revision, schemaVersion, type, data });
    if (encoded.length > 12_000) throw new Error('Artifact exceeds handoff budget');
    return JSON.parse(encoded) as FeatureArtifactSnapshot;
  } catch (error) {
    throw artifactError('ARTIFACT_SNAPSHOT_INVALID', 'validation', '产物格式无效或超过交接容量', error);
  }
}

function receiptId(delegationId: string, feature: string, artifact: FeatureArtifactSnapshot): string {
  const canonical = JSON.stringify([delegationId, feature, artifact], (_key, value) =>
    value && typeof value === 'object' && !Array.isArray(value)
      ? Object.fromEntries(Object.entries(value).sort(([left], [right]) => left < right ? -1 : left > right ? 1 : 0)) : value);
  return `a-${sha(canonical)}`;
}

function sha(value: string) { return createHash('sha256').update(value).digest('hex'); }

function artifactError(code: string, kind: FrameworkErrorKind, message: string, cause?: unknown) {
  return frameworkError({ code, kind, message, source: 'collaboration.artifact', retryable: false }, { cause });
}
