import { useState, type ReactNode } from 'react';

import { ManagedContainers } from '../components/ManagedContainers';
import { SettingsForm } from '../components/SettingsForm';
import { Banner, Button, Card, Spinner } from '../components/ui';
import { api, describeError } from '../lib/api';
import { useApi } from '../lib/hooks';
import { SETTINGS_GROUPS } from '../lib/settings-schema';
import type { Settings } from '../lib/types';

export function SettingsPage({
  notify,
  onSaved,
}: {
  notify: (kind: 'ok' | 'error' | 'info', message: string) => void;
  /** Tells the shell to re-check whether the instance is configured now. */
  onSaved: () => void;
}) {
  const settings = useApi(() => api.settings(), 0);
  const containers = useApi(() => api.containers(), 0);

  const [saving, setSaving] = useState(false);
  const [savingManaged, setSavingManaged] = useState(false);
  const [testing, setTesting] = useState(false);

  const save = async (patch: Partial<Settings>) => {
    setSaving(true);
    try {
      const result = await api.updateSettings(patch);
      notify('ok', 'Settings saved.');
      if (result.signedOutOthers > 0) {
        notify(
          'info',
          `Signed out ${result.signedOutOthers} other session(s) because the role mapping changed.`,
        );
      }
      settings.reload();
      onSaved();
    } catch (caught) {
      notify('error', describeError(caught) ?? 'Could not save settings.');
    } finally {
      setSaving(false);
    }
  };

  const saveManaged = async (names: string[]) => {
    setSavingManaged(true);
    try {
      await api.setManaged(names);
      notify('ok', `Managed list updated (${names.length} container(s)).`);
      settings.reload();
      containers.reload();
    } catch (caught) {
      notify('error', describeError(caught) ?? 'Could not update the list.');
    } finally {
      setSavingManaged(false);
    }
  };

  const runAction = async (label: string, run: () => Promise<unknown>) => {
    setTesting(true);
    try {
      const result = await run();
      notify('ok', `${label}: ${describe(result)}`);
    } catch (caught) {
      notify('error', describeError(caught) ?? `${label} failed.`);
    } finally {
      setTesting(false);
    }
  };

  if (settings.loading && !settings.data) return <Spinner label="Loading settings…" />;
  if (settings.error) return <Banner kind="error">{settings.error.message}</Banner>;
  if (!settings.data) return null;

  const { environment, managed, bot } = settings.data;

  return (
    <>
      <div className="page-head">
        <div>
          <h1>Settings</h1>
          <p className="muted">
            Changes apply immediately — no restart needed.
          </p>
        </div>
      </div>

      <SettingsForm
        groups={SETTINGS_GROUPS}
        settings={settings.data.settings}
        containers={containers.data?.containers ?? []}
        saving={saving}
        onSave={(patch) => void save(patch)}
      />

      <ManagedContainers
        containers={containers.data?.containers ?? []}
        managedNames={managed.map((entry) => entry.name)}
        saving={savingManaged}
        onSave={(names) => void saveManaged(names)}
      />

      <Card
        title="Diagnostics"
        description="Check the moving parts without opening a shell."
        actions={
          <>
            <Button onClick={() => void runAction('Docker', () => api.testDocker())} busy={testing}>
              Test Docker
            </Button>
            <Button
              onClick={() => void runAction('Commands', () => api.syncCommands())}
              busy={testing}
            >
              Re-register commands
            </Button>
            <Button
              onClick={() => void runAction('Status message', () => api.refreshStatusMessage())}
              busy={testing}
            >
              Refresh status message
            </Button>
          </>
        }
      >
        <dl className="env-grid">
          <Row label="Discord bot">
            {bot.ready ? `connected as ${bot.identity ?? 'unknown'}` : 'not connected'}
          </Row>
          <Row label="Docker endpoint">{environment.dockerHost}</Row>
          <Row label="Docker access">{environment.dockerAccess}</Row>
          <Row label="Listening on">
            {environment.host}:{environment.port}
          </Row>
          <Row label="Public URL">{environment.publicUrl}</Row>
          <Row label="OAuth2 redirect">
            <code>{environment.oauthRedirectUri}</code>
            <span className="muted small"> — must match the Discord developer portal exactly</span>
          </Row>
          <Row label="Data directory">{environment.dataDir}</Row>
          <Row label="Session lifetime">{environment.sessionTtlHours}h</Row>
          <Row label="Behind a proxy">{environment.trustProxy ? 'yes' : 'no'}</Row>
        </dl>

        <p className="note">
          These come from <code>.env</code> and need a container restart to change. Everything
          above is stored in the database and editable here.
        </p>
      </Card>
    </>
  );
}

function Row({ label, children }: { label: string; children: ReactNode }) {
  return (
    <div>
      <dt>{label}</dt>
      <dd>{children}</dd>
    </div>
  );
}

function describe(result: unknown): string {
  if (result && typeof result === 'object') {
    const value = result as Record<string, unknown>;
    if (typeof value.version === 'string') {
      return `Docker ${value.version} (API ${String(value.apiVersion)}), ${String(
        value.containers,
      )} containers`;
    }
    if (typeof value.commands === 'number') return `${value.commands} command(s) registered`;
  }
  return 'ok';
}
