import { describe, expect, it } from 'vitest';
import {
  buildAttention, healthOf, ownerDisplay, ownershipBucket, type Account, type Blocker, type FollowUp, type HealthInputs,
} from '../src/domain.js';

const today = '2025-06-15';
const account: Account = { id: 'acct-a', name: 'Alpha', lastEngagement: '2025-06-10' };
const none: HealthInputs = { blockers: [], followUps: [], commitments: [], signals: [] };

describe('healthOf', () => {
  it('is healthy with recent engagement and nothing open', () => {
    expect(healthOf(account, none, today)).toBe('healthy');
  });

  it('is watch when engagement is older than 21 days or missing', () => {
    expect(healthOf({ ...account, lastEngagement: '2025-05-24' }, none, today)).toBe('watch');
    expect(healthOf({ ...account, lastEngagement: '2025-05-25' }, none, today)).toBe('healthy');
    expect(healthOf({ ...account, lastEngagement: undefined }, none, today)).toBe('watch');
  });

  it('is at-risk for open blockers, overdue work, or a recent negative signal', () => {
    const blocker = { id: 'b', accountId: 'acct-a', title: 't', status: 'open' };
    expect(healthOf(account, { ...none, blockers: [blocker] }, today)).toBe('at-risk');
    expect(healthOf(account, { ...none, blockers: [{ ...blocker, status: 'resolved' }] }, today)).toBe('healthy');

    const overdue = { id: 'f', accountId: 'acct-a', description: 'd', status: 'open', due: '2025-06-14' };
    expect(healthOf(account, { ...none, followUps: [overdue] }, today)).toBe('at-risk');
    expect(healthOf(account, { ...none, followUps: [{ ...overdue, status: 'done' }] }, today)).toBe('healthy');
    expect(healthOf(account, { ...none, followUps: [{ ...overdue, due: today }] }, today)).toBe('healthy');
    expect(healthOf(account, { ...none, commitments: [{ id: 'c', accountId: 'acct-a', status: 'open', due: '2025-06-01' }] }, today)).toBe('at-risk');

    const signal = { id: 's', accountId: 'acct-a', observedOn: '2025-06-01', value: 5, threshold: 3 };
    expect(healthOf(account, { ...none, signals: [signal] }, today)).toBe('at-risk');
    expect(healthOf(account, { ...none, signals: [{ ...signal, value: 2 }] }, today)).toBe('healthy');
    expect(healthOf(account, { ...none, signals: [{ ...signal, observedOn: '2025-05-01' }] }, today)).toBe('healthy');
  });
});

describe('ownership', () => {
  const contacts = new Map([['ct-1', 'Dana Ruiz']]);

  it('buckets by structured owners, falling back to the agent owner text', () => {
    expect(ownershipBucket({ owners: [{ kind: 'contact', contactId: 'ct-1' }, { kind: 'me' }] })).toBe('mine');
    expect(ownershipBucket({ owners: [{ kind: 'person', name: 'Sam' }] })).toBe('waiting');
    expect(ownershipBucket({ owners: [] })).toBe('unassigned');
    expect(ownershipBucket({ owner: 'Me' })).toBe('mine');
    expect(ownershipBucket({ owner: 'Priya (Contoso)' })).toBe('waiting');
    expect(ownershipBucket({ owner: '  ' })).toBe('unassigned');
  });

  it('writes the owner display string the agent reads', () => {
    expect(ownerDisplay([{ kind: 'me' }, { kind: 'contact', contactId: 'ct-1' }, { kind: 'person', name: 'Sam Lee' }], contacts))
      .toBe('Me, Dana Ruiz, Sam Lee');
    expect(ownerDisplay([], contacts)).toBe('');
  });
});

describe('buildAttention', () => {
  it('lists open work on active customers: blockers, overdue, due soon, later, undated', () => {
    const accounts: Account[] = [
      { id: 'acct-a', name: 'Alpha', status: 'active' },
      { id: 'acct-b', name: 'Beta' },
      { id: 'acct-z', name: 'Zed', status: 'archived' },
    ];
    const followUp = (id: string, accountId: string, due?: string, status = 'open'): FollowUp =>
      ({ id, accountId, description: id, due, status });
    const followUps = [
      followUp('undated', 'acct-a'),
      followUp('later', 'acct-a', '2025-07-30'),
      followUp('soon-b', 'acct-b', '2025-06-20'),
      followUp('soon-a', 'acct-a', '2025-06-17'),
      followUp('overdue', 'acct-b', '2025-06-01'),
      followUp('done', 'acct-a', '2025-06-01', 'done'),
      followUp('archived', 'acct-z', '2025-06-01'),
    ];
    const blockers: Blocker[] = [
      { id: 'blk', accountId: 'acct-b', title: 'Blocked', status: 'open' },
      { id: 'blk-resolved', accountId: 'acct-a', title: 'Old', status: 'resolved' },
    ];
    const items = buildAttention(accounts, blockers, followUps, new Map(), today);
    expect(items.map((i) => i.id)).toEqual(['blk', 'overdue', 'soon-a', 'soon-b', 'later', 'undated']);
    expect(items.map((i) => i.group)).toEqual(['blocker', 'overdue', 'due-soon', 'due-soon', 'later', 'undated']);
    expect(items[0]).toMatchObject({ customerId: 'acct-b', customerName: 'Beta' });
  });
});
