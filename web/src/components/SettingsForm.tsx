import { useEffect, useMemo, useRef, useState } from 'react';

import { api } from '../lib/api';
import { useApi } from '../lib/hooks';
import {
  EDITABLE_KEYS,
  type SettingField,
  type SettingsGroup,
  type SettingsKey,
} from '../lib/settings-schema';
import type { ContainerSummary, Settings } from '../lib/types';

import { MultiSelect, SingleSelect, type Choice } from './MultiSelect';
import { Banner, Button, Card } from './ui';

/**
 * Renders whatever `groups` describe. Every control is derived from the field's
 * `kind`, so a new setting needs no code here — see `lib/settings-schema.ts`.
 */
export function SettingsForm({
  groups,
  settings,
  containers,
  saving,
  onSave,
  submitLabel = 'Save changes',
}: {
  groups: SettingsGroup[];
  settings: Settings;
  containers: ContainerSummary[];
  saving: boolean;
  onSave: (patch: Partial<Settings>) => void;
  submitLabel?: string;
}) {
  const [draft, setDraft] = useState<Settings>(settings);
  const serverSnapshot = useRef(JSON.stringify(settings));

  /**
   * Adopt server state when it actually changes, compared by value.
   *
   * Comparing by object identity meant every refetch handed us a fresh object
   * and reset the form, wiping half-finished edits even when the server had
   * returned exactly the same values.
   */
  useEffect(() => {
    const incoming = JSON.stringify(settings);
    if (incoming === serverSnapshot.current) return;

    serverSnapshot.current = incoming;
    setDraft(settings);
  }, [settings]);

  // Pickers follow the *draft* guild, so choosing a server immediately
  // repopulates channels and roles without saving first.
  const guildId = draft.guildId;

  const guilds = useApi(() => api.guilds(), 0);
  const channels = useApi(
    () => (guildId ? api.channels(guildId) : Promise.resolve({ guildId: '', channels: [] })),
    0,
  );
  const roles = useApi(
    () => (guildId ? api.roles(guildId) : Promise.resolve({ guildId: '', roles: [] })),
    0,
  );

  // Refetch when the selected guild changes.
  useEffect(() => {
    channels.reload();
    roles.reload();
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [guildId]);

  const choices = useMemo(
    () => ({
      guild: (guilds.data?.guilds ?? []).map(
        (guild): Choice => ({ value: guild.id, label: guild.name }),
      ),
      channel: (channels.data?.channels ?? []).map(
        (channel): Choice => ({
          value: channel.id,
          label: channel.parentName ? `${channel.parentName} / #${channel.name}` : `#${channel.name}`,
        }),
      ),
      role: (roles.data?.roles ?? []).map(
        (role): Choice => ({ value: role.id, label: role.name }),
      ),
      container: containers
        .filter((container) => !container.isSelf)
        .map((container): Choice => ({ value: container.name, label: container.name })),
    }),
    [guilds.data, channels.data, roles.data, containers],
  );

  const set = <K extends SettingsKey,>(key: K, value: Settings[K]) =>
    setDraft((current) => ({ ...current, [key]: value }));

  const patch = useMemo(() => {
    const changes: Partial<Settings> = {};
    for (const key of EDITABLE_KEYS) {
      if (JSON.stringify(draft[key]) !== JSON.stringify(settings[key])) {
        (changes as Record<string, unknown>)[key] = draft[key];
      }
    }
    return changes;
  }, [draft, settings]);

  const dirty = Object.keys(patch).length > 0;

  const control = (field: SettingField) => {
    if (field.requiresGuild && !guildId) {
      return <p className="muted">Choose a Discord server first.</p>;
    }

    switch (field.kind.type) {
      case 'guild':
        return (
          <SingleSelect
            choices={choices.guild}
            value={draft.guildId}
            onChange={(value) => set('guildId', value)}
            placeholder={guilds.loading ? 'Loading servers…' : 'Select a server'}
          />
        );

      case 'channel':
        return (
          <SingleSelect
            choices={choices.channel}
            value={draft[field.key] as string | null}
            onChange={(value) => set(field.key, value as Settings[SettingsKey])}
            placeholder={channels.loading ? 'Loading channels…' : 'Not set'}
          />
        );

      case 'channels':
        return (
          <MultiSelect
            choices={choices.channel}
            selected={draft[field.key] as string[]}
            onChange={(value) => set(field.key, value as Settings[SettingsKey])}
            emptyLabel="No text channels found."
          />
        );

      case 'roles':
        return (
          <MultiSelect
            choices={choices.role}
            selected={draft[field.key] as string[]}
            onChange={(value) => set(field.key, value as Settings[SettingsKey])}
            emptyLabel="No roles found in this server."
          />
        );

      case 'containers':
        return (
          <MultiSelect
            choices={choices.container}
            selected={draft[field.key] as string[]}
            onChange={(value) => set(field.key, value as Settings[SettingsKey])}
            emptyLabel="No containers discovered."
          />
        );

      case 'boolean':
        return (
          <label className="inline">
            <input
              type="checkbox"
              checked={draft[field.key] as boolean}
              onChange={(event) => set(field.key, event.target.checked as Settings[SettingsKey])}
            />
            {(draft[field.key] as boolean) ? 'Enabled' : 'Disabled'}
          </label>
        );

      case 'number': {
        const { min, max, step, unit } = field.kind;
        return (
          <NumberField
            value={draft[field.key] as number}
            min={min}
            max={max}
            step={step}
            unit={unit}
            onChange={(next) => set(field.key, next as Settings[SettingsKey])}
          />
        );
      }

      case 'select':
        return (
          <SingleSelect
            choices={field.kind.options}
            value={draft[field.key] as string}
            onChange={(value) =>
              set(field.key, (value ?? draft[field.key]) as Settings[SettingsKey])
            }
            placeholder="Select…"
          />
        );

      case 'text':
        return (
          <input
            className="input"
            type="text"
            placeholder={field.kind.placeholder}
            value={draft[field.key] as string}
            onChange={(event) => set(field.key, event.target.value as Settings[SettingsKey])}
          />
        );
    }
  };

  return (
    <>
      {guilds.error && <Banner kind="error">Could not load Discord servers: {guilds.error.message}</Banner>}

      {groups.map((group) => (
        <Card key={group.id} title={group.title} description={group.description}>
          <div className="fields">
            {group.fields
              .filter((field) => !field.visibleWhen || field.visibleWhen(draft))
              .map((field) => (
                <div className="field" key={field.key}>
                  <div className="field-label">
                    <label>{field.label}</label>
                    {field.help && <p className="muted small">{field.help}</p>}
                  </div>
                  <div className="field-control">{control(field)}</div>
                </div>
              ))}
          </div>
        </Card>
      ))}

      <div className="save-bar">
        <span className="muted small">
          {dirty
            ? `${Object.keys(patch).length} unsaved change(s)`
            : 'Everything is saved.'}
        </span>
        <div className="row">
          <Button variant="ghost" onClick={() => setDraft(settings)} disabled={!dirty || saving}>
            Discard
          </Button>
          <Button variant="primary" onClick={() => onSave(patch)} disabled={!dirty} busy={saving}>
            {submitLabel}
          </Button>
        </div>
      </div>
    </>
  );
}

/**
 * Number input that survives being edited.
 *
 * Binding straight to `Number(event.target.value)` meant clearing the box sent
 * `0`, which is below the minimum for several settings — and because a patch is
 * all-or-nothing, that one field rejected the entire save with a message that
 * did not say which field was at fault. Text is kept locally while typing and
 * only committed when it is a valid, in-range number.
 */
function NumberField({
  value,
  min,
  max,
  step,
  unit,
  onChange,
}: {
  value: number;
  min: number;
  max: number;
  step?: number;
  unit?: string;
  onChange: (next: number) => void;
}) {
  const [text, setText] = useState(String(value));

  // Adopt the committed value when it changes underneath us (save, reload).
  useEffect(() => setText(String(value)), [value]);

  const parsed = Number(text);
  const invalid =
    text.trim() === '' || !Number.isFinite(parsed) || parsed < min || parsed > max;

  return (
    <span className="inline">
      <input
        className={`input input-slim${invalid ? ' input-invalid' : ''}`}
        type="number"
        min={min}
        max={max}
        step={step ?? 1}
        value={text}
        aria-invalid={invalid}
        onChange={(event) => {
          const next = event.target.value;
          setText(next);

          const candidate = Number(next);
          if (next.trim() !== '' && Number.isFinite(candidate) && candidate >= min && candidate <= max) {
            onChange(candidate);
          }
        }}
        onBlur={() => {
          // Leaving the field mid-edit restores the last committed value rather
          // than leaving an unsavable number on screen.
          if (invalid) setText(String(value));
        }}
      />
      {unit && <span className="muted small">{unit}</span>}
      {invalid && (
        <span className="muted small">
          must be {min}–{max}
        </span>
      )}
    </span>
  );
}
