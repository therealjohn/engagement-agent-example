// Business rules shared by the routes. Keep them small and pure so they're easy to test.

export type WorkOwner =
  | { kind: 'me' }
  | { kind: 'contact'; contactId: string }
  | { kind: 'person'; name: string };

export type Health = 'healthy' | 'watch' | 'at-risk';
export type OwnershipBucket = 'mine' | 'waiting' | 'unassigned';

export interface Account {
  id: string;
  name: string;
  owner?: string;
  goal?: string;
  lastEngagement?: string;
  nextEngagement?: string;
  status?: string;
  milestone?: string;
  targetProductionOn?: string;
  website?: string;
  industrySummary?: string;
  summary?: string;
  industryLabelId?: string;
  logoBlob?: string;
  logoContentType?: string;
  createdAt?: string;
  updatedAt?: string;
  [key: string]: unknown;
}

export interface FollowUp {
  id: string;
  accountId: string;
  description: string;
  details?: string;
  owner?: string;
  owners?: WorkOwner[];
  due?: string;
  status: string;
  createdAt?: string;
  completedAt?: string;
  closedAt?: string;
  updatedAt?: string;
  sourceNoteId?: string;
  [key: string]: unknown;
}

export interface Blocker {
  id: string;
  accountId: string;
  title: string;
  details?: string;
  ask?: string;
  owners?: WorkOwner[];
  status: string;
  createdAt?: string;
  updatedAt?: string;
  resolvedAt?: string;
  [key: string]: unknown;
}

export interface Signal {
  id: string;
  accountId: string;
  observedOn: string;
  metric?: string;
  value?: number;
  threshold?: number;
  description?: string;
  [key: string]: unknown;
}

export interface Commitment {
  id: string;
  accountId: string;
  owner?: string;
  due?: string;
  description?: string;
  status?: string;
  [key: string]: unknown;
}

export interface Contact {
  id: string;
  accountId: string;
  name: string;
  role?: string;
  email?: string;
  topics?: string;
  [key: string]: unknown;
}

/** Today's date as YYYY-MM-DD in UTC. */
export function isoDate(now: Date): string {
  return now.toISOString().slice(0, 10);
}

export function addDays(day: string, days: number): string {
  const date = new Date(`${day}T00:00:00Z`);
  date.setUTCDate(date.getUTCDate() + days);
  return isoDate(date);
}

export function isOverdue(due: string | undefined, today: string): boolean {
  return Boolean(due) && due! < today;
}

/** A signal is negative when its value reached the threshold, as in the agent's review. */
export function isNegativeSignal(signal: Signal): boolean {
  return typeof signal.value === 'number' && typeof signal.threshold === 'number' && signal.value >= signal.threshold;
}

export interface HealthInputs {
  blockers: Blocker[];
  followUps: FollowUp[];
  commitments: Commitment[];
  signals: Signal[];
}

/**
 * at-risk: an open blocker, an overdue open follow-up or commitment, or a negative signal in the last 30 days.
 * watch: no engagement in the last 21 days.
 * healthy: everything else.
 */
export function healthOf(account: Account, related: HealthInputs, today: string): Health {
  const atRisk =
    related.blockers.some((b) => b.status === 'open') ||
    related.followUps.some((f) => f.status === 'open' && isOverdue(f.due, today)) ||
    related.commitments.some((c) => (c.status ?? 'open') === 'open' && isOverdue(c.due, today)) ||
    related.signals.some((s) => s.observedOn >= addDays(today, -30) && isNegativeSignal(s));
  if (atRisk) return 'at-risk';
  if (!account.lastEngagement || account.lastEngagement < addDays(today, -21)) return 'watch';
  return 'healthy';
}

/** Treat missing or malformed owners as an empty list (the agent writes only `owner`). */
export function ownersOf(item: { owners?: unknown }): WorkOwner[] {
  return Array.isArray(item.owners) ? (item.owners as WorkOwner[]) : [];
}

