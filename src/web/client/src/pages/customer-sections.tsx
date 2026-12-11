import { useState, type FormEvent, type ReactNode } from 'react';
import {
  Check, ChevronDown, ExternalLink, Link2, Paperclip, Pencil, Plus, RotateCcw, Trash2, Upload, X,
} from 'lucide-react';
import {
  api, type Blocker, type Contact, type Customer, type CustomerDetail, type FollowUp, type WorkOwner,
} from '../api';
import {
  ConfirmButton, Dialog, Empty, ErrorBanner, formatDate, MarkdownText, OwnersPicker, relativeTime,
} from '../components';
import { useAction } from '../hooks';

interface SectionProps {
  data: CustomerDetail;
  reload: () => Promise<void>;
}

const formValue = (form: FormData, key: string) => String(form.get(key) ?? '').trim();

function Section({ title, action, children }: { title: string; action?: ReactNode; children: ReactNode }) {
  const id = `section-${title.toLowerCase().replace(/\W+/g, '-')}`;
  return (
    <section className="panel" aria-labelledby={id}>
      <div className="panel-header">
        <h2 id={id} className="panel-title">{title}</h2>
        {action}
      </div>
      {children}
    </section>
  );
}

// ---------------- Overview ----------------

export function OverviewTab({ data, reload, update }: SectionProps & {
  update: (patch: Parameters<typeof api.updateCustomer>[1]) => Promise<void>;
}) {
  return (
    <div className="overview-grid">
      <div className="stack">
        <TakeawayCard customer={data.customer} update={update} />
        <DetailsCard customer={data.customer} update={update} />
        <BlockersCard data={data} reload={reload} />
      </div>
      <div className="stack">
        <ContactsCard data={data} reload={reload} />
        <AttachmentsCard data={data} reload={reload} />
      </div>
    </div>
  );
}

function TakeawayCard({ customer, update }: { customer: Customer; update: (patch: { summary: string | null }) => Promise<void> }) {
  const [editing, setEditing] = useState(false);
  const [text, setText] = useState('');
  return (
    <Section
      title="Takeaway"
      action={!editing && (
        <button type="button" className="button button-quiet" onClick={() => { setText(customer.summary ?? ''); setEditing(true); }}>
          <Pencil size={14} /> Edit
        </button>
      )}
    >
      {editing ? (
        <form
          className="form"
          onSubmit={async (e) => {
            e.preventDefault();
            await update({ summary: text.trim() || null });
            setEditing(false);
          }}
        >
          <label className="sr-only" htmlFor="takeaway">Takeaway</label>
          <textarea id="takeaway" rows={6} value={text} onChange={(e) => setText(e.target.value)} autoFocus />
          <div className="form-actions">
            <button type="button" className="button" onClick={() => setEditing(false)}>Cancel</button>
            <button type="submit" className="button button-primary">Save</button>
          </div>
        </form>
      ) : customer.summary ? <MarkdownText>{customer.summary}</MarkdownText> : <p className="muted">No takeaway yet.</p>}
    </Section>
  );
}

