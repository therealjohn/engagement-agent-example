import { useEffect, useRef, useState } from 'react';
import { AdaptiveCard, ExecuteAction, OpenUrlAction, SubmitAction, type Action } from 'adaptivecards';
import { api } from './api';

const SCHEDULE_URL = 'https://teams.microsoft.com/l/meeting/new?';
const DISMISS_VERB = 'dismissMeetingRequest';

function dismissId(action: Action): string | undefined {
  if (action instanceof ExecuteAction && action.verb !== DISMISS_VERB) return undefined;
  if (!(action instanceof ExecuteAction || action instanceof SubmitAction)) return undefined;
  const data = action.data as { action?: unknown; requestId?: unknown } | undefined;
  if (action instanceof SubmitAction && !(action instanceof ExecuteAction) && data?.action !== DISMISS_VERB) return undefined;
  return typeof data?.requestId === 'string' ? data.requestId : undefined;
}

/** Renders the meeting proposal card the agent sent to Teams. Renders nothing if the payload can't be parsed. */
export function MeetingProposalCard({ card }: { card: Record<string, unknown> }) {
  const host = useRef<HTMLDivElement>(null);
  const [status, setStatus] = useState<string>();
  const [busy, setBusy] = useState(false);

  useEffect(() => {
    const target = host.current;
    if (!target) return;
    target.replaceChildren();
    try {
      const adaptive = new AdaptiveCard();
      adaptive.parse(card);
      adaptive.onExecuteAction = (action) => {
        if (action instanceof OpenUrlAction) {
          if (action.url?.startsWith(SCHEDULE_URL)) window.open(action.url, '_blank', 'noopener,noreferrer');
          return;
        }
        const id = dismissId(action);
        if (!id) return;
        setBusy(true);
        api.dismissMeeting(id).then(
          ({ status: result }) => setStatus(
            result === 'closed' ? 'That meeting request is already closed.'
              : result === 'already_dismissed' ? 'Already dismissed.'
                : "Dismissed. I won't propose that meeting again.",
          ),
          (error: unknown) => setStatus(error instanceof Error ? error.message : 'Could not dismiss the request.'),
        ).finally(() => setBusy(false));
      };
      const element = adaptive.render();
      if (element) target.appendChild(element);
    } catch {
      target.replaceChildren();
    }
  }, [card]);

  return (
    <div className="meeting-card" aria-busy={busy}>
      <div ref={host} />
      {status && <div className="meeting-card-status" role="status">{status}</div>}
    </div>
  );
}
