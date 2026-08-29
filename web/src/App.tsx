import { useCallback, useEffect, useRef, useState } from 'react';

import { Layout, type NavItem } from './components/Layout';
import { Banner, Spinner, Toasts } from './components/ui';
import { api } from './lib/api';
import { useApi, useRoute, useToasts } from './lib/hooks';
import { AuditPage } from './pages/Audit';
import { DashboardPage } from './pages/Dashboard';
import { LoginPage } from './pages/Login';
import { SettingsPage } from './pages/Settings';
import { SetupPage } from './pages/Setup';

export function App() {
  const [path, navigate] = useRoute();
  const { toasts, push, dismiss } = useToasts();

  // Health polls, so `configured` here stays fresh without extra plumbing;
  // /api/me is fetched once and only supplies the initial value.
  const health = useApi(() => api.health(), 30_000);
  const me = useApi(() => api.me(), 0);

  const [signedOut, setSignedOut] = useState(false);
  const autoRouted = useRef(false);

  // A 401 from any page means the session went away; show the login screen.
  useEffect(() => {
    if (me.error?.isUnauthorized) setSignedOut(true);
  }, [me.error]);

  /**
   * Land an admin on setup ONCE, when an unconfigured instance first loads.
   *
   * This used to be a derived override that forced every route to /setup while
   * unconfigured, which made the nav tabs look completely dead — clicking them
   * changed the path but never the rendered page.
   */
  useEffect(() => {
    if (autoRouted.current || !me.data) return;
    if (me.data.configured || !me.data.user.permissions.includes('manage')) return;
    if (window.location.pathname !== '/') return;

    autoRouted.current = true;
    navigate('/setup');
  }, [me.data, navigate]);

  const logout = useCallback(async () => {
    try {
      await api.logout();
    } finally {
      setSignedOut(true);
      navigate('/login');
    }
  }, [navigate]);

  /** Called after a save that could change whether the instance is configured. */
  const refreshSession = useCallback(() => {
    me.reload();
    health.reload();
    // `reload` is stable, so this callback is too — safe to pass to children.
  }, [me.reload, health.reload]);

  if (me.loading && !me.data && !me.error) return <Spinner label="Starting…" />;

  // Not signed in: the only thing to show is the login screen.
  if (signedOut || me.error?.isUnauthorized || !me.data) {
    const reason = new URLSearchParams(window.location.search).get('error');

    if (me.error && !me.error.isUnauthorized) {
      return (
        <div className="centered">
          <div className="login-card">
            <Banner kind="error">{me.error.message}</Banner>
          </div>
        </div>
      );
    }
    return <LoginPage reason={reason} />;
  }

  const { user, isOwner } = me.data;
  const isAdmin = user.permissions.includes('manage');
  const configured = health.data?.configured ?? me.data.configured;

  const nav: NavItem[] = [
    { path: '/', label: 'Containers' },
    ...(isAdmin
      ? [
          // Setup stays reachable until it is finished, so nobody gets stranded.
          ...(configured ? [] : [{ path: '/setup', label: 'Setup' }]),
          { path: '/settings', label: 'Settings' },
          { path: '/audit', label: 'Audit log' },
        ]
      : []),
  ];

  const notify = (kind: 'ok' | 'error' | 'info', message: string) => push(kind, message);

  const page = () => {
    if (!configured && !isAdmin) {
      return (
        <Banner kind="warn">
          This instance is still being set up. Ask an admin to finish configuration.
        </Banner>
      );
    }

    switch (path) {
      case '/setup':
        return isAdmin ? (
          <SetupPage
            notify={notify}
            onSaved={refreshSession}
            onDone={() => {
              refreshSession();
              navigate('/');
            }}
          />
        ) : (
          <Banner kind="error">Only admins can access setup.</Banner>
        );

      case '/settings':
        return isAdmin ? (
          <SettingsPage notify={notify} onSaved={refreshSession} />
        ) : (
          <Banner kind="error">Only admins can change settings.</Banner>
        );

      case '/audit':
        return isAdmin ? (
          <AuditPage />
        ) : (
          <Banner kind="error">Only admins can read the audit log.</Banner>
        );

      case '/':
      case '/login':
        return <DashboardPage user={user} notify={notify} />;

      default:
        return (
          <Banner kind="warn">
            Nothing here.{' '}
            <button type="button" className="link" onClick={() => navigate('/')}>
              Back to containers
            </button>
          </Banner>
        );
    }
  };

  return (
    <>
      <Layout
        user={user}
        nav={nav}
        currentPath={path}
        onNavigate={navigate}
        onLogout={() => void logout()}
        botReady={health.data?.bot ?? false}
      >
        {isOwner && !configured && (
          <Banner kind="info">
            You claimed this instance, so you are permanently an admin here — a broken role
            mapping can never lock you out.
          </Banner>
        )}
        {!configured && isAdmin && path !== '/setup' && (
          <Banner kind="warn">
            Setup is not finished, so the bot will refuse commands.{' '}
            <button type="button" className="link" onClick={() => navigate('/setup')}>
              Finish setup
            </button>
          </Banner>
        )}
        {page()}
      </Layout>

      <Toasts toasts={toasts} onDismiss={dismiss} />
    </>
  );
}
