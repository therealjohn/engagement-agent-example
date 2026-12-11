import { useEffect, useId, useRef, useState, type ReactNode } from 'react';
import Markdown from 'react-markdown';
import remarkGfm from 'remark-gfm';
import { X } from 'lucide-react';
import type { Contact, CustomerStatus, Health, Label, WorkOwner } from './api';

// ---------- Formatting ----------

export function formatDate(day?: string): string {
  if (!day) return '-';
  const date = new Date(day.length === 10 ? `${day}T00:00:00` : day);
  if (Number.isNaN(date.getTime())) return day;
  return date.toLocaleDateString(undefined, { month: 'short', day: 'numeric', year: 'numeric' });
}

export function relativeTime(iso?: string): string {
  if (!iso) return '';
  const seconds = (Date.now() - new Date(iso).getTime()) / 1000;
  if (seconds < 60) return 'just now';
  const units: [number, string][] = [[60, 'minute'], [3600, 'hour'], [86400, 'day'], [604800, 'week'], [2629800, 'month'], [31557600, 'year']];
  let chosen: [number, string] = units[0]!;
  for (const unit of units) if (seconds >= unit[0]) chosen = unit;
  const value = Math.floor(seconds / chosen[0]);
  return `${value} ${chosen[1]}${value === 1 ? '' : 's'} ago`;
}

export function todayIso(): string {
  const now = new Date();
  return new Date(now.getTime() - now.getTimezoneOffset() * 60000).toISOString().slice(0, 10);
}

export function initials(name: string): string {
  return name.split(/\s+/).filter(Boolean).slice(0, 2).map((w) => w[0]!.toUpperCase()).join('') || '?';
}

// ---------- Small display pieces ----------

const HEALTH_TEXT: Record<Health, string> = { healthy: 'Healthy', watch: 'Watch', 'at-risk': 'At risk' };
export function HealthPill({ health }: { health: Health }) {
  return <span className={`pill pill-${health}`}><span className="dot" aria-hidden="true" />{HEALTH_TEXT[health]}</span>;
}

const STATUS_TEXT: Record<CustomerStatus, string> = { active: 'Active', 'on-hold': 'On hold', archived: 'Archived' };
export function statusText(status: CustomerStatus) {
  return STATUS_TEXT[status] ?? status;
}

export function LabelChip({ label }: { label?: Label }) {
  if (!label) return null;
  return (
    <span className="tag" style={{ ['--tag' as string]: label.color ?? '#303f83' }}>
      <span className="tag-swatch" aria-hidden="true" />
      {label.name}
    </span>
  );
}

export function Avatar({ name, src, size = 32 }: { name: string; src?: string; size?: number }) {
  const [failed, setFailed] = useState(false);
  useEffect(() => setFailed(false), [src]);
  return (
    <span className="avatar" style={{ width: size, height: size, fontSize: Math.round(size * 0.38) }} aria-hidden="true">
      {src && !failed ? <img src={src} alt="" onError={() => setFailed(true)} /> : initials(name)}
    </span>
  );
}

export function MetricCard({ label, value, tone }: { label: string; value: ReactNode; tone?: 'warn' | 'danger' | 'good' }) {
  return (
    <div className={`metric${tone ? ` metric-${tone}` : ''}`}>
      <div className="metric-label">{label}</div>
      <div className="metric-value">{value}</div>
    </div>
  );
}

export function MarkdownText({ children }: { children: string }) {
  return (
    <div className="markdown">
      <Markdown
        remarkPlugins={[remarkGfm]}
        components={{ a: ({ node: _node, ...props }) => <a {...props} target="_blank" rel="noreferrer noopener" /> }}
      >
        {children}
      </Markdown>
    </div>
  );
}

export function Loading({ label = 'Loading' }: { label?: string }) {
  return <div className="loading" role="status">{label}...</div>;
}

export function ErrorBanner({ error }: { error?: Error | string }) {
  if (!error) return null;
  return <div className="banner banner-error" role="alert">{typeof error === 'string' ? error : error.message}</div>;
}

export function Empty({ children }: { children: ReactNode }) {
  return <div className="empty">{children}</div>;
}

// ---------- Dialog ----------

export function Dialog({ open, title, onClose, children, wide }: {
  open: boolean; title: string; onClose: () => void; children: ReactNode; wide?: boolean;
}) {
  const ref = useRef<HTMLDialogElement>(null);
  const titleId = useId();
  useEffect(() => {
    const dialog = ref.current;
    if (!dialog) return;
    if (open && !dialog.open) dialog.showModal();
    if (!open && dialog.open) dialog.close();
  }, [open]);
  return (
    <dialog
      ref={ref}
      className={`dialog${wide ? ' dialog-wide' : ''}`}
      aria-labelledby={titleId}
      onClose={onClose}
      onCancel={(event) => {
        event.preventDefault();
        onClose();
      }}
    >
      {open && (
        <>
          <header className="dialog-header">
            <h2 id={titleId}>{title}</h2>
            <button type="button" className="icon-button" onClick={onClose} aria-label="Close dialog"><X size={18} /></button>
          </header>
          <div className="dialog-body">{children}</div>
        </>
      )}
    </dialog>
  );
}