function DetailsCard({ customer, update }: { customer: Customer; update: (patch: Parameters<typeof api.updateCustomer>[1]) => Promise<void> }) {
  const [editing, setEditing] = useState(false);
  const submit = async (event: FormEvent<HTMLFormElement>) => {
    event.preventDefault();
    const form = new FormData(event.currentTarget);
    const v = (key: string) => formValue(form, key) || null;
    await update({
      name: formValue(form, 'name') || customer.name,
      goal: v('goal'), milestone: v('milestone'), targetProductionOn: v('targetProductionOn'), owner: v('owner'),
      website: v('website'), lastEngagement: v('lastEngagement'), nextEngagement: v('nextEngagement'), industrySummary: v('industrySummary'),
    });
    setEditing(false);
  };
  const rows: [string, ReactNode][] = [
    ['Goal', customer.goal],
    ['Milestone', customer.milestone],
    ['Target production', customer.targetProductionOn && formatDate(customer.targetProductionOn)],
    ['Owner', customer.owner],
    ['Last engagement', customer.lastEngagement && formatDate(customer.lastEngagement)],
    ['Next engagement', customer.nextEngagement && formatDate(customer.nextEngagement)],
  ];
  return (
    <Section title="Details" action={<button type="button" className="button button-quiet" onClick={() => setEditing(true)}><Pencil size={14} /> Edit</button>}>
      <dl className="details">
        {rows.map(([label, value]) => (
          <div key={label}><dt>{label}</dt><dd>{value || <span className="muted">-</span>}</dd></div>
        ))}
      </dl>
      {customer.industrySummary && (
        <>
          <h3 className="subheading">Industry</h3>
          <MarkdownText>{customer.industrySummary}</MarkdownText>
        </>
      )}
      <Dialog open={editing} title="Edit details" onClose={() => setEditing(false)} wide>
        <form className="form" onSubmit={submit}>
          <label className="field">Name<input name="name" defaultValue={customer.name} required /></label>
          <label className="field">Website<input name="website" type="url" defaultValue={customer.website} placeholder="https://" /></label>
          <label className="field">Goal<textarea name="goal" rows={3} defaultValue={customer.goal} /></label>
          <div className="field-row">
            <label className="field">Milestone<input name="milestone" defaultValue={customer.milestone} /></label>
            <label className="field">Target production<input name="targetProductionOn" type="date" defaultValue={customer.targetProductionOn} /></label>
          </div>
          <div className="field-row">
            <label className="field">Last engagement<input name="lastEngagement" type="date" defaultValue={customer.lastEngagement} /></label>
            <label className="field">Next engagement<input name="nextEngagement" type="date" defaultValue={customer.nextEngagement} /></label>
          </div>
          <label className="field">Owner<input name="owner" defaultValue={customer.owner} /></label>
          <label className="field">Industry summary<textarea name="industrySummary" rows={4} defaultValue={customer.industrySummary} /></label>
          <div className="form-actions">
            <button type="button" className="button" onClick={() => setEditing(false)}>Cancel</button>
            <button type="submit" className="button button-primary">Save</button>
          </div>
        </form>
      </Dialog>
    </Section>
  );
}

function ContactsCard({ data, reload }: SectionProps) {
  const [editing, setEditing] = useState<Contact | 'new' | null>(null);
  const action = useAction();
  const submit = async (event: FormEvent<HTMLFormElement>) => {
    event.preventDefault();
    const form = new FormData(event.currentTarget);
    const fields = { name: formValue(form, 'name'), role: formValue(form, 'role') || null, email: formValue(form, 'email') || null, topics: formValue(form, 'topics') || null };
    const ok = await action.run(() => editing === 'new'
      ? api.createContact({ accountId: data.customer.id, name: fields.name, role: fields.role ?? undefined, email: fields.email ?? undefined, topics: fields.topics ?? undefined })
      : api.updateContact((editing as Contact).id, fields));
    if (ok) {
      setEditing(null);
      await reload();
    }
  };
  const current = editing && editing !== 'new' ? editing : undefined;
  return (
    <Section title="Contacts" action={<button type="button" className="button button-quiet" onClick={() => setEditing('new')}><Plus size={14} /> Add</button>}>
      {data.contacts.length === 0 && <p className="muted">No contacts yet.</p>}
      <ul className="record-list">
        {data.contacts.map((contact) => (
          <li key={contact.id} className="record-row">
            <span className="record-main">
              <span className="record-title">{contact.name}</span>
              <span className="record-meta">{[contact.role, contact.email].filter(Boolean).join(' - ')}</span>
              {contact.topics && <span className="record-meta">Topics: {contact.topics}</span>}
            </span>
            <button type="button" className="icon-button" aria-label={`Edit ${contact.name}`} onClick={() => setEditing(contact)}><Pencil size={14} /></button>
            <ConfirmButton
              className="icon-button"
              label={<Trash2 size={14} aria-label={`Delete ${contact.name}`} />}
              confirm={`Delete ${contact.name}?`}
              onConfirm={async () => { await action.run(() => api.deleteContact(contact.id)); await reload(); }}
            />
          </li>
        ))}
      </ul>
      <Dialog open={editing !== null} title={current ? `Edit ${current.name}` : 'Add contact'} onClose={() => setEditing(null)}>
        <form className="form" onSubmit={submit} key={current?.id ?? 'new'}>
          <label className="field">Name<input name="name" required defaultValue={current?.name} autoFocus /></label>
          <label className="field">Role<input name="role" defaultValue={current?.role} /></label>
          <label className="field">Email<input name="email" type="email" defaultValue={current?.email} /></label>
          <label className="field">Topics<input name="topics" defaultValue={current?.topics} placeholder="Comma-separated, e.g. security, pricing" /></label>
          <ErrorBanner error={action.error} />
          <div className="form-actions">
            <button type="button" className="button" onClick={() => setEditing(null)}>Cancel</button>
            <button type="submit" className="button button-primary" disabled={action.pending}>Save</button>
          </div>
        </form>
      </Dialog>
    </Section>
  );
}

