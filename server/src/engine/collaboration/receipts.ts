import { createHash } from 'node:crypto';
import fs from 'node:fs/promises';
import path from 'node:path';
import { selectProbe, validateProbe, type ProbeItem } from '../../shared/probes/public.js';
import { atomicWriteFile } from '../shared/atomic-io.js';
import { frameworkError, type FrameworkErrorKind } from '../shared/framework-error.js';
import { isCollaborationFeatureId, type CollaborationContext, type CollaborationFeature,
  type OperationIdentity, type OperationReceiptExtension } from './contracts.js';
import type { CollaborationRouter } from './router.js';

export interface CollaborationReceiptSource extends OperationIdentity {
  readonly feature: CollaborationFeature;
  readonly delegationId: string;
  /** Versioned JSON from the owning feature adapter. */
  readonly extension?: OperationReceiptExtension;
}

export interface CollaborationReceipt extends CollaborationReceiptSource {
  readonly version: 1;
  readonly id: string;
  readonly issuedAt: string;
  readonly fact: ProbeItem;
}

const IDENTIFIER = /^[a-zA-Z0-9][a-zA-Z0-9._:-]{0,159}$/;
const RECEIPT_ID = /^r-[0-9a-f]{64}$/;
const pending = new Map<string, Promise<CollaborationReceipt>>();

/** Sign only a scoped fact read back through its owning feature's operation port. */
export class CollaborationReceiptStore {
  constructor(private readonly dataDir: string, private readonly router: CollaborationRouter) {}

  async issue(source: CollaborationReceiptSource, context: CollaborationContext): Promise<CollaborationReceipt> {
    if (!isSource(source)) throw receiptError('COLLABORATION_RECEIPT_INPUT_INVALID', 'validation', '跨区回执来源无效');
    const { feature, operationId, runId, delegationId } = source;
    const fact = selectProbe(await this.router.inspectOperation(feature, { operationId, runId }, context),
      { audience: 'agent' });
    const extension = readExtension(source.extension ?? await this.router.operationReceiptExtension(feature, fact, context));
    const verified = { feature, operationId, runId, delegationId, fact, ...(extension ? { extension } : {}) };
    const id = receiptId(verified);
    const file = this.file(delegationId, id);
    const prior = pending.get(file);
    if (prior) return structuredClone(await prior);
    const write = this.persist(file, { version: 1, id, issuedAt: new Date().toISOString(), ...verified });
    pending.set(file, write);
    try { return structuredClone(await write); }
    finally { if (pending.get(file) === write) pending.delete(file); }
  }

  async read(delegationId: string, id: string): Promise<CollaborationReceipt> {
    const receipt = await this.readIfPresent(this.file(delegationId, id), delegationId, id);
    if (!receipt) throw receiptError('COLLABORATION_RECEIPT_NOT_FOUND', 'not_found', '未找到此委托的跨区回执');
    return receipt;
  }

  async list(delegationId: string): Promise<CollaborationReceipt[]> {
    const directory = this.directory(delegationId);
    let files: string[];
    try { files = await fs.readdir(directory); }
    catch (error) {
      if ((error as NodeJS.ErrnoException).code === 'ENOENT') return [];
      throw receiptError('COLLABORATION_RECEIPT_READ_FAILED', 'io', '无法读取跨区回执索引', error);
    }
    const ids = files.filter(name => name.endsWith('.json') && RECEIPT_ID.test(name.slice(0, -5)))
      .map(name => name.slice(0, -5));
    const receipts = await Promise.all(ids.map(id => this.read(delegationId, id)));
    return receipts.sort((a, b) => a.issuedAt.localeCompare(b.issuedAt) || a.id.localeCompare(b.id));
  }

  private async persist(file: string, receipt: CollaborationReceipt): Promise<CollaborationReceipt> {
    const previous = await this.readIfPresent(file, receipt.delegationId, receipt.id);
    if (previous) return previous;
    try {
      await fs.mkdir(path.dirname(file), { recursive: true });
      await atomicWriteFile(file, JSON.stringify(receipt));
      return receipt;
    } catch (error) {
      throw receiptError('COLLABORATION_RECEIPT_WRITE_FAILED', 'io', '跨区回执未能持久化', error);
    }
  }