export function ConfirmButton({ label, confirm, onConfirm, className = 'button button-danger-quiet' }: {
  label: ReactNode; confirm: string; onConfirm: () => void; className?: string;
}) {
  return (
    <button type="button" className={className} onClick={() => window.confirm(confirm) && onConfirm()}>
      {label}
    </button>
  );
}

// ---------- Tabs ----------

export function Tabs<T extends string>({ tabs, value, onChange, label }: {
  tabs: { id: T; label: ReactNode }[]; value: T; onChange: (id: T) => void; label: string;
}) {
  const refs = useRef(new Map<T, HTMLButtonElement>());
  const move = (offset: number) => {
    const index = tabs.findIndex((t) => t.id === value);
    const next = tabs[(index + offset + tabs.length) % tabs.length]!;
    onChange(next.id);
    refs.current.get(next.id)?.focus();
  };
  return (
    <div className="tabs" role="tablist" aria-label={label}>
      {tabs.map((tab) => (
        <button
          key={tab.id}
          ref={(el) => {
            if (el) refs.current.set(tab.id, el);
          }}
          type="button"
          role="tab"
          id={`tab-${tab.id}`}
          aria-selected={tab.id === value}
          aria-controls={`panel-${tab.id}`}
          tabIndex={tab.id === value ? 0 : -1}
          className="tab"
          onClick={() => onChange(tab.id)}
          onKeyDown={(event) => {
            if (event.key === 'ArrowRight') move(1);
            else if (event.key === 'ArrowLeft') move(-1);
            else return;
            event.preventDefault();
          }}
        >
          {tab.label}
        </button>
      ))}
    </div>
  );
}

export function TabPanel({ id, children }: { id: string; children: ReactNode }) {
  return <div role="tabpanel" id={`panel-${id}`} aria-labelledby={`tab-${id}`} className="tab-panel">{children}</div>;
}

// ---------- Owners ----------

export function ownerKey(owner: WorkOwner): string {
  return owner.kind === 'me' ? 'me' : owner.kind === 'contact' ? `contact:${owner.contactId}` : `person:${owner.name.toLowerCase()}`;
}

export function ownerLabel(owner: WorkOwner, contacts: Contact[]): string {
  if (owner.kind === 'me') return 'Me';
  if (owner.kind === 'person') return owner.name;
  return contacts.find((c) => c.id === owner.contactId)?.name ?? 'Unavailable contact';
}

/** Choose owners: me, contacts at this customer, or a named person. */
export function OwnersPicker({ value, onChange, contacts }: { value: WorkOwner[]; onChange: (owners: WorkOwner[]) => void; contacts: Contact[] }) {
  const [person, setPerson] = useState('');
  const keys = new Set(value.map(ownerKey));
  const toggle = (owner: WorkOwner) =>
    onChange(keys.has(ownerKey(owner)) ? value.filter((o) => ownerKey(o) !== ownerKey(owner)) : [...value, owner]);
  const addPerson = () => {
    const name = person.trim();
    if (!name) return;
    const owner: WorkOwner = { kind: 'person', name };
    if (!keys.has(ownerKey(owner))) onChange([...value, owner]);
    setPerson('');
  };
  return (
    <fieldset className="owners-picker">
      <legend>Owners</legend>
      <div className="chip-row">
        <button type="button" className="chip" aria-pressed={keys.has('me')} onClick={() => toggle({ kind: 'me' })}>Me</button>
        {contacts.map((contact) => (
          <button
            key={contact.id}
            type="button"
            className="chip"
            aria-pressed={keys.has(`contact:${contact.id}`)}
            onClick={() => toggle({ kind: 'contact', contactId: contact.id })}
          >
            {contact.name}
          </button>
        ))}
        {value.filter((o) => o.kind === 'person').map((owner) => (
          <button key={ownerKey(owner)} type="button" className="chip" aria-pressed="true" onClick={() => toggle(owner)}>
            {ownerLabel(owner, contacts)} <X size={12} aria-label="remove" />
          </button>
        ))}
      </div>
      <div className="inline-form">
        <input
          aria-label="Add a person by name"
          placeholder="Someone else (name)"
          value={person}
          onChange={(e) => setPerson(e.target.value)}
          onKeyDown={(e) => {
            if (e.key === 'Enter') {
              e.preventDefault();
              addPerson();
            }
          }}
        />
        <button type="button" className="button" onClick={addPerson} disabled={!person.trim()}>Add</button>
      </div>
    </fieldset>
  );
}
