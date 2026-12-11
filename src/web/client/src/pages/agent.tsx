import { useEffect, useRef, useState } from 'react';
import { useLocation, useNavigate, useParams } from 'react-router';
import { api } from '../api';
import { Composer, MessageList, useChat } from '../chat';
import { ErrorBanner, Loading } from '../components';
import { useApp } from '../hooks';

const SUGGESTIONS = [
  "Run today's engagement review",
  'Which customers need attention this week?',
  "Summarize Contoso's status and open blockers",
  'What follow-ups are overdue?',
];

function greeting(): string {
  const hour = new Date().getHours();
  return hour < 12 ? 'Good morning' : hour < 18 ? 'Good afternoon' : 'Good evening';
}

export function AgentHome() {
  const { user, reloadThreads } = useApp();
  const navigate = useNavigate();
  const [error, setError] = useState<string>();
  const [pending, setPending] = useState(false);
  const firstName = user && user.id !== 'local' ? user.name.split(/\s+/)[0] : undefined;

  const start = async (text: string) => {
    setPending(true);
    setError(undefined);
    try {
      const thread = await api.createThread();
      await reloadThreads();
      navigate(`/agent/${thread.id}`, { state: { initial: text } });
    } catch (err) {
      setError((err as Error).message);
      setPending(false);
    }
  };

  return (
    <div className="agent-home">
      <h1 className="greeting">{greeting()}{firstName ? `, ${firstName}` : ''}</h1>
      <p className="muted">Ask about your customers, follow-ups, and reviews. The agent reads the same data as this app.</p>
      <Composer large autoFocus onSend={start} disabled={pending} placeholder="What do you want to know?" />
      <ErrorBanner error={error} />
      <div className="suggestions" aria-label="Suggested prompts">
        {SUGGESTIONS.map((text) => (
          <button key={text} type="button" className="chip chip-suggestion" disabled={pending} onClick={() => start(text)}>{text}</button>
        ))}
      </div>
    </div>
  );
}

export function ThreadPage() {
  const { id } = useParams<{ id: string }>();
  const location = useLocation();
  const navigate = useNavigate();
  const { threads, reloadThreads } = useApp();
  const chat = useChat(id, reloadThreads);
  const sentInitial = useRef<string | null>(null);
  const thread = threads.find((t) => t.id === id);

  useEffect(() => {
    const initial = (location.state as { initial?: string } | null)?.initial;
    if (!id || !initial || sentInitial.current === id) return;
    sentInitial.current = id;
    navigate(location.pathname, { replace: true, state: null });
    void chat.send(initial, id);
  }, [id, location.state, location.pathname, navigate, chat]);

  return (
    <div className="thread-page">
      <header className="thread-header">
        <h1>{thread?.title || 'New chat'}</h1>
      </header>
      <div className="thread-scroll">
        {chat.loading && <Loading label="Loading conversation" />}
        <MessageList messages={chat.messages} streaming={chat.streaming} />
        <ErrorBanner error={chat.error} />
      </div>
      <div className="thread-composer">
        <Composer autoFocus onSend={(text) => chat.send(text)} onStop={chat.stop} streaming={chat.streaming} />
      </div>
    </div>
  );
}
