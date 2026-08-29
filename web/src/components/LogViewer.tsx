import { useEffect, useRef, useState } from 'react';

import { api } from '../lib/api';
import { useApi } from '../lib/hooks';

import { Button, Spinner } from './ui';

const LINE_CHOICES = [30, 100, 200, 500];

export function LogViewer({
  container,
  onClose,
}: {
  container: string;
  onClose: () => void;
}) {
  const [lines, setLines] = useState(100);
  const [follow, setFollow] = useState(false);
  const bottom = useRef<HTMLDivElement>(null);

  const { data, error, loading, reload } = useApi(
    () => api.logs(container, lines),
    follow ? 5000 : 0,
  );

  // Jump to the newest output whenever it arrives.
  useEffect(() => {
    bottom.current?.scrollIntoView({ block: 'end' });
  }, [data]);

  // Escape closes, as in any modal.
  useEffect(() => {
    const onKey = (event: KeyboardEvent) => {
      if (event.key === 'Escape') onClose();
    };
    window.addEventListener('keydown', onKey);
    return () => window.removeEventListener('keydown', onKey);
  }, [onClose]);

  return (
    <div className="modal-backdrop" onClick={onClose} role="presentation">
      <div
        className="modal"
        role="dialog"
        aria-modal="true"
        aria-label={`Logs for ${container}`}
        onClick={(event) => event.stopPropagation()}
      >
        <header className="modal-head">
          <h2>
            Logs — <code>{container}</code>
          </h2>
          <div className="modal-controls">
            <label className="inline">
              Lines
              <select
                className="input input-slim"
                value={lines}
                onChange={(event) => setLines(Number(event.target.value))}
              >
                {LINE_CHOICES.map((choice) => (
                  <option key={choice} value={choice}>
                    {choice}
                  </option>
                ))}
              </select>
            </label>
            <label className="inline">
              <input
                type="checkbox"
                checked={follow}
                onChange={(event) => setFollow(event.target.checked)}
              />
              Auto-refresh
            </label>
            <Button variant="ghost" onClick={reload}>
              Refresh
            </Button>
            <Button variant="ghost" onClick={onClose}>
              Close
            </Button>
          </div>
        </header>

        <div className="log-body">
          {loading && !data && <Spinner label="Reading logs…" />}
          {error && <p className="banner banner-error">{error.message}</p>}
          {data && data.lines.length === 0 && <p className="muted">No output.</p>}
          {data && data.lines.length > 0 && (
            <pre>
              {data.lines.join('\n')}
              <div ref={bottom} />
            </pre>
          )}
        </div>

        {data && (
          <footer className="modal-foot muted small">
            Showing the last {data.lines.length} line(s). Server maximum is {data.maxLines}.
          </footer>
        )}
      </div>
    </div>
  );
}