function BlockersCard({ data, reload }: SectionProps) {
  const [adding, setAdding] = useState(false);
  const [owners, setOwners] = useState<WorkOwner[]>([]);
  const [showResolved, setShowResolved] = useState(false);
  const action = useAction();
  const open = data.blockers.filter((b) => b.status === 'open');
  const resolved = data.blockers.filter((b) => b.status !== 'open');
  const submit = async (event: FormEvent<HTMLFormElement>) => {
    event.preventDefault();
    const form = new FormData(event.currentTarget);
    const ok = await action.run(() => api.createBlocker(data.customer.id, {
      title: formValue(form, 'title'), details: formValue(form, 'details') || undefined, ask: formValue(form, 'ask') || undefined, owners,
    }));
    if (ok) {
      setAdding(false);
      setOwners([]);
      await reload();
    }
  };
  const setStatus = async (blocker: Blocker, status: Blocker['status']) => {
    await action.run(() => api.updateBlocker(blocker.id, { status }));
    await reload();
  };
  const row = (blocker: Blocker) => (
    <li key={blocker.id} className={`record-row${blocker.status === 'open' ? '' : ' is-resolved'}`}>
      <span className={`record-status ${blocker.status === 'open' ? 'status-danger' : 'status-done'}`} aria-hidden="true" />
      <span className="record-main">
        <span className="record-title">{blocker.title}</span>
        {blocker.details && <span className="record-meta">{blocker.details}</span>}
        {blocker.ask && <span className="record-meta">Ask: {blocker.ask}</span>}
        <span className="record-meta">
          {blocker.ownerNames.length ? `Owners: ${blocker.ownerNames.join(', ')}` : 'No owner'}
          {blocker.resolvedAt ? ` - resolved ${formatDate(blocker.resolvedAt)}` : ''}
        </span>
      </span>
      {blocker.status === 'open'
        ? <button type="button" className="button button-quiet" onClick={() => setStatus(blocker, 'resolved')}><Check size={14} /> Resolve</button>
        : <button type="button" className="button button-quiet" onClick={() => setStatus(blocker, 'open')}><RotateCcw size={14} /> Reopen</button>}
      <ConfirmButton
        className="icon-button"
        label={<Trash2 size={14} aria-label="Delete blocker" />}
        confirm={`Delete blocker "${blocker.title}"?`}
        onConfirm={async () => { await action.run(() => api.deleteBlocker(blocker.id)); await reload(); }}
      />
    </li>
  );
  return (
    <Section title="Blockers" action={<button type="button" className="button button-quiet" onClick={() => setAdding(true)}><Plus size={14} /> Add</button>}>
      <ErrorBanner error={action.error} />
      {open.length === 0 && <p className="muted">No open blockers.</p>}
      <ul className="record-list">{open.map(row)}</ul>
      {resolved.length > 0 && (
        <button type="button" className="button button-quiet" aria-expanded={showResolved} onClick={() => setShowResolved(!showResolved)}>
          <ChevronDown size={14} className={showResolved ? 'rotate' : ''} /> {resolved.length} resolved
        </button>
      )}
      {showResolved && <ul className="record-list">{resolved.map(row)}</ul>}
      <Dialog open={adding} title="Add blocker" onClose={() => setAdding(false)}>
        <form className="form" onSubmit={submit}>
          <label className="field">Title<input name="title" required autoFocus /></label>
          <label className="field">Details<textarea name="details" rows={3} /></label>
          <label className="field">Ask<input name="ask" placeholder="What would unblock this?" /></label>
          <OwnersPicker value={owners} onChange={setOwners} contacts={data.contacts} />
          <div className="form-actions">
            <button type="button" className="button" onClick={() => setAdding(false)}>Cancel</button>
            <button type="submit" className="button button-primary" disabled={action.pending}>Add blocker</button>
          </div>
        </form>
      </Dialog>
    </Section>
  );
}

