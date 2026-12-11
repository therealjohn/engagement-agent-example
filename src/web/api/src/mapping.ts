// Converts between API objects (camelCase) and table entities (snake_case).
// The Python agent reads and writes the same rows, so property names, JSON-encoded
// lists, and omitted nulls must match what it does in engagement/azure_storage.py.

export type Row = Record<string, unknown> & { id: string };
export type Entity = Record<string, unknown>;

export const PARTITION = 'default';

// Properties that hold lists or objects stored as JSON text.
export const JSON_FIELDS = new Set(['owners', 'steps', 'messages']);

const SYSTEM_KEYS = new Set(['PartitionKey', 'RowKey', 'etag', 'timestamp', 'Timestamp']);

export function camelToSnake(key: string): string {
  return key.replace(/[A-Z]/g, (letter) => `_${letter.toLowerCase()}`);
}

export function snakeToCamel(key: string): string {
  return key.replace(/_([a-z0-9])/g, (_, letter: string) => letter.toUpperCase());
}

/** Build a table entity from an API object. Nulls and undefined are omitted. */
export function toEntity(row: Record<string, unknown>, rowKey = row.id as string): Entity {
  const entity: Entity = { PartitionKey: PARTITION, RowKey: rowKey };
  for (const [key, value] of Object.entries(row)) {
    if (value === null || value === undefined) continue;
    entity[camelToSnake(key)] = typeof value === 'object' && !(value instanceof Date) ? JSON.stringify(value) : value;
  }
  return entity;
}

/** Turn a table entity back into an API object. */
export function fromEntity<T extends Row = Row>(entity: Entity): T {
  const row: Record<string, unknown> = {};
  for (const [key, value] of Object.entries(entity)) {
    if (SYSTEM_KEYS.has(key) || key.startsWith('odata.')) continue;
    row[snakeToCamel(key)] = JSON_FIELDS.has(key) ? parseJson(value) : value;
  }
  if (row.id === undefined && typeof entity.RowKey === 'string') row.id = entity.RowKey;
  return row as T;
}

function parseJson(value: unknown): unknown {
  if (typeof value !== 'string') return value;
  try {
    return JSON.parse(value);
  } catch {
    return value;
  }
}
