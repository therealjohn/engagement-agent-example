import { useMemo, useState, type FormEvent, type ReactNode } from 'react';
import { Activity, CircleCheck, FileText, Handshake, ListTodo, Megaphone, Pencil, Trash2 } from 'lucide-react';
import { api, type CustomerDetail, type Note } from '../api';
import { ConfirmButton, Dialog, ErrorBanner, formatDate, MarkdownText, todayIso } from '../components';
import { useAction } from '../hooks';

type Granularity = 'day' | 'month' | 'year';
type FilterKind = 'note' | 'update' | 'signal' | 'commitment' | 'followup';
type EventKind = 'note' | 'update' | 'signal' | 'commitment' | 'followup-created' | 'followup-resolved';

interface TimelineEvent {
  id: string;
  kind: EventKind;
  filter: FilterKind;
  /** Local calendar day, YYYY-MM-DD. */
  day: string;
  /** Sort key within a day (full timestamp when known). */
  at: string;
  label: string;
  tone?: 'danger' | 'good' | 'warn';
  title?: string;
  body?: string;
  meta?: string;
  note?: Note;
}

const FILTERS: { id: FilterKind; label: string }[] = [
  { id: 'note', label: 'Notes' },
  { id: 'update', label: 'Updates' },
  { id: 'signal', label: 'Signals' },
  { id: 'commitment', label: 'Commitments' },
  { id: 'followup', label: 'Follow-ups' },
];

const GRANULARITIES: { id: Granularity; label: string }[] = [
  { id: 'day', label: 'Day' },
  { id: 'month', label: 'Month' },
  { id: 'year', label: 'Year' },
];

const ICONS: Record<EventKind, ReactNode> = {
  note: <FileText size={14} />,
  update: <Megaphone size={14} />,
  signal: <Activity size={14} />,
  commitment: <Handshake size={14} />,
  'followup-created': <ListTodo size={14} />,
  'followup-resolved': <CircleCheck size={14} />,
};

/** YYYY-MM-DD in local time for an ISO timestamp; date-only values pass through. */
function localDay(value?: string): string | undefined {
  if (!value) return undefined;
  if (/^\d{4}-\d{2}-\d{2}$/.test(value)) return value;
  const date = new Date(value);
  if (Number.isNaN(date.getTime())) return undefined;
  const pad = (n: number) => String(n).padStart(2, '0');
  return `${date.getFullYear()}-${pad(date.getMonth() + 1)}-${pad(date.getDate())}`;
}

function buildEvents(data: CustomerDetail): TimelineEvent[] {
  const events: TimelineEvent[] = [];
  for (const note of data.notes) {
    const day = localDay(note.occurredOn) ?? localDay(note.createdAt);
    if (!day) continue;
    events.push({
      id: note.id, kind: note.kind, filter: note.kind, day, at: `${day}${note.createdAt ?? ''}`,
      label: note.kind === 'update' ? 'Update' : 'Note', body: note.body, note,
    });
  }
  for (const s of data.signals) {
    const day = localDay(s.observedOn);
    if (!day) continue;
    const breached = typeof s.value === 'number' && typeof s.threshold === 'number' && s.value >= s.threshold;
    events.push({
      id: s.id, kind: 'signal', filter: 'signal', day, at: day, label: 'Signal', tone: breached ? 'danger' : 'good',
      title: `${s.metric ?? 'Signal'}: ${s.value ?? '-'}${s.threshold !== undefined ? ` (threshold ${s.threshold})` : ''}`,
      body: s.description,
    });
  }
  for (const c of data.commitments) {
    const day = localDay(c.due);
    if (!day) continue;
    events.push({
      id: c.id, kind: 'commitment', filter: 'commitment', day, at: day, label: 'Commitment due',
      tone: c.status === 'done' ? 'good' : day < todayIso() ? 'danger' : 'warn',
      title: c.description, meta: [c.owner, c.status].filter(Boolean).join(' · '),
    });
  }
  for (const f of data.followUps) {
    const created = localDay(f.createdAt);
    if (created) {
      events.push({
        id: `${f.id}-created`, kind: 'followup-created', filter: 'followup', day: created, at: `${created}${f.createdAt}`,
        label: 'Follow-up created', title: f.description, meta: f.ownerNames.join(', ') || f.owner,
      });
    }
    const resolvedAt = f.status === 'done' ? f.completedAt : f.status === 'closed' ? f.closedAt : undefined;
    const resolved = localDay(resolvedAt);
    if (resolved) {
      events.push({
        id: `${f.id}-resolved`, kind: 'followup-resolved', filter: 'followup', day: resolved, at: `${resolved}${resolvedAt}`,
        label: f.status === 'done' ? 'Follow-up resolved' : 'Follow-up closed', tone: 'good', title: f.description,
      });
    }
  }
  return events.sort((a, b) => (a.at < b.at ? 1 : a.at > b.at ? -1 : 0));
}

