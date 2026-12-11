import { useEffect, useState, type FormEvent } from 'react';
import { Link, useSearchParams } from 'react-router';
import { Pencil, Plus, Search, Trash2 } from 'lucide-react';
import { api, type Bucket, type Label } from '../api';
import {
  ConfirmButton, Dialog, Empty, ErrorBanner, formatDate, Loading, MarkdownText, TabPanel, Tabs,
} from '../components';
import { useAction, useResource } from '../hooks';

// ---------------- Follow-ups ----------------

type FollowUpView = Bucket | 'resolved';
const VIEWS: { id: FollowUpView; label: string }[] = [
  { id: 'mine', label: 'Mine' },
  { id: 'waiting', label: 'Waiting' },
  { id: 'unassigned', label: 'Unassigned' },
  { id: 'resolved', label: 'Resolved' },
];

export function FollowUps() {
  const [params, setParams] = useSearchParams();
  const view = (VIEWS.some((v) => v.id === params.get('view')) ? params.get('view') : 'mine') as FollowUpView;
  const list = useResource(() => (view === 'resolved' ? api.followUps('resolved') : api.followUps('open', view)), [view]);
  return (
    <div className="page">
      <header className="page-header">
        <div>
          <h1>Follow-ups</h1>
          <p className="muted">Mine: you own it. Waiting: someone else owns it. Unassigned: no owner yet.</p>
        </div>
      </header>
      <Tabs<FollowUpView> label="Follow-up views" tabs={VIEWS} value={view} onChange={(next) => setParams({ view: next }, { replace: true })} />
      <TabPanel id={view}>
        <ErrorBanner error={list.error} />
        {list.loading && !list.data && <Loading />}
        {list.data && list.data.length === 0 && <Empty>Nothing here.</Empty>}
        {list.data && list.data.length > 0 && (
          <div className="table-wrap">
            <table className="table">
              <thead>
                <tr>
                  <th scope="col">Follow-up</th>
                  <th scope="col">Customer</th>
                  <th scope="col">{view === 'resolved' ? 'Status' : 'Due'}</th>
                  <th scope="col">Owners</th>
                </tr>
              </thead>
              <tbody>
                {list.data.map((item) => (
                  <tr key={item.id}>
                    <td><Link className="row-link" to={`/customers/${item.accountId}?tab=followups`}>{item.description}</Link></td>
                    <td>{item.customerName}</td>
                    <td>
                      {view === 'resolved'
                        ? `${item.status === 'done' ? 'Resolved' : 'Closed'} ${formatDate(item.completedAt ?? item.closedAt)}`
                        : <span className={item.overdue ? 'due due-overdue' : ''}>{formatDate(item.due)}</span>}
                    </td>
                    <td>{item.ownerNames.join(', ') || <span className="muted">-</span>}</td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        )}
      </TabPanel>
    </div>
  );
}

// ---------------- Stakeholders ----------------

export function Stakeholders() {
  const [query, setQuery] = useState('');
  const [debounced, setDebounced] = useState('');
  useEffect(() => {
    const timer = setTimeout(() => setDebounced(query), 250);
    return () => clearTimeout(timer);
  }, [query]);
  const contacts = useResource(() => api.contacts(debounced), [debounced]);
  return (
    <div className="page">
      <header className="page-header">
        <div>
          <h1>Stakeholders</h1>
          <p className="muted">Search contacts by name, role, topic, or customer.</p>
        </div>
      </header>
      <div className="toolbar">
        <label className="search grow">
          <Search size={16} aria-hidden="true" />
          <span className="sr-only">Search stakeholders</span>
          <input type="search" placeholder="Try security, CTO, or a customer name" value={query} onChange={(e) => setQuery(e.target.value)} autoFocus />
        </label>
      </div>
      <ErrorBanner error={contacts.error} />
      {contacts.loading && !contacts.data && <Loading />}
      {contacts.data && contacts.data.length === 0 && <Empty>No matching contacts.</Empty>}
      {contacts.data && contacts.data.length > 0 && (
        <div className="table-wrap">
          <table className="table">
            <thead>
              <tr>
                <th scope="col">Name</th>
                <th scope="col">Role</th>
                <th scope="col">Customer</th>
                <th scope="col">Topics</th>
                <th scope="col">Email</th>
              </tr>
            </thead>
            <tbody>
              {contacts.data.map((c) => (
                <tr key={c.id}>
                  <td>{c.name}</td>
                  <td>{c.role || <span className="muted">-</span>}</td>
                  <td><Link className="row-link" to={`/customers/${c.accountId}`}>{c.customerName}</Link></td>
                  <td>{c.topics || <span className="muted">-</span>}</td>
                  <td>{c.email ? <a href={`mailto:${c.email}`}>{c.email}</a> : <span className="muted">-</span>}</td>
                </tr>
              ))}
            </tbody>
          </table>
        </div>
      )}
    </div>
  );
}

// ---------------- Reviews ----------------

export function Reviews() {
  const reviews = useResource(() => api.reviews());
  const [params, setParams] = useSearchParams();
  const selected = params.get('name') ?? reviews.data?.[0]?.name;
  const content = useResource(() => (selected ? api.review(selected) : Promise.resolve('')), [selected]);
  return (
    <div className="page">
      <header className="page-header">
        <div>
          <h1>Reviews</h1>
          <p className="muted">Daily review plans the agent saved.</p>
        </div>
      </header>
      <ErrorBanner error={reviews.error} />
      {reviews.loading && !reviews.data && <Loading />}
      {reviews.data && reviews.data.length === 0 && <Empty>No reviews yet. Ask the agent to run today's engagement review.</Empty>}
      {reviews.data && reviews.data.length > 0 && (
        <div className="split">
          <nav className="panel split-list" aria-label="Reviews">
            <ul className="record-list">
              {reviews.data.map((r) => (
                <li key={r.name}>
                  <button
                    type="button"
                    className="record-row record-button"
                    aria-current={r.name === selected ? 'true' : undefined}
                    onClick={() => setParams({ name: r.name }, { replace: true })}
                  >
                    <span className="record-main">
                      <span className="record-title">{reviewTitle(r.name)}</span>
                      <span className="record-meta">{r.name}</span>
                    </span>
                  </button>
                </li>
              ))}
            </ul>
          </nav>
          <article className="panel split-content">
            <ErrorBanner error={content.error} />
            {content.loading && !content.data ? <Loading /> : content.data ? <MarkdownText>{content.data}</MarkdownText> : null}
          </article>
        </div>
      )}
    </div>
  );
}

function reviewTitle(name: string): string {
  const date = /(\d{4}-\d{2}-\d{2})/.exec(name)?.[1];
  return date ? formatDate(date) : name.replace(/\.md$/, '');
}

// ---------------- Labels ----------------

export function Labels() {
  const labels = useResource(() => api.labels());
  const [editing, setEditing] = useState<Label | 'new' | null>(null);
  const action = useAction();
  const current = editing && editing !== 'new' ? editing : undefined;
  const submit = async (event: FormEvent<HTMLFormElement>) => {
    event.preventDefault();
    const form = new FormData(event.currentTarget);
    const input = {
      name: String(form.get('name') ?? '').trim(),
      description: String(form.get('description') ?? '').trim() || undefined,
      color: String(form.get('color') ?? '#303f83'),
    };
    const ok = await action.run(() => (current ? api.updateLabel(current.id, input) : api.createLabel(input)));
    if (ok) {
      setEditing(null);
      await labels.reload();
    }
  };
  return (
    <div className="page">
      <header className="page-header">
        <div>
          <h1>Labels</h1>
          <p className="muted">Industry labels group customers.</p>
        </div>
        <button type="button" className="button button-primary" onClick={() => { action.setError(undefined); setEditing('new'); }}><Plus size={16} /> New label</button>
      </header>
      <ErrorBanner error={labels.error ?? (editing ? undefined : action.error)} />
      {labels.loading && !labels.data && <Loading />}
      {labels.data && labels.data.length === 0 && <Empty>No labels yet.</Empty>}
      {labels.data && labels.data.length > 0 && (
        <ul className="panel record-list">
          {labels.data.map((label) => (
            <li key={label.id} className="record-row">
              <span className="swatch" style={{ background: label.color ?? '#303f83' }} aria-hidden="true" />
              <span className="record-main">
                <span className="record-title">{label.name}</span>
                {label.description && <span className="record-meta">{label.description}</span>}
              </span>
              <button type="button" className="icon-button" aria-label={`Edit ${label.name}`} onClick={() => { action.setError(undefined); setEditing(label); }}><Pencil size={14} /></button>
              <ConfirmButton
                className="icon-button"
                label={<Trash2 size={14} aria-label={`Delete ${label.name}`} />}
                confirm={`Delete label ${label.name}?`}
                onConfirm={async () => { await action.run(() => api.deleteLabel(label.id)); await labels.reload(); }}
              />
            </li>
          ))}
        </ul>
      )}
      <Dialog open={editing !== null} title={current ? `Edit ${current.name}` : 'New label'} onClose={() => setEditing(null)}>
        <form className="form" onSubmit={submit} key={current?.id ?? 'new'}>
          <label className="field">Name<input name="name" required defaultValue={current?.name} autoFocus /></label>
          <label className="field">Description<input name="description" defaultValue={current?.description} /></label>
          <label className="field field-color">Color<input name="color" type="color" defaultValue={current?.color ?? '#303f83'} /></label>
          <ErrorBanner error={action.error} />
          <div className="form-actions">
            <button type="button" className="button" onClick={() => setEditing(null)}>Cancel</button>
            <button type="submit" className="button button-primary" disabled={action.pending}>Save</button>
          </div>
        </form>
      </Dialog>
    </div>
  );
}
