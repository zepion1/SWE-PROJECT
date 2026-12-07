import { useEffect, useState } from "react";

export interface SearchOption {
  id: string;
  title: string;
  detail: string;
}

export function SearchPicker({ id, label, listLabel, placeholder, selected, query, options, message, error, updating = false, onQuery, onSelect }: {
  id: string;
  label: string;
  listLabel: string;
  placeholder: string;
  selected?: SearchOption;
  query: string | null;
  options: SearchOption[];
  message?: string;
  error?: string;
  updating?: boolean;
  onQuery: (query: string | null) => void;
  onSelect: (option: SearchOption) => void;
}) {
  const [open, setOpen] = useState(false);
  const [highlight, setHighlight] = useState(-1);
  const active = options[highlight];
  const listId = `${id}-results`;
  const popup = open && (options.length > 0 || Boolean(message || error));

  useEffect(() => {
    if (popup && active) document.getElementById(`${id}-option-${highlight}`)?.scrollIntoView?.({ block: "nearest" });
  }, [active, highlight, id, popup]);

  function close() {
    setOpen(false);
    setHighlight(-1);
    onQuery(null);
  }

  function pick(option: SearchOption) {
    if (updating) return;
    onSelect(option);
    close();
  }

  return <div className="rh-field rh-product-picker">
    <label htmlFor={id}>{label}</label>
    <input id={id} role="combobox" autoComplete="off" aria-autocomplete="list" aria-expanded={popup}
      aria-controls={popup ? listId : undefined}
      aria-activedescendant={popup && active ? `${id}-option-${highlight}` : undefined}
      placeholder={placeholder} value={query ?? (selected ? `${selected.title} · ${selected.detail}` : "")}
      onFocus={(event) => { setOpen(true); event.currentTarget.select(); }}
      onClick={() => setOpen(true)}
      onBlur={close}
      onChange={(event) => { setOpen(true); setHighlight(-1); onQuery(event.target.value.slice(0, 100)); }}
      onKeyDown={(event) => {
        if (event.key === "ArrowDown" || event.key === "ArrowUp") {
          event.preventDefault();
          setOpen(true);
          const step = event.key === "ArrowDown" ? 1 : -1;
          if (!updating && options.length) setHighlight((index) => index < 0
            ? (step === 1 ? 0 : options.length - 1)
            : Math.max(0, Math.min(options.length - 1, index + step)));
        } else if (event.key === "Enter" && open) {
          event.preventDefault();
          if (active) pick(active);
        } else if (event.key === "Escape" && open) {
          event.preventDefault();
          close();
        }
      }} />
    {popup && <div className="rh-product-options">
      <ul id={listId} role="listbox" aria-label={listLabel} aria-busy={updating}>
        {options.map((option, index) => <li key={option.id} id={`${id}-option-${index}`} role="option"
          aria-selected={selected?.id === option.id} aria-disabled={updating} data-highlighted={index === highlight}
          onMouseDown={(event) => event.preventDefault()} onClick={() => pick(option)}>
          <strong>{option.title}</strong><small>{option.detail}</small>
        </li>)}
      </ul>
      {error && <p role="alert">{error}</p>}
      {message && <p role="status">{message}</p>}
    </div>}
  </div>;
}
