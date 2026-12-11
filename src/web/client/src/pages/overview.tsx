import { Link } from 'react-router';
import { AlertOctagon, CalendarClock } from 'lucide-react';
import { api, type AttentionGroup, type AttentionItem } from '../api';
import { Empty, ErrorBanner, formatDate, Loading, MetricCard } from '../components';
import { useResource } from '../hooks';

const GROUPS: { id: AttentionGroup; title: string }[] = [
  { id: 'blocker', title: 'Blockers' },
  { id: 'overdue', title: 'Overdue' },
  { id: 'due-soon', title: 'Due soon' },
  { id: 'later', title: 'Later' },
  { id: 'undated', title: 'Undated' },
];

export function Overview() {
  const attention = useResource(() => api.attention());
  const customers = useResource(() => api.customers());
  const items = attention.data?.items ?? [];
  const counts = attention.data?.counts;
  const atRisk = customers.data?.filter((c) => c.status === 'active' && c.health === 'at-risk').length;

  return (
    <div className="page">
      <header className="page-header">
        <div>
          <h1>Overview</h1>
          <p className="muted">Open blockers and follow-ups on active customers.</p>
        </div>
      </header>
      <ErrorBanner error={attention.error ?? customers.error} />
      <div className="metrics">
        <MetricCard label="Open blockers" value={counts?.blocker ?? '-'} tone={counts?.blocker ? 'danger' : undefined} />
        <MetricCard label="Overdue" value={counts?.overdue ?? '-'} tone={counts?.overdue ? 'warn' : undefined} />
        <MetricCard label="Due in 7 days" value={counts?.['due-soon'] ?? '-'} />
        <MetricCard label="Customers at risk" value={atRisk ?? '-'} tone={atRisk ? 'danger' : undefined} />
      </div>
      {attention.loading && !attention.data && <Loading />}
      {attention.data && items.length === 0 && <Empty>Nothing needs attention. Open blockers and follow-ups show up here.</Empty>}
      {GROUPS.map((group) => {
        const rows = items.filter((i) => i.group === group.id);
        if (!rows.length) return null;
        return (
          <section key={group.id} className="panel" aria-labelledby={`group-${group.id}`}>
            <h2 id={`group-${group.id}`} className="panel-title">{group.title} <span className="count">{rows.length}</span></h2>
            <ul className="record-list">
              {rows.map((item) => <AttentionRow key={item.id} item={item} />)}
            </ul>
          </section>
        );
      })}
    </div>
  );
}

function AttentionRow({ item }: { item: AttentionItem }) {
  const Icon = item.kind === 'blocker' ? AlertOctagon : CalendarClock;
  const tab = item.kind === 'blocker' ? 'overview' : 'followups';
  return (
    <li>
      <Link to={`/customers/${item.customerId}?tab=${tab}`} className="record-row">
        <Icon size={16} className={`row-icon row-icon-${item.group}`} aria-hidden="true" />
        <span className="record-main">
          <span className="record-title">{item.title}</span>
          <span className="record-meta">{item.customerName}{item.owners.length ? ` - ${item.owners.join(', ')}` : ''}</span>
        </span>
        {item.due && <span className={`due due-${item.group}`}>{formatDate(item.due)}</span>}
      </Link>
    </li>
  );
}
