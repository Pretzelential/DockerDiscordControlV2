import { useState } from 'react';

import { ManagedContainers } from '../components/ManagedContainers';
import { SettingsForm } from '../components/SettingsForm';
import { Banner, Button, Card, Spinner } from '../components/ui';
import { api, describeError } from '../lib/api';
import { useApi } from '../lib/hooks';
import { SETTINGS_GROUPS } from '../lib/settings-schema';
import type { Settings } from '../lib/types';

/** Only the groups needed to get running; the rest live on the Settings page. */
const SETUP_GROUPS = SETTINGS_GROUPS.filter((group) => group.id === 'discord' || group.id === 'roles');

export function SetupPage({
  notify,
  onSaved,
  onDone,
}: {
  notify: (kind: 'ok' | 'error' | 'info', message: string) => void;
  /** Tells the shell to re-check whether the instance is configured now. */
  onSaved: () => void;
  onDone: () => void;
}) {
  const settings = useApi(() => api.settings(), 0);
  const containers = useApi(() => api.containers(), 0);
  const bot = useApi(() => api.bot(), 0);

  const [saving, setSaving] = useState(false);
  const [savingManaged, setSavingManaged] = useState(false);

  const save = async (patch: Partial<Settings>) => {
    setSaving(true);
    try {
      await api.updateSettings(patch);
      notify('ok', 'Saved.');
      settings.reload();
      onSaved();
    } catch (caught) {
      notify('error', describeError(caught) ?? 'Could not save.');
    } finally {
      setSaving(false);
    }
  };

  const saveManaged = async (names: string[]) => {
    setSavingManaged(true);
    try {
      await api.setManaged(names);
      notify('ok', `${names.length} container(s) will be manageable.`);
      settings.reload();
      containers.reload();
      onSaved();
    } catch (caught) {
      notify('error', describeError(caught) ?? 'Could not save the list.');
    } finally {
      setSavingManaged(false);
    }
  };

  if (settings.loading && !settings.data) return <Spinner label="Loading…" />;
  if (settings.error) return <Banner kind="error">{settings.error.message}</Banner>;
  if (!settings.data) return null;

  const current = settings.data.settings;
  const managedCount = settings.data.managed.length;

  const steps = [
    { label: 'Instance claimed', done: current.ownerUserId !== null },
    { label: 'Discord bot connected', done: settings.data.bot.ready },
    { label: 'Server selected', done: current.guildId !== null },
    { label: 'Admin role mapped', done: current.adminRoleIds.length > 0 },
    { label: 'Control channel chosen', done: current.controlChannelId !== null },
    { label: 'Containers selected', done: managedCount > 0 },
  ];

  const ready = steps.every((step) => step.done);

  return (
    <>
      <div className="page-head">
        <div>
          <h1>Set up DockerDiscordControl</h1>
          <p className="muted">
            You are the owner of this instance. Work down the list — everything is saved as you go.
          </p>
        </div>
      </div>

      <Card title="Progress">
        <ol className="checklist">
          {steps.map((step) => (
            <li key={step.label} className={step.done ? 'done' : ''}>
              <span aria-hidden="true">{step.done ? '✓' : '○'}</span> {step.label}
            </li>
          ))}
        </ol>

        {!settings.data.bot.ready && bot.data && (
          <Banner kind="warn">
            The bot is not in a server yet, or its token is wrong.{' '}
            <a href={bot.data.inviteUrl} target="_blank" rel="noreferrer">
              Invite the bot
            </a>{' '}
            and then reload this page.
          </Banner>
        )}
      </Card>

      <SettingsForm
        groups={SETUP_GROUPS}
        settings={current}
        containers={containers.data?.containers ?? []}
        saving={saving}
        onSave={(patch) => void save(patch)}
        submitLabel="Save and continue"
      />

      <ManagedContainers
        containers={containers.data?.containers ?? []}
        managedNames={settings.data.managed.map((entry) => entry.name)}
        saving={savingManaged}
        onSave={(names) => void saveManaged(names)}
      />

      <div className="save-bar">
        <span className="muted small">
          {ready
            ? 'Everything is configured. The bot is ready to use.'
            : 'Finish the checklist above to start using the bot.'}
        </span>
        <Button variant="primary" onClick={onDone} disabled={!current.guildId}>
          Go to dashboard
        </Button>
      </div>
    </>
  );
}