function AttachmentsCard({ data, reload }: SectionProps) {
  const [linking, setLinking] = useState(false);
  const action = useAction();
  const upload = async (file: File) => {
    if (await action.run(() => api.uploadAttachment(data.customer.id, file))) await reload();
  };
  const addLink = async (event: FormEvent<HTMLFormElement>) => {
    event.preventDefault();
    const form = new FormData(event.currentTarget);
    if (await action.run(() => api.addLink(data.customer.id, { name: formValue(form, 'name'), url: formValue(form, 'url') }))) {
      setLinking(false);
      await reload();
    }
  };
  return (
    <Section
      title="Attachments"
      action={(
        <div className="button-row">
          <label className="button button-quiet">
            <Upload size={14} /> Upload
            <input type="file" className="sr-only" onChange={(e) => { const f = e.target.files?.[0]; if (f) void upload(f); e.target.value = ''; }} />
          </label>
          <button type="button" className="button button-quiet" onClick={() => setLinking(true)}><Link2 size={14} /> Link</button>
        </div>
      )}
    >
      <ErrorBanner error={action.error} />
      {action.pending && <p className="muted" role="status">Uploading...</p>}
      {data.attachments.length === 0 && <p className="muted">No files or links.</p>}
      <ul className="record-list">
        {data.attachments.map((item) => (
          <li key={item.id} className="record-row">
            {item.kind === 'link' ? <Link2 size={16} aria-hidden="true" /> : <Paperclip size={16} aria-hidden="true" />}
            <span className="record-main">
              <a className="record-title" href={item.kind === 'link' ? item.url : api.attachmentUrl(item.id)} target="_blank" rel="noreferrer noopener">
                {item.name} {item.kind === 'link' && <ExternalLink size={12} aria-hidden="true" />}
              </a>
              <span className="record-meta">
                {item.kind === 'link' ? item.url : `${formatSize(item.size)} - ${item.contentType ?? 'file'}`}
              </span>
            </span>
            <ConfirmButton
              className="icon-button"
              label={<Trash2 size={14} aria-label={`Delete ${item.name}`} />}
              confirm={`Delete ${item.name}?`}
              onConfirm={async () => { await action.run(() => api.deleteAttachment(item.id)); await reload(); }}
            />
          </li>
        ))}
      </ul>
      <Dialog open={linking} title="Add link" onClose={() => setLinking(false)}>
        <form className="form" onSubmit={addLink}>
          <label className="field">Name<input name="name" required autoFocus /></label>
          <label className="field">URL<input name="url" type="url" required placeholder="https://" /></label>
          <div className="form-actions">
            <button type="button" className="button" onClick={() => setLinking(false)}>Cancel</button>
            <button type="submit" className="button button-primary">Add link</button>
          </div>
        </form>
      </Dialog>
    </Section>
  );
}

function formatSize(bytes?: number): string {
  if (bytes === undefined) return '';
  if (bytes < 1024) return `${bytes} B`;
  if (bytes < 1024 * 1024) return `${(bytes / 1024).toFixed(0)} KB`;
  return `${(bytes / 1024 / 1024).toFixed(1)} MB`;
}

