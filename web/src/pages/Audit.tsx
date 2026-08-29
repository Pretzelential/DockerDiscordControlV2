import { useState } from 'react';

import { Banner, Button, Card, Empty, Spinner, timeAgo } from '../components/ui';
import { api } from '../lib/api';
import { useApi } from '../lib/hooks';
import type { AuditEntry } from '../lib/types';

const PAGE_SIZE = 100;

export function AuditPage() {
  const { data, error, loading, reload } = useApi(() => api.audit(PAGE_SIZE), 0);
  const [older, setOlder] = useState<AuditEntry[]>([]);
  const [loadingMore, setLoadingMore] = useState(false);
  const [reachedEnd, setReachedEnd] = useState(false);

  const entries = [...(data?.entries ?? []), ...older];
  const cursor = entries.at(-1)?.id ?? null;
  // A short first page means there is nothing older to fetch.
  const canLoadMore =
    !reachedEnd && cursor !== null && (data?.entries.length ?? 0) === PAGE_SIZE;

  const loadMore = async () => {
    if (!cursor) return;
    setLoadingMore(true);
    try {
      const page = await api.audit(PAGE_SIZE, cursor);
      setOlder((current) => [...current, ...page.entries]);
      if (page.entries.length < PAGE_SIZE) setReachedEnd(true);
    } finally {
      setLoadingMore(false);
    }
  };

  return (
    <>
      <div className="page-head">
        <div>
          <h1>Audit log</h1>
          <p className="muted">
            Every action and every refusal, from Discord and from this UI.
          </p>
        </div>
        <Button
          variant="ghost"
          onClick={() => {
            setOlder([]);
            setReachedEnd(false);
            reload();
          }}
        >
          Refresh
        </Button>
      </div>

      {error && <Banner kind="error">{error.message}</Banner>}
      {loading && !data && <Spinner label="Loading audit log…" />}

      {data && entries.length === 0 && <Empty>Nothing has happened yet.</Empty>}

      {entries.length > 0 && (
        <Card>
          <table className="table">
            <thead>
              <tr>
                <th>When</th>
                <th>Who</th>
                <th>From</th>
                <th>Action</th>
                <th>Target</th>
                <th>Result</th>
              </tr>
            </thead>
            <tbody>
              {entries.map((entry) => (
                <tr key={entry.id} className={entry.ok ? '' : 'row-failed'}>
                  <td title={new Date(entry.ts).toLocaleString()}>{timeAgo(entry.ts)}</td>
                  <td>{entry.actorName}</td>
                  <td>
                    <span className={`source-chip source-${entry.source}`}>{entry.source}</span>
                  </td>
                  <td>
                    <code>{entry.action}</code>
                  </td>
                  <td>{entry.target ?? '—'}</td>
                  <td>
                    {entry.ok ? (
                      <span className="badge badge-ok">ok</span>
                    ) : (
                      <span className="badge badge-bad" title={entry.detail ?? undefined}>
                        refused
                      </span>
                    )}
                    {entry.detail && <span className="muted small"> {entry.detail}</span>}
                  </td>
                </tr>
              ))}
            </tbody>
          </table>

          {canLoadMore && (
            <div className="row center">
              <Button onClick={() => void loadMore()} busy={loadingMore}>
                Load older
              </Button>
            </div>
          )}
        </Card>
      )}
    </>
  );
}
