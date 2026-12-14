// Typed fetch client for the web API.

export type Health = 'healthy' | 'watch' | 'at-risk';
export type CustomerStatus = 'active' | 'on-hold' | 'archived';
export type Bucket = 'mine' | 'waiting' | 'unassigned';
export type WorkOwner = { kind: 'me' } | { kind: 'contact'; contactId: string } | { kind: 'person'; name: string };

export interface User { id: string; name: string }

export interface Label { id: string; name: string; color?: string; description?: string }

export interface Customer {
  id: string;
  name: string;
  owner?: string;
  goal?: string;
  lastEngagement?: string;
  nextEngagement?: string;
  status: CustomerStatus;
  milestone?: string;
  targetProductionOn?: string;
  website?: string;
  industrySummary?: string;
  summary?: string;
  industryLabelId?: string;
  logoBlob?: string;
  updatedAt?: string;
  health: Health;
  openFollowUps: number;
  overdueFollowUps: number;
  openBlockers: number;
  label?: Label;
}

export interface Contact { id: string; accountId: string; name: string; role?: string; email?: string; topics?: string; customerName?: string }
export interface Note { id: string; accountId: string; kind: 'note' | 'update'; body: string; occurredOn?: string; createdAt?: string }
export interface Blocker {
  id: string; accountId: string; title: string; details?: string; ask?: string; status: 'open' | 'resolved';
  owners: WorkOwner[]; ownerNames: string[]; createdAt?: string; resolvedAt?: string;
}
export interface Step { id: string; followupId: string; text: string; done: boolean; position: number }
export interface FollowUpNote { id: string; followupId: string; body: string; createdAt?: string }
export interface FollowUp {
  id: string; accountId: string; description: string; details?: string; owner?: string; owners: WorkOwner[]; ownerNames: string[];
  bucket: Bucket; overdue: boolean; due?: string; status: 'open' | 'done' | 'closed'; createdAt?: string; completedAt?: string;
  closedAt?: string; customerName?: string; steps?: Step[]; notes?: FollowUpNote[];
}
export interface Signal { id: string; observedOn: string; metric?: string; value?: number; threshold?: number; description?: string }
export interface Commitment { id: string; owner?: string; due?: string; description?: string; status?: string }
export interface Attachment {
  id: string; accountId: string; kind: 'file' | 'link'; name: string; url?: string; contentType?: string; size?: number; createdAt?: string;
}

export interface CustomerDetail {
  customer: Customer;
  contacts: Contact[];
  notes: Note[];
  blockers: Blocker[];
  followUps: FollowUp[];
  signals: Signal[];
  commitments: Commitment[];
  attachments: Attachment[];
}

export type AttentionGroup = 'blocker' | 'overdue' | 'due-soon' | 'later' | 'undated';
export interface AttentionItem {
  kind: 'blocker' | 'followup'; group: AttentionGroup; id: string; title: string; due?: string; owners: string[];
  customerId: string; customerName: string;
}

export interface AgentState { pausedUntil: string; paused: boolean }
export interface InboxEvent {
  id: string; type: string; origin: string; status: string; receivedAt: string; summary: string;
}
export interface InboxTimer {
  id: string; kind: 'schedule' | 'follow_up'; enabled: boolean; firing: boolean; dueAt: string;
  accountId: string; cron: string; timeZone: string; summary: string;
}
export interface Inbox { events: InboxEvent[]; timers: InboxTimer[]; dailyReview: InboxTimer | null }

export interface Review { name: string; size: number; lastModified: string }
export interface RunCosts {
  days: { date: string; runs: number; inputTokens: number; cachedTokens: number; outputTokens: number }[];
  expensive: {
    id: string; trigger: string; status: string; startedAt: string;
    inputTokens: number; cachedTokens: number; outputTokens: number;
  }[];
}

export interface Thread { id: string; title?: string; accountId?: string; createdAt: string; updatedAt: string }
export interface ToolCall { id: string; name: string; arguments: string; status: 'running' | 'completed' | 'failed'; output?: string; card?: Record<string, unknown> }
export interface ChatMessage { id: string; role: 'user' | 'assistant'; text: string; toolCalls?: ToolCall[] }

export class ApiError extends Error {
  constructor(readonly status: number, message: string) {
    super(message);
  }
}

async function request<T>(method: string, url: string, body?: unknown): Promise<T> {
  const init: RequestInit = { method, headers: { Accept: 'application/json' } };
  if (body instanceof FormData) init.body = body;
  else if (body !== undefined) {
    init.body = JSON.stringify(body);
    init.headers = { ...init.headers, 'Content-Type': 'application/json' };
  }
  const response = await fetch(url, init);
  if (!response.ok) {
    let message = response.statusText || 'Request failed.';
    try {
      const data = (await response.json()) as { error?: string };
      if (data.error) message = data.error;
    } catch {
      // Not JSON.
    }
    throw new ApiError(response.status, message);
  }
  if (response.status === 204) return undefined as T;
  const type = response.headers.get('content-type') ?? '';
  return (type.includes('json') ? response.json() : response.text()) as Promise<T>;
}

