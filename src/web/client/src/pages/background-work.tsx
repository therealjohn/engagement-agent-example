import { api } from '../api';
import { Empty, ErrorBanner, Loading } from '../components';
import { useAction, useResource } from '../hooks';

const timeFormat = new Intl.DateTimeFormat(undefined, { dateStyle: 'medium', timeStyle: 'short' });

function WorkTime({ value }: { value: string }) {
  return <time dateTime={value}>{timeFormat.format(new Date(value))}</time>;
}

export function BackgroundWork() {
  const inbox = useResource(api.inbox);
  const state = useResource(api.agentState);
  const action = useAction();
  const busy = action.pending || state.loading || inbox.loading;
  const paused = state.data?.paused;
  const schedule = inbox.data?.dailyReview;

  async function refresh() {
    await Promise.all([state.reload(), inbox.reload()]);
  }

  async function update(change: () => Promise<unknown>) {
    await action.run(async () => {
      try {
        await change();
      } finally {
        await refresh();
      }
    });
  }

  return (
    <section className="panel" aria-labelledby="background-work">
      <div className="panel-header">
        <h2 className="panel-title" id="background-work">Agent background work</h2>
        <button type="button" className="button button-quiet" onClick={() => void refresh()} disabled={busy}>Refresh</button>
      </div>
      <ErrorBanner error={action.error ?? state.error ?? inbox.error} />
      {state.loading && !state.data && <Loading label="Loading agent state" />}
      {state.data && (
        <div className="record-row">
          <div className="record-main">
            <p className="record-title" role="status">
              {paused ? <>Paused until <WorkTime value={state.data.pausedUntil} /></> : 'Background processing is active'}
            </p>
            <p className="record-meta">Events still arrive while paused. Chat stays available.</p>
          </div>
          <button type="button" className="button" disabled={busy} onClick={() => void update(
            () => api.updatePause(paused ? '' : new Date(Date.now() + 60 * 60 * 1000).toISOString()),
          )}>{paused ? 'Resume' : 'Pause for 1 hour'}</button>
        </div>
      )}
      {schedule && (
        <div className="record-row">
          <div className="record-main">
            <p className="record-title">Daily review</p>
            <p className="record-meta" role="status">
              {schedule.firing ? 'Moving to the inbox.' : schedule.enabled ? 'Enabled.' : 'Disabled. Enabling queues one catch-up if overdue.'}
            </p>
          </div>
          <button type="button" className="button" disabled={busy || schedule.firing}
            onClick={() => void update(() => api.setDailyReview(!schedule.enabled))}>
            {schedule.enabled ? 'Disable daily review' : 'Enable daily review'}
          </button>
        </div>
      )}
      {inbox.loading && !inbox.data && <Loading label="Loading inbox" />}
      {inbox.data && (
        <>
          <h3 className="panel-title">Upcoming timers</h3>
          {inbox.data.timers.length === 0 ? <Empty>No upcoming timers.</Empty> : (
            <ul className="record-list">
              {inbox.data.timers.map((timer) => (
                <li className="record-row" key={timer.id}>
                  <div className="record-main">
                    <span className="record-title">{timer.summary}</span>
                    <span className="record-meta">
                      {timer.firing ? 'Moving to the inbox' : <WorkTime value={timer.dueAt} />}
                    </span>
                  </div>
                  {timer.kind === 'follow_up' && (
                    <button type="button" className="button button-quiet" disabled={busy || timer.firing}
                      aria-label={`Cancel follow-up: ${timer.summary}`} onClick={() => void update(() => api.cancelTimer(timer.id))}>
                      Cancel
                    </button>
                  )}
                </li>
              ))}
            </ul>
          )}
          <h3 className="panel-title">Recent inbox events</h3>
          {inbox.data.events.length === 0 ? <Empty>No inbox events yet.</Empty> : (
            <ul className="record-list">
              {inbox.data.events.map((event) => (
                <li className="record-row" key={event.id}>
                  <div className="record-main">
                    <span className="record-title">{event.summary}</span>
                    <span className="record-meta"><WorkTime value={event.receivedAt} /></span>
                  </div>
                  <span className="pill">{event.status}</span>
                </li>
              ))}
            </ul>
          )}
        </>
      )}
    </section>
  );
}
