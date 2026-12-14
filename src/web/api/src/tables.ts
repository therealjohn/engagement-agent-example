import { TableClient, type TableEntityResult } from '@azure/data-tables';
import type { TokenCredential } from '@azure/identity';
import { PARTITION, camelToSnake, fromEntity, toEntity, type Entity, type Row } from './mapping.js';
import { HttpError } from './errors.js';

/** Entity-level access to one table. The real one wraps TableClient; tests use an in-memory fake. */
export interface RawTable {
  list(filter?: Record<string, string>, select?: string[]): Promise<Entity[]>;
  get(rowKey: string): Promise<{ entity: Entity; etag?: string } | null>;
  /** Throws HttpError 409 when the row already exists. */
  create(entity: Entity): Promise<void>;
  merge(entity: Entity): Promise<void>;
  /** Replace with an etag check. Throws HttpError 412 when the row changed. */
  replace(entity: Entity, etag?: string): Promise<void>;
  delete(rowKey: string): Promise<void>;
}

export type RawTableFactory = (name: string) => RawTable;

export const TABLES = [
  'accounts', 'signals', 'commitments', 'followups', 'followupsteps', 'followupnotes',
  'contacts', 'notes', 'blockers', 'labels', 'attachments', 'threads', 'workcontext', 'pendingactions',
  'inbox', 'timers', 'agentstate', 'runs', 'outbox', 'scans', 'processed',
] as const;
export type TableName = typeof TABLES[number];

/** Row-level helpers over a RawTable. Rows are camelCase API objects. */
export class Table<T extends Row = Row> {
  constructor(readonly raw: RawTable) {}

  async list(filter: Record<string, string> = {}): Promise<T[]> {
    const snake = Object.fromEntries(Object.entries(filter).map(([key, value]) => [camelToSnake(key), value]));
    return (await this.raw.list(snake)).map((entity) => fromEntity<T>(entity));
  }

  async get(id: string): Promise<T | null> {
    const found = await this.raw.get(id);
    return found ? fromEntity<T>(found.entity) : null;
  }

  async require(id: string, what = 'Item'): Promise<T> {
    const row = await this.get(id);
    if (!row) throw new HttpError(404, `${what} ${id} was not found.`);
    return row;
  }

  async create(row: T): Promise<T> {
    await this.raw.create(toEntity(row));
    return row;
  }

  /**
   * Merge changed properties into a row, keeping properties this app doesn't know about
   * (the agent's, for example). Tables can't remove a property in a merge, so a null in
   * the patch triggers a read-modify-replace with an etag check instead.
   */
  async merge(id: string, patch: Partial<T>): Promise<T> {
    const cleared = Object.entries(patch).filter(([, value]) => value === null).map(([key]) => camelToSnake(key));
    if (!cleared.length) {
      await this.raw.merge(toEntity({ ...patch, id }));
      return this.require(id);
    }
    for (let attempt = 0; ; attempt++) {
      const found = await this.raw.get(id);
      if (!found) throw new HttpError(404, `Item ${id} was not found.`);
      const next: Entity = { ...found.entity, ...toEntity({ ...patch, id }) };
      for (const key of cleared) delete next[key];
      try {
        await this.raw.replace(next, found.etag);
        return fromEntity<T>(next);
      } catch (error) {
        if (error instanceof HttpError && error.status === 412 && attempt < 2) continue;
        throw error;
      }
    }
  }

  async delete(id: string): Promise<void> {
    await this.raw.delete(id);
  }
}

export interface Tables {
  table<T extends Row = Row>(name: TableName): Table<T>;
}

export function createTables(factory: RawTableFactory): Tables {
  const cache = new Map<string, Table>();
  return {
    table<T extends Row = Row>(name: TableName): Table<T> {
      let table = cache.get(name);
      if (!table) {
        table = new Table(factory(name));
        cache.set(name, table);
      }
      return table as unknown as Table<T>;
    },
  };
}

function statusOf(error: unknown): number | undefined {
  return typeof error === 'object' && error && 'statusCode' in error ? Number(error.statusCode) : undefined;
}

/** OData filter for rows in the default partition whose properties equal the given strings. */
export function buildFilter(filter: Record<string, string>): string {
  const parts = [`PartitionKey eq '${PARTITION}'`];
  for (const [key, value] of Object.entries(filter)) {
    if (!/^[a-z_]+$/.test(key)) throw new Error(`Invalid filter key ${key}`);
    parts.push(`${key} eq '${value.replace(/'/g, "''")}'`);
  }
  return parts.join(' and ');
}

// The JS SDK names the keys partitionKey/rowKey; the rest of this app uses the wire names.
function fromSdk(entity: Entity): Entity {
  const result: Entity = {};
  for (const [key, value] of Object.entries(entity)) {
    if (key === 'etag' || key === 'timestamp' || key.startsWith('odata.')) continue;
    result[key === 'partitionKey' ? 'PartitionKey' : key === 'rowKey' ? 'RowKey' : key] = value;
  }
  return result;
}

function toSdk(entity: Entity): Entity {
  const { PartitionKey, RowKey, ...rest } = entity;
  return { partitionKey: PartitionKey ?? PARTITION, rowKey: RowKey, ...rest };
}

/** RawTable over Azure Table Storage. Creates the table on first write if it doesn't exist. */
export function azureTableFactory(endpoint: string, credential: TokenCredential): RawTableFactory {
  return (name) => {
    const client = new TableClient(endpoint, name, credential);
    let ensured: Promise<void> | undefined;
    const ensure = () => {
      ensured ??= client.createTable().catch((error: unknown) => {
        ensured = undefined;
        if (statusOf(error) !== 409) throw error;
      });
      return ensured;
    };
    const write = async (action: () => Promise<unknown>) => {
      try {
        await action();
      } catch (error) {
        if (statusOf(error) !== 404) throw error;
        await ensure();
        await action();
      }
    };
    return {
      async list(filter = {}, select) {
        const rows: Entity[] = [];

        try {
          for await (const entity of client.listEntities({
            queryOptions: { filter: buildFilter(filter), select: select && ['PartitionKey', 'RowKey', ...select] },
          })) {
            rows.push(fromSdk(entity as TableEntityResult<Entity>));
          }
        } catch (error) {
          if (statusOf(error) === 404) return [];
          throw error;
        }
        return rows;
      },
      async get(rowKey) {
        try {
          const entity = await client.getEntity<Entity>(PARTITION, rowKey);
          return { entity: fromSdk(entity), etag: entity.etag };
        } catch (error) {
          if (statusOf(error) === 404) return null;
          throw error;
        }
      },
      async create(entity) {
        try {
          await write(() => client.createEntity(toSdk(entity) as never));
        } catch (error) {
          if (statusOf(error) === 409) throw new HttpError(409, `${String(entity.RowKey)} already exists.`);
          throw error;
        }
      },
      async merge(entity) {
        await write(() => client.upsertEntity(toSdk(entity) as never, 'Merge'));
      },
      async replace(entity, etag) {
        try {
          await client.updateEntity(toSdk(entity) as never, 'Replace', { etag: etag ?? '*' });
        } catch (error) {
          if (statusOf(error) === 412) throw new HttpError(412, 'The item changed while saving.');
          throw error;
        }
      },
      async delete(rowKey) {
        try {
          await client.deleteEntity(PARTITION, rowKey);
        } catch (error) {
          if (statusOf(error) !== 404) throw error;
        }
      },
    };
  };
}
