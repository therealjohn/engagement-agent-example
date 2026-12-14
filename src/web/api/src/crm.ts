import type { BlobStore } from './blobs.js';
import { CONTAINERS } from './blobs.js';
import {
  displayOwners, healthOf, isOverdue, ownershipBucket,
  type Account, type Blocker, type Commitment, type Contact, type FollowUp, type Signal,
} from './domain.js';
import type { Row } from './mapping.js';
import type { Tables } from './tables.js';

export interface Label extends Row { name: string; color?: string; description?: string }

export interface Snapshot {
  accounts: Account[];
  labels: Label[];
  blockers: Blocker[];
  followUps: FollowUp[];
  commitments: Commitment[];
  signals: Signal[];
  contacts: Contact[];
}

export async function loadSnapshot(tables: Tables): Promise<Snapshot> {
  const [accounts, labels, blockers, followUps, commitments, signals, contacts] = await Promise.all([
    tables.table<Account>('accounts').list(),
    tables.table<Label>('labels').list(),
    tables.table<Blocker>('blockers').list(),
    tables.table<FollowUp>('followups').list(),
    tables.table<Commitment>('commitments').list(),
    tables.table<Signal>('signals').list(),
    tables.table<Contact>('contacts').list(),
  ]);
  return { accounts, labels, blockers, followUps, commitments, signals, contacts };
}

export function contactNames(contacts: Contact[]): Map<string, string> {
  return new Map(contacts.map((c) => [c.id, c.name]));
}

const byAccount = <T extends { accountId: string }>(rows: T[], id: string) => rows.filter((r) => r.accountId === id);

export function summarize(account: Account, snapshot: Snapshot, today: string) {
  const related = {
    blockers: byAccount(snapshot.blockers, account.id),
    followUps: byAccount(snapshot.followUps, account.id),
    commitments: byAccount(snapshot.commitments, account.id),
    signals: byAccount(snapshot.signals, account.id),
  };
  const open = related.followUps.filter((f) => f.status === 'open');
  return {
    ...account,
    status: account.status ?? 'active',
    health: healthOf(account, related, today),
    openFollowUps: open.length,
    overdueFollowUps: open.filter((f) => isOverdue(f.due, today)).length,
    openBlockers: related.blockers.filter((b) => b.status === 'open').length,
    label: snapshot.labels.find((l) => l.id === account.industryLabelId) ?? null,
  };
}

export function enrichFollowUp(item: FollowUp, names: ReadonlyMap<string, string>, today: string, customerName?: string) {
  return {
    ...item,
    owners: Array.isArray(item.owners) ? item.owners : [],
    ownerNames: displayOwners(item, names),
    bucket: ownershipBucket(item),
    overdue: item.status === 'open' && isOverdue(item.due, today),
    ...(customerName !== undefined ? { customerName } : {}),
  };
}

export function enrichBlocker(item: Blocker, names: ReadonlyMap<string, string>) {
  return { ...item, owners: Array.isArray(item.owners) ? item.owners : [], ownerNames: displayOwners(item, names) };
}

/**
 * Delete a customer and everything that references it. The agent's validation rejects
 * signals and commitments that point at unknown accounts, so nothing can be left behind.
 */
export async function deleteCustomer(tables: Tables, blobs: BlobStore, id: string): Promise<void> {
  const account = await tables.table<Account>('accounts').require(id, 'Customer');
  const followUps = await tables.table('followups').list({ accountId: id });
  for (const followUp of followUps) {
    for (const name of ['followupsteps', 'followupnotes'] as const) {
      const rows = await tables.table(name).list({ followupId: followUp.id });
      await Promise.all(rows.map((row) => tables.table(name).delete(row.id)));
    }
  }
  const attachments = await tables.table<Row & { blob?: string }>('attachments').list({ accountId: id });
  await Promise.all(attachments.filter((a) => a.blob).map((a) => blobs.delete(CONTAINERS.attachments, a.blob!)));
  for (const name of ['signals', 'commitments', 'followups', 'contacts', 'notes', 'blockers', 'attachments'] as const) {
    const rows = await tables.table(name).list({ accountId: id });
    await Promise.all(rows.map((row) => tables.table(name).delete(row.id)));
  }
  if (account.logoBlob) await blobs.delete(CONTAINERS.logos, account.logoBlob);
  await tables.table('accounts').delete(id);
}

export async function deleteFollowUp(tables: Tables, id: string): Promise<void> {
  const steps = tables.table('followupsteps');
  const notes = tables.table('followupnotes');
  const filter = { followupId: id };
  const [itemSteps, itemNotes] = await Promise.all([steps.list(filter), notes.list(filter)]);
  await Promise.all([...itemSteps.map((row) => steps.delete(row.id)), ...itemNotes.map((row) => notes.delete(row.id))]);
  await tables.table('followups').delete(id);
}
