import type { ContainerAction, ContainerSummary, Permission } from '../lib/types';

import { Button, StateBadge, timeAgo } from './ui';

export function ContainerCard({
  container,
  permissions,
  busy,
  onAction,
  onLogs,
}: {
  container: ContainerSummary;
  permissions: Permission[];
  busy: ContainerAction | null;
  onAction: (action: ContainerAction) => void;
  onLogs: () => void;
}) {
  const running = container.state === 'running';
  const canAct = permissions.includes('action') && container.managed;
  const canReadLogs = permissions.includes('logs') && container.managed;

  const ports = container.ports
    .filter((port) => port.publicPort)
    .map((port) => `${port.publicPort}→${port.privatePort}/${port.type}`);

  return (
    <article className={`container-card${container.managed ? '' : ' container-card-readonly'}`}>
      <header>
        <div className="container-title">
          <h3>{container.name}</h3>
          <StateBadge state={container.state} health={container.health} />
        </div>
        <p className="muted small">{container.image}</p>
      </header>

      <dl className="container-meta">
        <div>
          <dt>Status</dt>
          <dd>{container.status || '—'}</dd>
        </div>
        <div>
          <dt>Created</dt>
          <dd>{timeAgo(container.created * 1000)}</dd>
        </div>
        {ports.length > 0 && (
          <div>
            <dt>Ports</dt>
            <dd>{ports.join(', ')}</dd>
          </div>
        )}
      </dl>

      {container.isSelf && (
        <p className="note">This is DockerDiscordControl itself — it can never be controlled here.</p>
      )}
      {!container.managed && !container.isSelf && (
        <p className="note">Not managed. Add it under Settings → Containers to control it.</p>
      )}

      <footer className="container-actions">
        <Button
          variant="primary"
          onClick={() => onAction('start')}
          disabled={!canAct || running}
          busy={busy === 'start'}
          title={running ? 'Already running' : undefined}
        >
          Start
        </Button>
        <Button
          variant="danger"
          onClick={() => onAction('stop')}
          disabled={!canAct || !running}
          busy={busy === 'stop'}
        >
          Stop
        </Button>
        <Button
          onClick={() => onAction('restart')}
          disabled={!canAct || !running}
          busy={busy === 'restart'}
        >
          Restart
        </Button>
        <Button variant="ghost" onClick={onLogs} disabled={!canReadLogs}>
          Logs
        </Button>
      </footer>
    </article>
  );
}
