export interface Choice {
  value: string;
  label: string;
  hint?: string;
}

/**
 * A stored id whose option list has not loaded (Discord unreachable, bot removed
 * from the server, rate limited) must still be visible — otherwise a saved
 * setting looks like it was silently wiped.
 */
function withUnknown(choices: Choice[], selected: string[]): Choice[] {
  const known = new Set(choices.map((choice) => choice.value));
  const missing = selected
    .filter((value) => !known.has(value))
    .map((value): Choice => ({ value, label: `Unknown (${value})`, hint: 'not found in Discord' }));

  return missing.length > 0 ? [...choices, ...missing] : choices;
}

/**
 * Checkbox list rather than a native multi-select: far easier to use with a
 * handful of Discord roles, and needs no extra dependency.
 */
export function MultiSelect({
  choices,
  selected,
  onChange,
  emptyLabel = 'Nothing to choose from yet.',
}: {
  choices: Choice[];
  selected: string[];
  onChange: (next: string[]) => void;
  emptyLabel?: string;
}) {
  const options = withUnknown(choices, selected);

  // Only truly empty when there is nothing to show AND nothing selected.
  if (options.length === 0) return <p className="muted">{emptyLabel}</p>;

  const toggle = (value: string) => {
    onChange(
      selected.includes(value)
        ? selected.filter((entry) => entry !== value)
        : [...selected, value],
    );
  };

  return (
    <div className="multiselect">
      {options.map((choice) => (
        <label key={choice.value} className="multiselect-item">
          <input
            type="checkbox"
            checked={selected.includes(choice.value)}
            onChange={() => toggle(choice.value)}
          />
          <span>{choice.label}</span>
          {choice.hint && <span className="muted small">{choice.hint}</span>}
        </label>
      ))}
    </div>
  );
}

export function SingleSelect({
  choices,
  value,
  onChange,
  placeholder = 'Not set',
}: {
  choices: Choice[];
  value: string | null;
  onChange: (next: string | null) => void;
  placeholder?: string;
}) {
  const options = withUnknown(choices, value === null ? [] : [value]);

  return (
    <select
      className="input"
      value={value ?? ''}
      onChange={(event) => onChange(event.target.value === '' ? null : event.target.value)}
    >
      <option value="">{placeholder}</option>
      {options.map((choice) => (
        <option key={choice.value} value={choice.value}>
          {choice.label}
        </option>
      ))}
    </select>
  );
}
