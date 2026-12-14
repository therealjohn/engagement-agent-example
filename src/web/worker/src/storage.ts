import { TableClient, TableTransaction, type TableEntity, type TableEntityResult } from '@azure/data-tables';
import type { TokenCredential } from '@azure/identity';

export const OWNER = 'default';
export type Value = string | number | boolean;
export type Fields = Record<string, Value>;
export type Row = Fields & { rowKey: string; etag: string };
export type Table = 'inbox' | 'timers' | 'lease' | 'agentstate' | 'pendingactions' | 'runs';
export type Change = { row: Row; fields: Fields };

export interface Storage {
  get(table: Table, key: string): Promise<Row | undefined>;
  list(table: Table, filter: string, take?: number): Promise<Row[]>;
  insert(table: Table, key: string, fields: Fields): Promise<boolean>;
  merge(table: Table, row: Row, fields: Fields): Promise<boolean>;
  batch(table: Table, changes: Change[]): Promise<void>;
}

function isStatus(error: unknown, ...codes: number[]) {
  return typeof error === 'object' && error !== null && 'statusCode' in error &&
    typeof error.statusCode === 'number' && codes.includes(error.statusCode);
}

function from(entity: TableEntityResult<Fields>): Row {
  const { partitionKey: _, rowKey, etag, timestamp: _time, ...fields } = entity;
  if (!rowKey || !etag) throw new Error('Storage row requires a key and ETag.');
  return { ...fields, rowKey, etag };
}

export function azureStorage(endpoint: string, credential: TokenCredential): Storage {
  const cache = new Map<Table, TableClient>();
  const client = (name: Table) => {
    let c = cache.get(name);
    if (!c) {
      c = new TableClient(endpoint, name, credential);
      cache.set(name, c);
    }
    return c;
  };
  const entity = (rowKey: string, fields: Fields): TableEntity<Fields> => ({ ...fields, partitionKey: OWNER, rowKey });
  return {
    async get(name, key) {
      try {
        return from(await client(name).getEntity<Fields>(OWNER, key));
      } catch (error) {
        if (isStatus(error, 404) && (error as { code?: string }).code !== 'TableNotFound') return;
        throw error;
      }
    },
    async list(name, filter, take) {
      const rows: Row[] = [];
      for await (const row of client(name).listEntities<Fields>({
        queryOptions: { filter: `PartitionKey eq '${OWNER}'${filter ? ` and (${filter})` : ''}` },
      })) {
        rows.push(from(row));
        if (take !== undefined && rows.length >= take) break;
      }
      return rows;
    },
    async insert(name, key, fields) {
      try {
        await client(name).createEntity(entity(key, fields));
        return true;
      } catch (error) {
        if (isStatus(error, 409)) return false;
        throw error;
      }
    },
    async merge(name, row, fields) {
      try {
        await client(name).updateEntity(entity(row.rowKey, fields), 'Merge', { etag: row.etag });
        return true;
      } catch (error) {
        if (isStatus(error, 404, 412)) return false;
        throw error;
      }
    },
    async batch(name, changes) {
      if (!changes.length) return;
      const transaction = new TableTransaction();
      for (const { row, fields } of changes) {
        transaction.updateEntity(entity(row.rowKey, fields), 'Merge', { etag: row.etag });
      }
      await client(name).submitTransaction(transaction.actions);
    },
  };
}
