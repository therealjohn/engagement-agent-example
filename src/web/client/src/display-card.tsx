import { useEffect, useId, useState } from 'react';
import { decideApproval, readApproval, readEmailDraft, updateEmailDraft, type ApprovalState } from './api';
import { MeetingProposalCard } from './meeting-card';

interface TextRun { text: string }
interface RichText { inlines: TextRun[] }
interface TextBlock { text: string }
interface EmailCard extends Record<string, unknown> {
  body: [TextBlock, { facts: [{ value: string }, { value: string }] }, RichText, TextBlock];
  actions: [{ data: { draftId: string } }];
}
interface StatusRow {
  style: 'emphasis' | 'attention' | 'good';
  items: [{ columns: [
    { items: [RichText, TextBlock] },
    { items: [RichText, RichText] },
  ] }];
}
interface StatusCard extends Record<string, unknown> { body: [TextBlock, TextBlock, ...StatusRow[]] }
interface ApprovalCard extends Record<string, unknown> {
  actions: [{ data: { actionId: string } }, { data: { actionId: string } }];
}

function DeleteApprovalCard({ actionId }: { actionId: string }) {
  const [approval, setApproval] = useState<ApprovalState>();
  const [busy, setBusy] = useState(true);
  const [error, setError] = useState('');
  useEffect(() => {
    let active = true;
    readApproval(actionId).then(
      state => { if (active) setApproval(state); },
      (error: unknown) => {
        if (active) setError(error instanceof Error ? error.message : 'Could not load the delete request.');
      },
    ).finally(() => { if (active) setBusy(false); });
    return () => { active = false; };
  }, [actionId]);

  const decide = async (decision: 'approve' | 'reject') => {
    setBusy(true);
    setError('');
    try {
      setApproval(await decideApproval(actionId, decision));
    } catch (error) {
      setError(error instanceof Error ? error.message : 'Could not save your decision. Reload the chat to check its status.');
    } finally {
      setBusy(false);
    }
  };
  return (
    <section className="draft-card" aria-label="Confirm deletion" aria-busy={busy}>
      <h3>Confirm deletion</h3>
      {approval && <p>{approval.summary}</p>}
      {approval?.status === 'pending' && <>
        <p className="muted">Nothing is deleted until you choose Delete.</p>
        <div className="draft-actions">
          <button type="button" className="button button-danger-quiet" disabled={busy} onClick={() => void decide('approve')}>Delete</button>
          <button type="button" className="btn" disabled={busy} onClick={() => void decide('reject')}>Keep</button>
        </div>
      </>}
      {busy && !approval && <p role="status">Loading delete request...</p>}
      {(error || approval?.result) && <p role="status">{error || approval?.result}</p>}
    </section>
  );
}

function EmailDraftCard({ card }: { card: EmailCard }) {
  const [body, setBody] = useState(card.body[2].inlines.map(run => run.text).join(''));
  const [editing, setEditing] = useState(false);
  const [busy, setBusy] = useState(true);
  const [status, setStatus] = useState('');
  const [closed, setClosed] = useState(false);
  const inputId = useId();
  const draftId = card.actions[0].data.draftId;
  useEffect(() => {
    let active = true;
    setBusy(true);
    readEmailDraft(draftId).then(
      draft => {
        if (!active) return;
        setBody(draft.body);
        setClosed(draft.status !== 'draft');
      },
      (error: unknown) => {
        if (active) setStatus(error instanceof Error ? error.message : 'Could not load the latest draft.');
      },
    ).finally(() => { if (active) setBusy(false); });
    return () => { active = false; };
  }, [draftId]);
  const copy = async () => {
    try {
      await navigator.clipboard.writeText(body);
      setStatus('Copied.');
    } catch {
      setStatus('Could not access the clipboard. Select and copy the body text instead.');
    }
  };
  const done = async () => {
    setBusy(true);
    setStatus('');
    try {
      const saved = await updateEmailDraft(draftId, body);
      setBody(saved.body);
      setEditing(false);
      setStatus('Edits kept. Nothing was sent.');
    } catch (error) {
      setStatus(error instanceof Error ? error.message : 'Could not keep your edits.');
    } finally {
      setBusy(false);
    }
  };
  return (
    <section className="draft-card" aria-label="Email draft" aria-busy={busy}>
      <h3>Email draft</h3>
      <dl className="draft-facts">
        <dt>To</dt><dd>{card.body[1].facts[0].value}</dd>
        <dt>Subject</dt><dd>{card.body[1].facts[1].value}</dd>
      </dl>
      {editing ? (
        <div>
          <label htmlFor={inputId}>Body</label>
          <textarea id={inputId} className="draft-editor" value={body} rows={12} maxLength={16000}
            disabled={busy} onChange={event => setBody(event.target.value)} />
        </div>
      ) : <div className="draft-body">{body}</div>}
      <p className="muted">Nothing is sent from here. Copy the draft into Outlook when it's ready.</p>
      <div className="draft-actions">
        {!editing && <button type="button" className="btn" onClick={copy}>Copy</button>}
        <button type="button" className="btn" disabled={busy || closed || (editing && !body.trim())}
          onClick={() => {
            if (editing) void done();
            else { setEditing(true); setStatus(''); }
          }}>
          {editing ? 'Done' : 'Edit'}
        </button>
      </div>
      {closed && <p className="muted">This draft is closed.</p>}
      {status && <div role="status">{status}</div>}
    </section>
  );
}

function CustomerStatusCard({ card }: { card: StatusCard }) {
  const [heading, subtitle, ...rows] = card.body;
  return (
    <section className="status-card" aria-label={heading.text}>
      <h3>{heading.text}</h3>
      <p className="muted">{subtitle.text}</p>
      <div className="status-rows">
        {rows.map((row, index) => {
          const [left, right] = row.items[0].columns;
          return (
            <div key={index} className={`status-row status-${row.style}`}>
              <div className="status-customer">
                <span className="status-dot" aria-hidden="true" />
                <div><strong>{left.items[0].inlines.slice(1).map(run => run.text).join('')}</strong>
                  <span className="sr-only">: {left.items[1].text}</span></div>
              </div>
              <div className="status-detail">
                <p className="muted">{right.items[0].inlines.map(run => run.text).join('')}</p>
                <p><strong>{right.items[1].inlines.map(run => run.text).join('')}</strong></p>
              </div>
            </div>
          );
        })}
      </div>
    </section>
  );
}

/** Payload shapes are validated by the API before they enter chat history or the stream. */
export function DisplayCard({ card }: { card: Record<string, unknown> }) {
  if (card.id === 'email-draft') return <EmailDraftCard card={card as EmailCard} />;
  if (card.id === 'status-update') return <CustomerStatusCard card={card as StatusCard} />;
  if (card.id === 'delete-approval') {
    const { actionId } = (card as ApprovalCard).actions[0].data;
    return <DeleteApprovalCard key={actionId} actionId={actionId} />;
  }
  return <MeetingProposalCard card={card} />;
}