const get = <T>(url: string) => request<T>('GET', url);
const post = <T>(url: string, body?: unknown) => request<T>('POST', url, body ?? {});
const patch = <T>(url: string, body: unknown) => request<T>('PATCH', url, body);
const del = (url: string) => request<void>('DELETE', url);
const enc = encodeURIComponent;

export const updateEmailDraft = (id: string, body: string) =>
  patch<{ body: string }>(`/api/email-drafts/${enc(id)}`, { body });
export const readEmailDraft = (id: string) =>
  get<{ body: string; status: string }>(`/api/email-drafts/${enc(id)}`);

export interface ApprovalState {
  status: 'pending' | 'approved' | 'rejected' | 'expired' | 'failed';
  summary: string;
  result: string;
}

export const readApproval = (id: string) => get<ApprovalState>(`/api/actions/${enc(id)}`);
export const decideApproval = (id: string, decision: 'approve' | 'reject') =>
  post<ApprovalState>(`/api/actions/${enc(id)}/${decision}`);

export type CustomerInput = Partial<Omit<Customer, 'id' | 'health' | 'openFollowUps' | 'overdueFollowUps' | 'openBlockers' | 'label'>>;
type Nullable<T> = { [K in keyof T]?: T[K] | null };

export const api = {
  me: () => get<User>('/api/me'),

  customers: () => get<Customer[]>('/api/customers'),
  customer: (id: string) => get<CustomerDetail>(`/api/customers/${enc(id)}`),
  createCustomer: (input: CustomerInput & { name: string }) => post<Customer>('/api/customers', input),
  updateCustomer: (id: string, input: Nullable<CustomerInput>) => patch<Customer>(`/api/customers/${enc(id)}`, input),
  deleteCustomer: (id: string) => del(`/api/customers/${enc(id)}`),
  logoUrl: (customer: { id: string; logoBlob?: string }) =>
    customer.logoBlob ? `/api/customers/${enc(customer.id)}/logo?v=${enc(customer.logoBlob)}` : undefined,
  uploadLogo: (id: string, file: File) => {
    const form = new FormData();
    form.append('file', file);
    return request<Customer>('PUT', `/api/customers/${enc(id)}/logo`, form);
  },
  removeLogo: (id: string) => del(`/api/customers/${enc(id)}/logo`),

  contacts: (q = '') => get<Contact[]>(`/api/contacts?q=${enc(q)}`),
  createContact: (input: Omit<Contact, 'id'>) => post<Contact>('/api/contacts', input),
  updateContact: (id: string, input: Nullable<Omit<Contact, 'id' | 'accountId'>>) => patch<Contact>(`/api/contacts/${enc(id)}`, input),
  deleteContact: (id: string) => del(`/api/contacts/${enc(id)}`),

  createNote: (customerId: string, input: { kind: Note['kind']; body: string; occurredOn?: string }) =>
    post<Note>(`/api/customers/${enc(customerId)}/notes`, input),
  updateNote: (id: string, input: Partial<Pick<Note, 'kind' | 'body' | 'occurredOn'>>) => patch<Note>(`/api/notes/${enc(id)}`, input),
  deleteNote: (id: string) => del(`/api/notes/${enc(id)}`),

  createBlocker: (customerId: string, input: { title: string; details?: string; ask?: string; owners?: WorkOwner[] }) =>
    post<Blocker>(`/api/customers/${enc(customerId)}/blockers`, input),
  updateBlocker: (id: string, input: Nullable<Pick<Blocker, 'title' | 'details' | 'ask' | 'owners' | 'status'>>) =>
    patch<Blocker>(`/api/blockers/${enc(id)}`, input),
  deleteBlocker: (id: string) => del(`/api/blockers/${enc(id)}`),

  followUps: (status: 'open' | 'resolved' | 'all', owner?: Bucket) =>
    get<FollowUp[]>(`/api/followups?status=${status}${owner ? `&owner=${owner}` : ''}`),
  createFollowUp: (customerId: string, input: { description: string; details?: string; due?: string; owners?: WorkOwner[] }) =>
    post<FollowUp>(`/api/customers/${enc(customerId)}/followups`, input),
  updateFollowUp: (id: string, input: Nullable<Pick<FollowUp, 'description' | 'details' | 'due' | 'owners' | 'status'>>) =>
    patch<FollowUp>(`/api/followups/${enc(id)}`, input),
  deleteFollowUp: (id: string) => del(`/api/followups/${enc(id)}`),
  addStep: (followUpId: string, text: string) => post<Step>(`/api/followups/${enc(followUpId)}/steps`, { text }),
  updateStep: (id: string, input: Partial<Pick<Step, 'text' | 'done' | 'position'>>) => patch<Step>(`/api/steps/${enc(id)}`, input),
  deleteStep: (id: string) => del(`/api/steps/${enc(id)}`),
  addFollowUpNote: (followUpId: string, body: string) => post<FollowUpNote>(`/api/followups/${enc(followUpId)}/notes`, { body }),
  deleteFollowUpNote: (id: string) => del(`/api/followup-notes/${enc(id)}`),

  attention: () => get<{ items: AttentionItem[]; counts: Record<AttentionGroup, number> }>('/api/attention'),
  agentState: () => get<AgentState>('/api/agent-state'),
  updatePause: (pausedUntil: string) => patch<AgentState>('/api/agent-state', { pausedUntil }),
  inbox: () => get<Inbox>('/api/inbox'),
  runCosts: () => get<RunCosts>('/api/run-costs'),
  cancelTimer: (id: string) => post<void>(`/api/timers/${enc(id)}/cancel`),
  setDailyReview: (enabled: boolean) => patch<InboxTimer>('/api/timers/daily-review', { enabled }),

  labels: () => get<Label[]>('/api/labels'),
  createLabel: (input: Omit<Label, 'id'>) => post<Label>('/api/labels', input),
  updateLabel: (id: string, input: Partial<Omit<Label, 'id'>>) => patch<Label>(`/api/labels/${enc(id)}`, input),
  deleteLabel: (id: string) => del(`/api/labels/${enc(id)}`),

  uploadAttachment: (customerId: string, file: File) => {
    const form = new FormData();
    form.append('file', file);
    return post<Attachment>(`/api/customers/${enc(customerId)}/attachments`, form);
  },
  addLink: (customerId: string, input: { name: string; url: string }) => post<Attachment>(`/api/customers/${enc(customerId)}/attachments`, input),
  attachmentUrl: (id: string) => `/api/attachments/${enc(id)}/content`,
  deleteAttachment: (id: string) => del(`/api/attachments/${enc(id)}`),

  reviews: () => get<Review[]>('/api/reviews'),
  review: (name: string) => get<string>(`/api/reviews/${enc(name)}`),

  threads: () => get<Thread[]>('/api/threads'),
  createThread: (input: { title?: string; accountId?: string } = {}) => post<Thread>('/api/threads', input),
  renameThread: (id: string, title: string) => patch<Thread>(`/api/threads/${enc(id)}`, { title }),
  deleteThread: (id: string) => del(`/api/threads/${enc(id)}`),
  messages: (id: string) => get<{ thread: Thread; messages: ChatMessage[] }>(`/api/threads/${enc(id)}/messages`),

  dismissMeeting: (id: string) =>
    post<{ status: 'dismissed' | 'already_dismissed' | 'closed' }>(`/api/meeting-requests/${enc(id)}/dismiss`),
};

