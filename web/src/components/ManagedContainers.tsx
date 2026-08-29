import { useEffect, useState } from 'react';

import type { ContainerSummary } from '../lib/types';

import { Button, Card, Empty, StateBadge } from './ui';

/**
 * The allowlist. Containers not selected here are invisible to operators and
 * cannot be acted on by anyone — this is the main safety control in the app.
 */
export function ManagedContainers({
  containers,
  managedNames,
  saving,
  onSave,
}: {
  containers: ContainerSummary[];
  managedNames: string[];
  saving: boolean;
  onSave: (names: string[]) => void;
}) {
  const [selected, setSelected] = useState<string[]>(managedNames);

  useEffect(() => setSelected(managedNames), [managedNames]);

  const selectable = containers.filter((container) => !container.isSelf);
  const dirty =
    JSON.stringify([...selected].sort()) !== JSON.stringify([...managedNames].sort());

  const toggle = (name: string) =>
    setSelected((current) =>
      current.includes(name) ? current.filter((entry) => entry !== name) : [...current, name],
    );

  return (
    <Card
      title="Managed containers"
      description="Only these can be started, stopped, restarted, or have their logs read."
      actions={
        <>
          <Button
            variant="ghost"
            onClick={() => setSelected(selectable.map((container) => container.name))}
            disabled={saving}
          >
            Select all
          </Button>
          <Button variant="ghost" onClick={() => setSelected([])} disabled={saving}>
            Clear
          </Button>
          <Button variant="primary" onClick={() => onSave(selected)} disabled={!dirty} busy={saving}>
            Save list
          </Button>
        </>
      }
    >
      {selectable.length === 0 ? (
        <Empty>
          No containers discovered. Check the Docker connection under Diagnostics.
        </Empty>
      ) : (
        <ul className="managed-list">
          {selectable.map((container) => (
            <li key={container.id}>
              <label>
                <input
                  type="checkbox"
                  checked={selected.includes(container.name)}
                  onChange={() => toggle(container.name)}
                />
                <span className="managed-name">{container.name}</span>
                <StateBadge state={container.state} health={container.health} />
                <span className="muted small">{container.image}</span>
              </label>
            </li>
          ))}
        </ul>
      )}

      {containers.some((container) => container.isSelf) && (
        <p className="note">
          DockerDiscordControl's own container is hidden from this list — it can never be
          controlled from here.
        </p>
      )}
    </Card>
  );
}
