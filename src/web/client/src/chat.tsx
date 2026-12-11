import { useCallback, useEffect, useId, useRef, useState, type FormEvent } from 'react';
import { ArrowUp, ChevronRight, Square } from 'lucide-react';
import { api, sendMessage, type ChatMessage, type ToolCall } from './api';
import { MarkdownText } from './components';
import { MeetingProposalCard } from './meeting-card';
import { groupTitle, prettyJson, toolSummary, toolTitle } from './tools';

function upsertTool(calls: ToolCall[] = [], update: ToolCall): ToolCall[] {
  const index = calls.findIndex((c) => c.id === update.id);
  if (index < 0) return [...calls, update];
  const current = calls[index]!;
  const merged: ToolCall = {
    ...current,
    ...update,
    name: update.name && update.name !== 'tool' ? update.name : current.name,
    arguments: update.arguments || current.arguments,
  };
  return calls.map((c, i) => (i === index ? merged : c));
}

/** Messages for one Foundry conversation, with live streaming of new replies. */
export function useChat(threadId: string | undefined, onActivity?: () => void) {
  const [messages, setMessages] = useState<ChatMessage[]>([]);
  const [loading, setLoading] = useState(false);
  const [streaming, setStreaming] = useState(false);
  const [error, setError] = useState<string>();
  const controller = useRef<AbortController | null>(null);
  const skipLoad = useRef<string | undefined>(undefined);

  useEffect(() => {
    // A send() that created this thread already owns the message list; don't reload or abort it.
    if (threadId && skipLoad.current === threadId) {
      skipLoad.current = undefined;
      return;
    }
    skipLoad.current = undefined;
    controller.current?.abort();
    setError(undefined);
    if (!threadId) {
      setMessages([]);
      return;
    }
    let cancelled = false;
    setLoading(true);
    setMessages([]);
    api.messages(threadId)
      .then((result) => !cancelled && skipLoad.current !== threadId && setMessages(result.messages))
      .catch((err: Error) => !cancelled && setError(err.message))
      .finally(() => !cancelled && setLoading(false));
    return () => {
      cancelled = true;
    };
  }, [threadId]);

  useEffect(() => () => controller.current?.abort(), []);

  const send = useCallback(async (text: string, target = threadId) => {
    if (!target || !text.trim()) return;
    skipLoad.current = target;
    const abort = new AbortController();
    controller.current = abort;
    const replyId = `reply-${Date.now()}`;
    setError(undefined);
    setStreaming(true);
    setMessages((current) => [
      ...current,
      { id: `user-${Date.now()}`, role: 'user', text },
      { id: replyId, role: 'assistant', text: '', toolCalls: [] },
    ]);
    const updateReply = (change: (message: ChatMessage) => ChatMessage) =>
      setMessages((current) => current.map((m) => (m.id === replyId ? change(m) : m)));
    try {
      await sendMessage(target, text, (event) => {
        if (event.event === 'delta') updateReply((m) => ({ ...m, text: m.text + event.text }));
        else if (event.event === 'tool') {
          const { event: _event, ...call } = event;
          updateReply((m) => ({ ...m, toolCalls: upsertTool(m.toolCalls, call) }));
        } else if (event.event === 'error') setError(event.message);
      }, abort.signal);
    } catch (err) {
      if (!abort.signal.aborted) setError((err as Error).message);
    } finally {
      setStreaming(false);
      controller.current = null;
      onActivity?.();
    }
  }, [threadId, onActivity]);

  const stop = useCallback(() => controller.current?.abort(), []);

  return { messages, loading, streaming, error, send, stop };
}

function ToolIcon({ running, open }: { running: boolean; open: boolean }) {
  if (running) return <span className="spinner" role="img" aria-label="Running" />;
  return <ChevronRight size={14} className={`chevron${open ? ' is-open' : ''}`} aria-hidden="true" />;
}

