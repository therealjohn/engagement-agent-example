import { useCallback, useEffect, useState } from 'react';
import { NavLink, Outlet, useLocation, useNavigate } from 'react-router';
import {
  Bot, Building2, FileText, Home, ListChecks, LogOut, MessageSquarePlus, Tag, Trash2, Users,
} from 'lucide-react';
import { api, type Thread, type User } from './api';
import { relativeTime } from './components';
import { AppContext } from './hooks';

const HOME_LINKS = [
  { to: '/', label: 'Overview', icon: Home, end: true },
  { to: '/customers', label: 'Customers', icon: Building2 },
  { to: '/followups', label: 'Follow-ups', icon: ListChecks },
  { to: '/stakeholders', label: 'Stakeholders', icon: Users },
  { to: '/reviews', label: 'Reviews', icon: FileText },
  { to: '/labels', label: 'Labels', icon: Tag },
];

export function Layout() {
  const location = useLocation();
  const navigate = useNavigate();
  const [user, setUser] = useState<User>();
  const [threads, setThreads] = useState<Thread[]>([]);
  const agentMode = location.pathname.startsWith('/agent');

  const reloadThreads = useCallback(async () => {
    try {
      setThreads(await api.threads());
    } catch {
      // The recents list is optional; chat pages show their own errors.
    }
  }, []);

  useEffect(() => {
    api.me().then(setUser).catch(() => setUser({ id: 'local', name: 'Local developer' }));
    void reloadThreads();
  }, [reloadThreads]);

  const removeThread = async (thread: Thread) => {
    if (!window.confirm(`Delete "${thread.title || 'New chat'}"?`)) return;
    await api.deleteThread(thread.id).catch(() => undefined);
    await reloadThreads();
    if (location.pathname === `/agent/${thread.id}`) navigate('/agent');
  };

  return (
    <AppContext.Provider value={{ user, threads, reloadThreads }}>
      <div className="app">
        <a className="skip-link" href="#main">Skip to content</a>
        <aside className="sidebar">
          <div className="brand">
            <span className="brand-mark" aria-hidden="true"><Bot size={18} /></span>
            Engagement agent
          </div>
          <div className="segmented" role="group" aria-label="Mode">
            <NavLink to="/" className={() => `segment${agentMode ? '' : ' is-active'}`} aria-current={agentMode ? undefined : 'page'}>Home</NavLink>
            <NavLink to="/agent" className={() => `segment${agentMode ? ' is-active' : ''}`} aria-current={agentMode ? 'page' : undefined}>Agent</NavLink>
          </div>

          {agentMode ? (
            <nav className="sidebar-section" aria-label="Chats">
              <NavLink to="/agent" end className="button button-primary new-chat"><MessageSquarePlus size={16} /> New chat</NavLink>
              <div className="sidebar-heading">Recents</div>
              {threads.length === 0 && <p className="sidebar-empty">No chats yet.</p>}
              <ul className="recents">
                {threads.map((thread) => (
                  <li key={thread.id}>
                    <NavLink to={`/agent/${thread.id}`} className="recent">
                      <span className="recent-title">{thread.title || 'New chat'}</span>
                      <span className="recent-time">{relativeTime(thread.updatedAt)}</span>
                    </NavLink>
                    <button type="button" className="icon-button recent-delete" aria-label={`Delete ${thread.title || 'chat'}`} onClick={() => removeThread(thread)}>
                      <Trash2 size={14} />
                    </button>
                  </li>
                ))}
              </ul>
            </nav>
          ) : (
            <nav className="sidebar-section" aria-label="Main">
              {HOME_LINKS.map(({ to, label, icon: Icon, end }) => (
                <NavLink key={to} to={to} end={end} className="nav-link"><Icon size={16} aria-hidden="true" /> {label}</NavLink>
              ))}
            </nav>
          )}

          <div className="sidebar-footer">
            <span className="user-name" title={user?.name}>{user?.name ?? ' '}</span>
            <a className="icon-button" href="/.auth/logout" aria-label="Sign out" title="Sign out"><LogOut size={16} /></a>
          </div>
        </aside>
        <main id="main" className="main" tabIndex={-1}>
          <Outlet />
        </main>
      </div>
    </AppContext.Provider>
  );
}
