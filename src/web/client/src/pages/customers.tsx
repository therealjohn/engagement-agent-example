import { useMemo, useState, type FormEvent } from 'react';
import { Link, useNavigate } from 'react-router';
import { Plus, Search } from 'lucide-react';
import { api, type CustomerStatus } from '../api';
import {
  Avatar, Dialog, Empty, ErrorBanner, formatDate, HealthPill, LabelChip, Loading, statusText,
} from '../components';
import { useAction, useResource } from '../hooks';

export function Customers() {
  const customers = useResource(() => api.customers());
  const labels = useResource(() => api.labels());
  const [query, setQuery] = useState('');
  const [status, setStatus] = useState<CustomerStatus | 'all'>('active');
  const [label, setLabel] = useState('all');
  const [creating, setCreating] = useState(false);

  const rows = useMemo(() => {
    const q = query.trim().toLowerCase();
    return (customers.data ?? []).filter((c) =>
      (status === 'all' || c.status === status) &&
      (label === 'all' || (label === 'none' ? !c.industryLabelId : c.industryLabelId === label)) &&
      (!q || [c.name, c.milestone, c.owner, c.label?.name].some((v) => v?.toLowerCase().includes(q))));
  }, [customers.data, query, status, label]);

  return (
    <div className="page">
      <header className="page-header">
        <div>
          <h1>Customers</h1>
          <p className="muted">{customers.data ? `${rows.length} of ${customers.data.length}` : ' '}</p>
        </div>
        <button type="button" className="button button-primary" onClick={() => setCreating(true)}><Plus size={16} /> New customer</button>
      </header>

      <div className="toolbar">
        <label className="search">
          <Search size={16} aria-hidden="true" />
          <span className="sr-only">Search customers</span>
          <input type="search" placeholder="Search customers" value={query} onChange={(e) => setQuery(e.target.value)} />
        </label>
        <label className="field-inline">
          Status
          <select value={status} onChange={(e) => setStatus(e.target.value as CustomerStatus | 'all')}>
            <option value="all">All</option>
            <option value="active">Active</option>
            <option value="on-hold">On hold</option>
            <option value="archived">Archived</option>
          </select>
        </label>
        <label className="field-inline">
          Label
          <select value={label} onChange={(e) => setLabel(e.target.value)}>
            <option value="all">All</option>
            <option value="none">No label</option>
            {labels.data?.map((l) => <option key={l.id} value={l.id}>{l.name}</option>)}
          </select>
        </label>
      </div>

      <ErrorBanner error={customers.error} />
      {customers.loading && !customers.data && <Loading />}
      {customers.data && rows.length === 0 && <Empty>No customers match these filters.</Empty>}
      {rows.length > 0 && (
        <div className="table-wrap">
          <table className="table">
            <thead>
              <tr>
                <th scope="col">Customer</th>
                <th scope="col">Status</th>
                <th scope="col">Milestone</th>
                <th scope="col">Health</th>
                <th scope="col" className="num">Follow-ups</th>
                <th scope="col" className="num">Blockers</th>
                <th scope="col">Last engagement</th>
              </tr>
            </thead>
            <tbody>
              {rows.map((c) => (
                <tr key={c.id}>
                  <td>
                    <div className="customer-cell">
                      <Avatar name={c.name} src={api.logoUrl(c)} />
                      <div>
                        <Link to={`/customers/${c.id}`} className="row-link">{c.name}</Link>
                        <div><LabelChip label={c.label} /></div>
                      </div>
                    </div>
                  </td>
                  <td><span className={`status status-${c.status}`}>{statusText(c.status)}</span></td>
                  <td>{c.milestone || <span className="muted">-</span>}</td>
                  <td><HealthPill health={c.health} /></td>
                  <td className="num">{c.openFollowUps}{c.overdueFollowUps ? <span className="overdue-count"> ({c.overdueFollowUps} overdue)</span> : null}</td>
                  <td className="num">{c.openBlockers}</td>
                  <td>{formatDate(c.lastEngagement)}</td>
                </tr>
              ))}
            </tbody>
          </table>
        </div>
      )}
      <NewCustomerDialog open={creating} onClose={() => setCreating(false)} labels={labels.data ?? []} />
    </div>
  );
}

function NewCustomerDialog({ open, onClose, labels }: { open: boolean; onClose: () => void; labels: { id: string; name: string }[] }) {
  const navigate = useNavigate();
  const action = useAction();
  const submit = async (event: FormEvent<HTMLFormElement>) => {
    event.preventDefault();
    const form = new FormData(event.currentTarget);
    const value = (key: string) => String(form.get(key) ?? '').trim() || undefined;
    const created = await action.run(() => api.createCustomer({
      name: value('name')!,
      website: value('website'),
      goal: value('goal'),
      milestone: value('milestone'),
      industryLabelId: value('industryLabelId'),
      nextEngagement: value('nextEngagement'),
    }));
    if (created) navigate(`/customers/${created.id}`);
  };
  return (
    <Dialog open={open} title="New customer" onClose={onClose}>
      <form className="form" onSubmit={submit}>
        <label className="field">Name<input name="name" required autoFocus maxLength={200} /></label>
        <label className="field">Website<input name="website" type="url" placeholder="https://" /></label>
        <label className="field">Goal<textarea name="goal" rows={2} placeholder="What are they trying to achieve?" /></label>
        <div className="field-row">
          <label className="field">Milestone<input name="milestone" /></label>
          <label className="field">Next engagement<input name="nextEngagement" type="date" /></label>
        </div>
        <label className="field">
          Label
          <select name="industryLabelId" defaultValue="">
            <option value="">None</option>
            {labels.map((l) => <option key={l.id} value={l.id}>{l.name}</option>)}
          </select>
        </label>
        <ErrorBanner error={action.error} />
        <div className="form-actions">
          <button type="button" className="button" onClick={onClose}>Cancel</button>
          <button type="submit" className="button button-primary" disabled={action.pending}>Create customer</button>
        </div>
      </form>
    </Dialog>
  );
}