export function ToolCallRow({ call }: { call: ToolCall }) {
  const [open, setOpen] = useState(false);
  const detailId = useId();
  const summary = toolSummary(call.arguments);
  return (
    <div className={`tool-call tool-${call.status}`}>
      <button type="button" className="tool-line" aria-expanded={open} aria-controls={detailId} onClick={() => setOpen(!open)}>
        <ToolIcon running={call.status === 'running'} open={open} />
        <span className="tool-title">{toolTitle(call.name)}</span>
        {summary && <span className="tool-summary">{summary}</span>}
        {call.status === 'failed' && <span className="sr-only">(failed)</span>}
      </button>
      {open && (
        <div id={detailId} className="tool-detail">
          <div className="tool-label">Arguments</div>
          <pre>{prettyJson(call.arguments) || '(none)'}</pre>
          {call.output !== undefined && (
            <>
              <div className="tool-label">Output</div>
              <pre>{prettyJson(call.output) || '(empty)'}</pre>
            </>
          )}
        </div>
      )}
    </div>
  );
}

/** One collapsed line for a run of tool calls; a single call renders as its own row. */
export function ToolGroup({ calls }: { calls: ToolCall[] }) {
  const [open, setOpen] = useState(false);
  const listId = useId();
  if (calls.length === 1) return <ToolCallRow call={calls[0]!} />;
  const running = calls.some((c) => c.status === 'running');
  const failed = calls.some((c) => c.status === 'failed');
  return (
    <div className={`tool-group${failed ? ' tool-failed' : ''}`}>
      <button type="button" className="tool-line" aria-expanded={open} aria-controls={listId} onClick={() => setOpen(!open)}>
        <ToolIcon running={running} open={open} />
        <span className="tool-title">{groupTitle(calls.map((c) => c.name))}</span>
      </button>
      {open && (
        <div id={listId} className="tool-group-list">
          {calls.map((call) => <ToolCallRow key={call.id} call={call} />)}
        </div>
      )}
    </div>
  );
}
export function MessageList({ messages, streaming, compact }: { messages: ChatMessage[]; streaming: boolean; compact?: boolean }) {
  const end = useRef<HTMLDivElement>(null);
  const last = messages[messages.length - 1];
  useEffect(() => {
    end.current?.scrollIntoView({ block: 'end' });
  }, [messages.length, last?.text, last?.toolCalls?.length]);
  return (
    <div className={`messages${compact ? ' messages-compact' : ''}`} aria-live="polite" aria-busy={streaming}>
      {messages.map((message, index) => message.role === 'user' ? (
        <div key={message.id} className="message message-user"><div className="bubble">{message.text}</div></div>
      ) : (
        <div key={message.id} className="message message-assistant">
          {message.toolCalls && message.toolCalls.length > 0 && <ToolGroup calls={message.toolCalls} />}
          {message.text ? <MarkdownText>{message.text}</MarkdownText> : streaming && index === messages.length - 1 && (
            <div className="thinking" role="status">Thinking<span className="ellipsis" /></div>
          )}
          {message.toolCalls?.map((call) => call.status === 'completed' && call.card && (
            <MeetingProposalCard key={call.id} card={call.card} />
          ))}
        </div>
      ))}
      <div ref={end} />
    </div>
  );
}

export function Composer({ onSend, onStop, streaming, disabled, placeholder = 'Ask the engagement agent', large, autoFocus }: {
  onSend: (text: string) => void; onStop?: () => void; streaming?: boolean; disabled?: boolean; placeholder?: string;
  large?: boolean; autoFocus?: boolean;
}) {
  const [text, setText] = useState('');
  const submit = (event?: FormEvent) => {
    event?.preventDefault();
    if (streaming || disabled || !text.trim()) return;
    onSend(text.trim());
    setText('');
  };
  return (
    <form className={`composer${large ? ' composer-large' : ''}`} onSubmit={submit}>
      <label className="sr-only" htmlFor="composer-input">Message</label>
      <textarea
        id="composer-input"
        value={text}
        rows={large ? 3 : 1}
        placeholder={placeholder}
        autoFocus={autoFocus}
        disabled={disabled}
        onChange={(e) => setText(e.target.value)}
        onKeyDown={(e) => {
          if (e.key === 'Enter' && !e.shiftKey && !e.nativeEvent.isComposing) {
            e.preventDefault();
            submit();
          }
        }}
      />
      {streaming ? (
        <button type="button" className="send-button" onClick={onStop} aria-label="Stop generating"><Square size={14} /></button>
      ) : (
        <button type="submit" className="send-button" disabled={disabled || !text.trim()} aria-label="Send message"><ArrowUp size={18} /></button>
      )}
    </form>
  );
}