export function ownershipBucket(item: { owners?: unknown; owner?: string }): OwnershipBucket {
  const owners = ownersOf(item);
  if (owners.some((o) => o.kind === 'me')) return 'mine';
  if (owners.length) return 'waiting';
  const legacy = (item.owner ?? '').trim();
  if (!legacy) return 'unassigned';
  return legacy.toLowerCase() === 'me' ? 'mine' : 'waiting';
}

export function ownerNames(owners: WorkOwner[], contacts: ReadonlyMap<string, string>): string[] {
  return owners.map((owner) => {
    if (owner.kind === 'me') return 'Me';
    if (owner.kind === 'person') return owner.name;
    return contacts.get(owner.contactId) ?? 'Unavailable contact';
  });
}

/** The `owner` text the agent reads, derived from structured owners. */
export function ownerDisplay(owners: WorkOwner[], contacts: ReadonlyMap<string, string>): string {
  return ownerNames(owners, contacts).join(', ');
}

/** Names to show for a follow-up or blocker: structured owners first, then the legacy text. */
export function displayOwners(item: { owners?: unknown; owner?: string }, contacts: ReadonlyMap<string, string>): string[] {
  const owners = ownersOf(item);
  if (owners.length) return ownerNames(owners, contacts);
  const legacy = (item.owner ?? '').trim();
  return legacy ? [legacy] : [];
}

export type AttentionGroup = 'blocker' | 'overdue' | 'due-soon' | 'later' | 'undated';
export const DUE_SOON_DAYS = 7;

export function dueGroup(due: string | undefined, today: string): Exclude<AttentionGroup, 'blocker'> {
  if (!due) return 'undated';
  if (due < today) return 'overdue';
  if (due <= addDays(today, DUE_SOON_DAYS)) return 'due-soon';
  return 'later';
}

export interface AttentionItem {
  kind: 'blocker' | 'followup';
  group: AttentionGroup;
  id: string;
  title: string;
  due?: string;
  owners: string[];
  customerId: string;
  customerName: string;
  createdAt?: string;
}

const GROUP_ORDER: AttentionGroup[] = ['blocker', 'overdue', 'due-soon', 'later', 'undated'];

/** Open blockers and open follow-ups on active customers: blockers, then overdue, due soon, later, undated. */
export function buildAttention(
  accounts: Account[],
  blockers: Blocker[],
  followUps: FollowUp[],
  contacts: ReadonlyMap<string, string>,
  today: string,
): AttentionItem[] {
  const active = new Map(accounts.filter((a) => (a.status ?? 'active') === 'active').map((a) => [a.id, a]));
  const items: AttentionItem[] = [];
  for (const blocker of blockers) {
    const account = active.get(blocker.accountId);
    if (!account || blocker.status !== 'open') continue;
    items.push({
      kind: 'blocker', group: 'blocker', id: blocker.id, title: blocker.title,
      owners: displayOwners(blocker, contacts), customerId: account.id, customerName: account.name, createdAt: blocker.createdAt,
    });
  }
  for (const followUp of followUps) {
    const account = active.get(followUp.accountId);
    if (!account || followUp.status !== 'open') continue;
    items.push({
      kind: 'followup', group: dueGroup(followUp.due, today), id: followUp.id, title: followUp.description,
      due: followUp.due, owners: displayOwners(followUp, contacts), customerId: account.id, customerName: account.name,
      createdAt: followUp.createdAt,
    });
  }
  return items.sort((a, b) =>
    GROUP_ORDER.indexOf(a.group) - GROUP_ORDER.indexOf(b.group) ||
    (a.due ?? '').localeCompare(b.due ?? '') ||
    a.customerName.localeCompare(b.customerName) ||
    a.title.localeCompare(b.title));
}

/** `<prefix>-<slug>`, with -2, -3... appended when taken (matches the agent's store.new_id). */
export function newSlugId(prefix: string, label: string, existing: ReadonlySet<string>): string {
  const slug = label.toLowerCase().replace(/[^a-z0-9]+/g, '-').replace(/^-+|-+$/g, '') || prefix;
  let candidate = `${prefix}-${slug}`;
  for (let n = 2; existing.has(candidate); n++) candidate = `${prefix}-${slug}-${n}`;
  return candidate;
}