export type StreamEvent =
  | { event: 'delta'; text: string }
  | ({ event: 'tool' } & ToolCall)
  | { event: 'done' }
  | { event: 'error'; message: string };

/** POST a message and read the Server-Sent Events reply. EventSource can't POST, so parse the stream by hand. */
export async function sendMessage(threadId: string, text: string, onEvent: (event: StreamEvent) => void, signal?: AbortSignal) {
  const response = await fetch(`/api/threads/${enc(threadId)}/messages`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json', Accept: 'text/event-stream' },
    body: JSON.stringify({ text }),
    signal,
  });
  if (!response.ok || !response.body) {
    let message = `The agent request failed (${response.status}).`;
    try {
      message = ((await response.json()) as { error?: string }).error ?? message;
    } catch {
      // Not JSON.
    }
    throw new ApiError(response.status, message);
  }
  const reader = response.body.pipeThrough(new TextDecoderStream()).getReader();
  let buffer = '';
  for (;;) {
    const { value, done } = await reader.read();
    if (done) break;
    buffer += value;
    let boundary: number;
    while ((boundary = buffer.indexOf('\n\n')) >= 0) {
      const block = buffer.slice(0, boundary);
      buffer = buffer.slice(boundary + 2);
      let event = 'message';
      const data: string[] = [];
      for (const line of block.split('\n')) {
        if (line.startsWith('event:')) event = line.slice(6).trim();
        else if (line.startsWith('data:')) data.push(line.slice(5).trimStart());
      }
      if (!data.length) continue;
      onEvent({ event, ...JSON.parse(data.join('\n')) } as StreamEvent);
    }
  }
}
