import { useState } from 'react';
import { Link, useNavigate, useParams, useSearchParams } from 'react-router';
import { ArrowLeft, ExternalLink, ImagePlus, MessageCircle, Trash2, X } from 'lucide-react';
import { api, type CustomerDetail, type CustomerStatus, type Thread } from '../api';
import { Composer, MessageList, useChat } from '../chat';
import {
  Avatar, ConfirmButton, ErrorBanner, formatDate, HealthPill, LabelChip, Loading, MetricCard, TabPanel, Tabs,
} from '../components';
import { useAction, useApp, useResource } from '../hooks';
import { ActivityTab } from './activity';
import { FollowUpsTab, OverviewTab } from './customer-sections';

type Tab = 'overview' | 'followups' | 'activity';

export function CustomerPage() {
  const { id = '' } = useParams<{ id: string }>();
  const navigate = useNavigate();
  const [params, setParams] = useSearchParams();
  const tab = (['overview', 'followups', 'activity'].includes(params.get('tab') ?? '') ? params.get('tab') : 'overview') as Tab;
  const detail = useResource(() => api.customer(id), [id]);
  const labels = useResource(() => api.labels());
  const action = useAction();
  const [askOpen, setAskOpen] = useState(false);

  if (detail.error && !detail.data) return <div className="page"><ErrorBanner error={detail.error} /><Link to="/customers">Back to customers</Link></div>;
  if (!detail.data) return <div className="page"><Loading /></div>;
  const data = detail.data;
  const customer = data.customer;

  const update = async (patch: Parameters<typeof api.updateCustomer>[1]) => {
    if (await action.run(() => api.updateCustomer(id, patch))) await detail.reload();
  };
  const uploadLogo = async (file: File) => {
    if (await action.run(() => api.uploadLogo(id, file))) await detail.reload();
  };
  const remove = async () => {
    if (await action.run(async () => (await api.deleteCustomer(id), true))) navigate('/customers');
  };

  return (
    <div className={`customer-layout${askOpen ? ' with-panel' : ''}`}>
      <div className="page">
        <Link to="/customers" className="back-link"><ArrowLeft size={14} /> Customers</Link>
        <header className="customer-header">
          <label className="logo-upload" title="Upload a logo">
            <Avatar name={customer.name} src={api.logoUrl(customer)} size={56} />
            <span className="logo-upload-hint" aria-hidden="true"><ImagePlus size={16} /></span>
            <input
              type="file"
              accept="image/png,image/jpeg,image/gif,image/webp"
              className="sr-only"
              aria-label="Upload logo"
              onChange={(e) => {
                const file = e.target.files?.[0];
                if (file) void uploadLogo(file);
                e.target.value = '';
              }}
            />
          </label>
          <div className="customer-title">
            <h1>{customer.name}</h1>
            <div className="customer-meta">
              {customer.website && (
                <a href={customer.website} target="_blank" rel="noreferrer noopener">
                  {customer.website.replace(/^https?:\/\//, '').replace(/\/$/, '')} <ExternalLink size={12} aria-hidden="true" />
                </a>
              )}
              <LabelChip label={customer.label} />
              <HealthPill health={customer.health} />
            </div>
          </div>
          <div className="header-actions">
            <label className="field-inline">
              Status
              <select value={customer.status} onChange={(e) => update({ status: e.target.value as CustomerStatus })}>
                <option value="active">Active</option>
                <option value="on-hold">On hold</option>
                <option value="archived">Archived</option>
              </select>
            </label>
            <label className="field-inline">
              Label
              <select value={customer.industryLabelId ?? ''} onChange={(e) => update({ industryLabelId: e.target.value || null })}>
                <option value="">None</option>
                {labels.data?.map((l) => <option key={l.id} value={l.id}>{l.name}</option>)}
              </select>
            </label>
            <button type="button" className="button button-primary" onClick={() => setAskOpen(true)} aria-expanded={askOpen}>
              <MessageCircle size={16} /> Ask agent
            </button>
          </div>
        </header>
        <ErrorBanner error={action.error} />

        <div className="metrics">
          <MetricCard label="Open follow-ups" value={customer.openFollowUps} />
          <MetricCard label="Overdue" value={customer.overdueFollowUps} tone={customer.overdueFollowUps ? 'warn' : undefined} />
          <MetricCard label="Open blockers" value={customer.openBlockers} tone={customer.openBlockers ? 'danger' : undefined} />
          <MetricCard
            label="Last / next engagement"
            value={<span className="metric-dates">{formatDate(customer.lastEngagement)} <span className="muted">/</span> {formatDate(customer.nextEngagement)}</span>}
          />
        </div>

        <Tabs<Tab>
          label="Customer sections"
          value={tab}
          onChange={(next) => setParams(next === 'overview' ? {} : { tab: next }, { replace: true })}
          tabs={[
            { id: 'overview', label: 'Overview' },
            { id: 'followups', label: `Follow-ups (${customer.openFollowUps})` },
            { id: 'activity', label: 'Activity' },
          ]}
        />
        <TabPanel id={tab}>
          {tab === 'overview' && <OverviewTab data={data} reload={detail.reload} update={update} />}
          {tab === 'followups' && <FollowUpsTab data={data} reload={detail.reload} />}
          {tab === 'activity' && <ActivityTab data={data} reload={detail.reload} />}
        </TabPanel>

        <section className="danger-zone">
          {customer.logoBlob && (
            <button type="button" className="button button-quiet" onClick={async () => { if (await action.run(() => api.removeLogo(id).then(() => true))) await detail.reload(); }}>
              Remove logo
            </button>
          )}
          <ConfirmButton
            label={<><Trash2 size={14} /> Delete customer</>}
            confirm={`Delete ${customer.name} and all of its contacts, notes, follow-ups, blockers, signals, commitments, and attachments? This can't be undone. Archiving keeps the history.`}
            onConfirm={remove}
          />
        </section>
      </div>
      {askOpen && <AskAgentPanel data={data} onClose={() => setAskOpen(false)} />}
    </div>
  );
}

function AskAgentPanel({ data, onClose }: { data: CustomerDetail; onClose: () => void }) {
  const { reloadThreads } = useApp();
  const customer = data.customer;
  const [thread, setThread] = useState<Thread>();
  const [error, setError] = useState<string>();
  const chat = useChat(thread?.id, reloadThreads);

  const send = async (text: string) => {
    setError(undefined);
    if (thread) return chat.send(text);
    try {
      const created = await api.createThread({ accountId: customer.id });
      setThread(created);
      await chat.send(`About ${customer.name} (${customer.id}): ${text}`, created.id);
    } catch (err) {
      setError((err as Error).message);
    }
  };

  return (
    <aside className="side-panel" aria-label={`Ask the agent about ${customer.name}`}>
      <header className="side-panel-header">
        <h2>Ask about {customer.name}</h2>
        <div className="side-panel-actions">
          {thread && <Link to={`/agent/${thread.id}`} className="button button-quiet">Open</Link>}
          <button type="button" className="icon-button" onClick={onClose} aria-label="Close panel"><X size={18} /></button>
        </div>
      </header>
      <div className="side-panel-body">
        {chat.messages.length === 0 && <p className="muted">Questions here start a chat scoped to {customer.name}.</p>}
        <MessageList compact messages={chat.messages.map((m, i) => i === 0 && m.role === 'user' ? { ...m, text: m.text.replace(/^About .+? \([^)]+\):\s*/, '') } : m)} streaming={chat.streaming} />
        <ErrorBanner error={error ?? chat.error} />
      </div>
      <div className="side-panel-composer">
        <Composer autoFocus onSend={send} onStop={chat.stop} streaming={chat.streaming} placeholder={`Ask about ${customer.name}`} />
      </div>
    </aside>
  );
}