const KEY_LENGTH: Record<Granularity, number> = { day: 10, month: 7, year: 4 };

function groupLabel(key: string, granularity: Granularity): string {
  if (granularity === 'year') return key;
  const date = new Date(granularity === 'month' ? `${key}-01T00:00:00` : `${key}T00:00:00`);
  return granularity === 'month'
    ? date.toLocaleDateString(undefined, { month: 'long', year: 'numeric' })
    : date.toLocaleDateString(undefined, { weekday: 'short', month: 'short', day: 'numeric', year: 'numeric' });
}

export function ActivityTab({ data, reload }: { data: CustomerDetail; reload: () => Promise<void> }) {
  const action = useAction();
  const [editing, setEditing] = useState<Note | null>(null);
  const [granularity, setGranularity] = useState<Granularity>('month');
  const [period, setPeriod] = useState('');
  const [kinds, setKinds] = useState<Set<FilterKind>>(() => new Set(FILTERS.map((f) => f.id)));

  const events = useMemo(() => buildEvents(data), [data]);
  const years = useMemo(() => [...new Set(events.map((e) => e.day.slice(0, 4)))].sort().reverse(), [events]);
  const shown = events.filter((e) => kinds.has(e.filter) && (!period || e.day.startsWith(period)));
  const groups: { key: string; events: TimelineEvent[] }[] = [];
  for (const event of shown) {
    const key = event.day.slice(0, KEY_LENGTH[granularity]);
    const last = groups[groups.length - 1];
    if (last?.key === key) last.events.push(event);
    else groups.push({ key, events: [event] });
  }

  const toggleKind = (kind: FilterKind) => setKinds((current) => {
    const next = new Set(current);
    if (next.has(kind)) next.delete(kind);
    else next.add(kind);
    return next;
  });

  const noteInput = (form: FormData) => ({
    kind: String(form.get('kind')) as Note['kind'],
    body: String(form.get('body') ?? '').trim(),
    occurredOn: String(form.get('occurredOn') ?? '') || undefined,
  });
  const create = async (event: FormEvent<HTMLFormElement>) => {
    event.preventDefault();
    const formElement = event.currentTarget;
    const ok = await action.run(() => api.createNote(data.customer.id, noteInput(new FormData(formElement))));
    if (ok) {
      formElement.reset();
      await reload();
    }
  };
  const save = async (event: FormEvent<HTMLFormElement>) => {
    event.preventDefault();
    if (!editing) return;
    const ok = await action.run(() => api.updateNote(editing.id, noteInput(new FormData(event.currentTarget))));
    if (ok) {
      setEditing(null);
      await reload();
    }
  };

  return (
    <div className="stack activity">
      <section className="panel" aria-labelledby="add-note-title">
        <h2 id="add-note-title" className="panel-title">Add a note or update</h2>
        <form className="form" onSubmit={create}>
          <div className="field-row">
            <label className="field">
              Kind
              <select name="kind" defaultValue="note">
                <option value="note">Note</option>
                <option value="update">Update</option>
              </select>
            </label>
            <label className="field">Date<input name="occurredOn" type="date" defaultValue={todayIso()} /></label>
          </div>
          <label className="field">Body (Markdown)<textarea name="body" rows={3} required /></label>
          <ErrorBanner error={editing ? undefined : action.error} />
          <div className="form-actions"><button type="submit" className="button button-primary" disabled={action.pending}>Save</button></div>
        </form>
      </section>

      <section className="panel" aria-labelledby="timeline-title">
        <div className="panel-header">
          <h2 id="timeline-title" className="panel-title">Timeline</h2>
          <span className="muted timeline-count" aria-live="polite">
            {shown.length} of {events.length} {events.length === 1 ? 'event' : 'events'}
          </span>
        </div>
        <div className="timeline-filters">
          <div className="segmented segmented-inline" role="radiogroup" aria-label="Group by">
            {GRANULARITIES.map((g) => (
              <button
                key={g.id}
                type="button"
                role="radio"
                aria-checked={granularity === g.id}
                className={`segment${granularity === g.id ? ' is-active' : ''}`}
                onClick={() => { setGranularity(g.id); setPeriod(''); }}
              >
                {g.label}
              </button>
            ))}
          </div>
          <PeriodPicker granularity={granularity} value={period} years={years} onChange={setPeriod} />
          <div className="chip-row" role="group" aria-label="Show event kinds">
            {FILTERS.map((f) => (
              <button key={f.id} type="button" className="chip" aria-pressed={kinds.has(f.id)} onClick={() => toggleKind(f.id)}>
                {f.label}
              </button>
            ))}
          </div>
        </div>

        {shown.length === 0 ? (
          <p className="muted">{events.length === 0 ? 'No activity yet.' : 'No events match these filters.'}</p>
        ) : (
          <div className="timeline">
            {groups.map((group) => (
              <section key={group.key} className="timeline-group" aria-label={groupLabel(group.key, granularity)}>
                <h3 className="timeline-heading">{groupLabel(group.key, granularity)}</h3>
                <ol className="timeline-list">
                  {group.events.map((event) => (
                    <li key={event.id} className={`timeline-event kind-${event.kind}${event.tone ? ` tone-${event.tone}` : ''}`}>
                      <span className="timeline-marker" aria-hidden="true">{ICONS[event.kind]}</span>
                      <div className="timeline-content">
                        <div className="timeline-meta">
                          <time dateTime={event.day}>{formatDate(event.day)}</time>
                          <span className="timeline-chip">{event.label}</span>
                          {event.meta && <span>{event.meta}</span>}
                          {event.note && (
                            <span className="timeline-actions">
                              <button type="button" className="icon-button" aria-label="Edit note" onClick={() => { action.setError(undefined); setEditing(event.note!); }}>
                                <Pencil size={14} />
                              </button>
                              <ConfirmButton
                                className="icon-button"
                                label={<Trash2 size={14} aria-label="Delete note" />}
                                confirm="Delete this note?"
                                onConfirm={async () => { await action.run(() => api.deleteNote(event.note!.id)); await reload(); }}
                              />
                            </span>
                          )}
                        </div>
                        {event.title && <div className="timeline-title">{event.title}</div>}
                        {event.body && (event.note ? <MarkdownText>{event.body}</MarkdownText> : <p className="timeline-text">{event.body}</p>)}
                      </div>
                    </li>
                  ))}
                </ol>
              </section>
            ))}
          </div>
        )}
      </section>

      <Dialog open={editing !== null} title="Edit note" onClose={() => setEditing(null)} wide>
        {editing && (
          <form className="form" onSubmit={save} key={editing.id}>
            <div className="field-row">
              <label className="field">
                Kind
                <select name="kind" defaultValue={editing.kind}>
                  <option value="note">Note</option>
                  <option value="update">Update</option>
                </select>
              </label>
              <label className="field">Date<input name="occurredOn" type="date" defaultValue={editing.occurredOn} /></label>
            </div>
            <label className="field">Body (Markdown)<textarea name="body" rows={8} required defaultValue={editing.body} /></label>
            <ErrorBanner error={action.error} />
            <div className="form-actions">
              <button type="button" className="button" onClick={() => setEditing(null)}>Cancel</button>
              <button type="submit" className="button button-primary" disabled={action.pending}>Save</button>
            </div>
          </form>
        )}
      </Dialog>
    </div>
  );
}

function PeriodPicker({ granularity, value, years, onChange }: {
  granularity: Granularity; value: string; years: string[]; onChange: (value: string) => void;
}) {
  if (granularity === 'year') {
    return (
      <label className="field-inline">
        Year
        <select value={value} onChange={(e) => onChange(e.target.value)}>
          <option value="">All years</option>
          {years.map((y) => <option key={y} value={y}>{y}</option>)}
        </select>
      </label>
    );
  }
  return (
    <span className="field-inline">
      <label className="field-inline">
        {granularity === 'month' ? 'Month' : 'Date'}
        <input type={granularity === 'month' ? 'month' : 'date'} value={value} onChange={(e) => onChange(e.target.value)} />
      </label>
      {value && <button type="button" className="button button-quiet" onClick={() => onChange('')}>Show all</button>}
    </span>
  );
}