// ---------------- Follow-ups ----------------

export function FollowUpsTab({ data, reload }: SectionProps) {
  const [showResolved, setShowResolved] = useState(false);
  const [owners, setOwners] = useState<WorkOwner[]>([]);
  const action = useAction();
  const open = data.followUps.filter((f) => f.status === 'open');
  const resolved = data.followUps.filter((f) => f.status !== 'open');
  const create = async (event: FormEvent<HTMLFormElement>) => {
    event.preventDefault();
    const formElement = event.currentTarget;
    const form = new FormData(formElement);
    const ok = await action.run(() => api.createFollowUp(data.customer.id, {
      description: formValue(form, 'description'), due: formValue(form, 'due') || undefined, owners,
    }));
    if (ok) {
      formElement.reset();
      setOwners([]);
      await reload();
    }
  };
  return (
    <div className="stack">
      <Section title="New follow-up">
        <form className="form" onSubmit={create}>
          <div className="field-row">
            <label className="field grow">What needs to happen<input name="description" required /></label>
            <label className="field">Due<input name="due" type="date" /></label>
          </div>
          <OwnersPicker value={owners} onChange={setOwners} contacts={data.contacts} />
          <ErrorBanner error={action.error} />
          <div className="form-actions">
            <button type="submit" className="button button-primary" disabled={action.pending}><Plus size={14} /> Add follow-up</button>
          </div>
        </form>
      </Section>
      {open.length === 0 && <Empty>No open follow-ups.</Empty>}
      {open.map((item) => <FollowUpCard key={item.id} item={item} contacts={data.contacts} reload={reload} />)}
      {resolved.length > 0 && (
        <button type="button" className="button button-quiet align-start" aria-expanded={showResolved} onClick={() => setShowResolved(!showResolved)}>
          <ChevronDown size={14} className={showResolved ? 'rotate' : ''} /> {resolved.length} resolved or closed
        </button>
      )}
      {showResolved && resolved.map((item) => <FollowUpCard key={item.id} item={item} contacts={data.contacts} reload={reload} />)}
    </div>
  );
}