  private async readIfPresent(file: string, delegationId: string, id: string): Promise<CollaborationReceipt | undefined> {
    let raw: string;
    try { raw = await fs.readFile(file, 'utf-8'); }
    catch (error) {
      if ((error as NodeJS.ErrnoException).code === 'ENOENT') return;
      throw receiptError('COLLABORATION_RECEIPT_READ_FAILED', 'io', '无法读取跨区回执', error);
    }
    try {
      const receipt: unknown = JSON.parse(raw);
      if (!isSource(receipt) || !('fact' in receipt) || !('version' in receipt) || receipt.version !== 1
        || !('id' in receipt) || receipt.id !== id || receipt.delegationId !== delegationId
        || !('issuedAt' in receipt) || typeof receipt.issuedAt !== 'string' || !Number.isFinite(Date.parse(receipt.issuedAt))) {
        throw new Error('回执身份或格式不一致');
      }
      validateProbe(receipt.fact);
      if (receipt.fact.operationId !== receipt.operationId || receipt.fact.runId !== receipt.runId
        || receiptId({ ...receipt, fact: receipt.fact, extension: readExtension(receipt.extension) }) !== id) {
        throw new Error('回执运行事实与签发记录不符');
      }
      return receipt as CollaborationReceipt;
    } catch (error) {
      throw receiptError('COLLABORATION_RECEIPT_CORRUPT', 'io', '跨区回执损坏，已保留原记录', error);
    }
  }

  private directory(delegationId: string): string {
    if (!IDENTIFIER.test(delegationId)) throw receiptError(
      'COLLABORATION_RECEIPT_INPUT_INVALID', 'validation', '跨区回执的委托标识无效',
    );
    return path.resolve(this.dataDir, 'collaboration', 'receipts', hash(delegationId));
  }

  private file(delegationId: string, id: string): string {
    if (!RECEIPT_ID.test(id)) throw receiptError(
      'COLLABORATION_RECEIPT_INPUT_INVALID', 'validation', '跨区回执标识无效',
    );
    return path.join(this.directory(delegationId), `${id}.json`);
  }
}

function isSource(value: unknown): value is CollaborationReceiptSource {
  if (!value || typeof value !== 'object') return false;
  const source = value as Partial<CollaborationReceiptSource>;
  return isCollaborationFeatureId(source.feature)
    && [source.delegationId, source.operationId, source.runId].every(id => typeof id === 'string' && IDENTIFIER.test(id));
}

function readExtension(value: unknown): CollaborationReceiptSource['extension'] {
  if (value === undefined) return;
  try {
    // Copy JSON data and bound extension size before hashing or writing it.
    const encoded = JSON.stringify(value);
    if (encoded.length > 16_384) throw new Error('回执扩展超出预算');
    const extension = JSON.parse(encoded);
    if (!extension || !Number.isSafeInteger(extension.schemaVersion) || extension.schemaVersion < 1
      || !extension.data || typeof extension.data !== 'object' || Array.isArray(extension.data)
      || Object.keys(extension).length !== 2) throw new Error('回执扩展格式无效');
    return extension;
  } catch (error) {
    throw receiptError('COLLABORATION_RECEIPT_EXTENSION_INVALID', 'validation', '跨区回执扩展无效', error);
  }
}

function receiptId({ delegationId, feature, operationId, runId, fact, extension }:
CollaborationReceiptSource & { fact: ProbeItem }): string {
  const canonical = JSON.stringify([delegationId, feature, operationId, runId, fact, extension], (_key, value) =>
    value && typeof value === 'object' && !Array.isArray(value)
      ? Object.fromEntries(Object.keys(value).sort().map(key => [key, value[key]])) : value);
  return `r-${hash(canonical)}`;
}

function hash(value: string): string {
  return createHash('sha256').update(value).digest('hex');
}

function receiptError(code: string, kind: FrameworkErrorKind, message: string, cause?: unknown) {
  return frameworkError({ code, kind, message, source: 'collaboration.receipts', retryable: false }, { cause });
}
