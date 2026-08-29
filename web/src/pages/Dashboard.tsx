import { useMemo, useState } from 'react';

import { ContainerCard } from '../components/ContainerCard';
import { LogViewer } from '../components/LogViewer';
import { Banner, Button, Empty, Spinner } from '../components/ui';
import { api, describeError } from '../lib/api';
import { useApi } from '../lib/hooks';
import type { ContainerAction, SessionUser } from '../lib/types';

const POLL_MS = 5000;

type Filter = 'all' | 'running' | 'stopped';

export function DashboardPage({
  user,
  notify,
}: {
  user: SessionUser;
  notify: (kind: 'ok' | 'error' | 'info', message: string) => void;
}) {
  const { data, error, loading, reload } = useApi(() => api.containers(), POLL_MS);

  const [filter, setFilter] = useState<Filter>('all');
  const [query, setQuery] = useState('');
  const [busy, setBusy] = useState<Record<string, ContainerAction>>({});
  const [logsFor, setLogsFor] = useState<string | null>(null);

  const containers = data?.containers ?? [];

  const visible = useMemo(() => {
    const needle = query.trim().toLowerCase();
    return containers
      .filter((container) => {
        if (filter === 'running') return container.state === 'running';
        if (filter === 'stopped') return container.state !== 'running';
        return true;
      })
      .filter((container) => container.name.toLowerCase().includes(needle));
  }, [containers, filter, query]);

  const runningCount = containers.filter((container) => container.state === 'running').length;
  const unhealthy = containers.filter((container) => container.health === 'unhealthy').length;

  const act = async (name: string, action: ContainerAction) => {
    setBusy((current) => ({ ...current, [name]: action }));
    try {
      const result = await api.act(name, action);
      notify(result.changed ? 'ok' : 'info', result.message);
      reload();
    } catch (caught) {
      notify('error', describeError(caught) ?? 'Action failed.');
    } finally {
      setBusy((current) => {
        const next = { ...current };
        delete next[name];
        return next;
      });
    }
  };

  return (
    <>
      <div className="page-head">
        <div>
          <h1>Containers</h1>
          <p className="muted">
            {containers.length} visible · {runningCount} running
            {unhealthy > 0 && <span className="warn-text"> · {unhealthy} unhealthy</span>}
            {data && data.totalDiscovered > containers.length && (
              <span className="muted"> · {data.totalDiscovered} discovered on the host</span>
            )}
          </p>
        </div>

        <div className="row">
          <input
            className="input input-search"
            type="search"
            placeholder="Filter by name…"
            value={query}
            onChange={(event) => setQuery(event.target.value)}
          />
          <div className="segmented">
            {(['all', 'running', 'stopped'] as Filter[]).map((option) => (
              <button
                key={option}
                type="button"
                className={filter === option ? 'active' : ''}
                onClick={() => setFilter(option)}
              >
                {option}
              </button>
            ))}
          </div>
          <Button variant="ghost" onClick={reload}>
            Refresh
          </Button>
        </div>
      </div>

      {error && (
        <Banner kind="error">
          {error.message}
          {error.status >= 500 && ' — check the Docker connection under Settings → Diagnostics.'}
        </Banner>
      )}

      {loading && !data && <Spinner label="Reading container list…" />}

      {data && visible.length === 0 && (
        <Empty>
          {containers.length === 0
            ? 'No containers are visible to you yet. An admin needs to add containers to the managed list.'
            : 'No containers match that filter.'}
        </Empty>
      )}

      <div className="grid">
        {visible.map((container) => (
          <ContainerCard
            key={container.id}
            container={container}
            permissions={user.permissions}
            busy={busy[container.name] ?? null}
            onAction={(action) => void act(container.name, action)}
            onLogs={() => setLogsFor(container.name)}
          />
        ))}
      </div>

      {logsFor && <LogViewer container={logsFor} onClose={() => setLogsFor(null)} />}
    </>
  );
}