function FollowUpCard({ item, contacts, reload }: { item: FollowUp; contacts: Contact[]; reload: () => Promise<void> }) {
  const [expanded, setExpanded] = useState(false);
  const [editingOwners, setEditingOwners] = useState(false);
  const [owners, setOwners] = useState<WorkOwner[]>(item.owners);
  const [step, setStep] = useState('');
  const [note, setNote] = useState('');
  const action = useAction();
  const run = async (fn: () => Promise<unknown>) => {
    await action.run(fn);
    await reload();
  };
  const steps = item.steps ?? [];
  const notes = item.notes ?? [];
  const doneSteps = steps.filter((s) => s.done).length;
  const statusLabel = item.status === 'done' ? 'Resolved' : item.status === 'closed' ? 'Closed' : item.overdue ? 'Overdue' : 'Open';

  return (
    <article className={`panel followup${item.status === 'open' ? '' : ' is-resolved'}`}>
      <div className="followup-head">
        <span className={`record-status ${item.status !== 'open' ? 'status-done' : item.overdue ? 'status-warn' : 'status-open'}`} aria-hidden="true" />
        <div className="record-main">
          <h3 className="record-title">{item.description}</h3>
          <span className="record-meta">
            {statusLabel}
            {item.due && <> - due {formatDate(item.due)}</>}
            {' - '}{item.ownerNames.length ? item.ownerNames.join(', ') : 'Unassigned'}
            {steps.length > 0 && <> - {doneSteps}/{steps.length} steps</>}
          </span>
        </div>
        <div className="button-row">
          {item.status === 'open' ? (
            <>
              <button type="button" className="button button-quiet" onClick={() => run(() => api.updateFollowUp(item.id, { status: 'done' }))}><Check size={14} /> Resolve</button>
              <button type="button" className="button button-quiet" onClick={() => run(() => api.updateFollowUp(item.id, { status: 'closed' }))}><X size={14} /> Close</button>
            </>
          ) : (
            <button type="button" className="button button-quiet" onClick={() => run(() => api.updateFollowUp(item.id, { status: 'open' }))}><RotateCcw size={14} /> Reopen</button>
          )}
          <button type="button" className="icon-button" aria-expanded={expanded} aria-label={expanded ? 'Hide details' : 'Show details'} onClick={() => setExpanded(!expanded)}>
            <ChevronDown size={16} className={expanded ? 'rotate' : ''} />
          </button>
        </div>
      </div>
      <ErrorBanner error={action.error} />
      {expanded && (
        <div className="followup-body">
          <div className="field-row">
            <label className="field">
              Due
              <input type="date" defaultValue={item.due} onChange={(e) => run(() => api.updateFollowUp(item.id, { due: e.target.value || null }))} />
            </label>
          </div>

          {editingOwners ? (
            <div className="stack-tight">
              <OwnersPicker value={owners} onChange={setOwners} contacts={contacts} />
              <div className="form-actions">
                <button type="button" className="button" onClick={() => { setOwners(item.owners); setEditingOwners(false); }}>Cancel</button>
                <button type="button" className="button button-primary" onClick={async () => { await run(() => api.updateFollowUp(item.id, { owners })); setEditingOwners(false); }}>Save owners</button>
              </div>
            </div>
          ) : (
            <p className="record-meta">
              Owners: {item.ownerNames.join(', ') || 'none'}{' '}
              <button type="button" className="link-button" onClick={() => { setOwners(item.owners); setEditingOwners(true); }}>Change</button>
            </p>
          )}
          {item.details && <MarkdownText>{item.details}</MarkdownText>}

          <h4 className="subheading">Steps</h4>
          <ul className="checklist">
            {steps.map((s) => (
              <li key={s.id}>
                <label>
                  <input type="checkbox" checked={s.done} onChange={(e) => run(() => api.updateStep(s.id, { done: e.target.checked }))} />
                  <span className={s.done ? 'is-done' : ''}>{s.text}</span>
                </label>
                <button type="button" className="icon-button" aria-label={`Delete step ${s.text}`} onClick={() => run(() => api.deleteStep(s.id))}><Trash2 size={12} /></button>
              </li>
            ))}
          </ul>
          <form className="inline-form" onSubmit={async (e) => { e.preventDefault(); if (step.trim()) { await run(() => api.addStep(item.id, step.trim())); setStep(''); } }}>
            <input aria-label="New step" placeholder="Add a step" value={step} onChange={(e) => setStep(e.target.value)} />
            <button type="submit" className="button" disabled={!step.trim()}>Add</button>
          </form>

          <h4 className="subheading">Notes</h4>
          <ul className="note-list">
            {notes.map((n) => (
              <li key={n.id}>
                <MarkdownText>{n.body}</MarkdownText>
                <span className="record-meta">{relativeTime(n.createdAt)}</span>
                <button type="button" className="icon-button" aria-label="Delete note" onClick={() => run(() => api.deleteFollowUpNote(n.id))}><Trash2 size={12} /></button>
              </li>
            ))}
          </ul>
          <form className="inline-form" onSubmit={async (e) => { e.preventDefault(); if (note.trim()) { await run(() => api.addFollowUpNote(item.id, note.trim())); setNote(''); } }}>
            <input aria-label="New note" placeholder="Add a note" value={note} onChange={(e) => setNote(e.target.value)} />
            <button type="submit" className="button" disabled={!note.trim()}>Add</button>
          </form>

          <div className="form-actions">
            <ConfirmButton
              label={<><Trash2 size={14} /> Delete follow-up</>}
              confirm={`Delete "${item.description}"?`}
              onConfirm={() => run(() => api.deleteFollowUp(item.id))}
            />
          </div>
        </div>
      )}
    </article>
  );
}

// ---------------- Activity ----------------

