import { describe, expect, it } from 'vitest';
import { fromEntity, toEntity } from '../src/mapping.js';
import { buildFilter } from '../src/tables.js';
import { memoryTables } from './fakes.js';

describe('entity mapping', () => {
  it('writes snake_case properties, JSON-encodes lists, and omits nulls', () => {
    const entity = toEntity({
      id: 'fup-1', accountId: 'acct-a', description: 'Send deck', due: null, owners: [{ kind: 'me' }], details: undefined,
    });
    expect(entity).toEqual({
      PartitionKey: 'default', RowKey: 'fup-1', id: 'fup-1', account_id: 'acct-a', description: 'Send deck',
      owners: '[{"kind":"me"}]',
    });
  });

  it('reads agent rows back into camelCase objects without table metadata', () => {
    const row = fromEntity({
      PartitionKey: 'default', RowKey: 'fup-1', etag: 'W/"x"', timestamp: '2025-01-01', 'odata.metadata': 'm',
      id: 'fup-1', account_id: 'acct-a', last_engagement: '2025-01-02', owners: '[{"kind":"contact","contactId":"ct-1"}]',
    });
    expect(row).toEqual({ id: 'fup-1', accountId: 'acct-a', lastEngagement: '2025-01-02', owners: [{ kind: 'contact', contactId: 'ct-1' }] });
  });
});

describe('Table.merge', () => {
  it('keeps properties it does not know about and removes cleared ones', async () => {
    const { tables, store, seed } = memoryTables();
    seed('accounts', [{ id: 'acct-a', name: 'A', next_engagement: '2025-02-01', agent_only: 'keep me' }]);
    await tables.table('accounts').merge('acct-a', { summary: 'Doing well' });
    await tables.table('accounts').merge('acct-a', { nextEngagement: null } as never);
    const entity = store('accounts').get('acct-a')!;
    expect(entity.agent_only).toBe('keep me');
    expect(entity.summary).toBe('Doing well');
    expect('next_engagement' in entity).toBe(false);
  });
});

describe('table filter', () => {
  it('quotes values and escapes single quotes', () => {
    expect(buildFilter({ account_id: "acct-o'brien" })).toBe("PartitionKey eq 'default' and account_id eq 'acct-o''brien'");
  });
});