import { useRef, useState } from "react";
import { ITEM_TYPE } from "../types";
import { Dialog } from "./Dialog";
import { defaultFilters, type HuntFilters } from "./useHuntFilters";

type ToolbarProps = {
  filters: HuntFilters;
  setFilters: (next: HuntFilters) => void;
  countClues: (next: HuntFilters) => number;
};

const itemTypes = [ITEM_TYPE.photo, ITEM_TYPE.video, ITEM_TYPE.irl];

export function HuntToolbar(props: ToolbarProps) {
  const { filters, setFilters } = props;
  const search = useRef<HTMLInputElement>(null);
  const [open, setOpen] = useState(false);
  const active = filters.sort !== "original" || filters.types.length > 0;

  function clearSearch() {
    setFilters({ ...filters, search: "" });
    search.current?.focus();
  }

  return (
    <div className="hunt-toolbar">
      <div className="hunt-search">
        <input
          ref={search}
          type="search"
          aria-label="Search clues"
          placeholder="Search clues"
          value={filters.search}
          onChange={e => setFilters({ ...filters, search: e.target.value })}
        />
        {filters.search && (
          <button type="button" aria-label="Clear search" onClick={clearSearch}>×</button>
        )}
      </div>
      <button
        type="button"
        className={`icon-btn alt${active ? " on" : ""}`}
        aria-label={active ? "Sort & filter (active)" : "Sort & filter"}
        aria-haspopup="dialog"
        title="Sort & filter"
        onClick={() => setOpen(true)}
      >
        <svg aria-hidden="true" width="24" height="24" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2">
          <path d="M3 7h4m6 0h8M3 17h8m6 0h4" />
          <circle cx="10" cy="7" r="3" />
          <circle cx="14" cy="17" r="3" />
        </svg>
      </button>
      <label className="hunt-hide">
        <input type="checkbox" checked={filters.hideCompleted}
          onChange={e => setFilters({ ...filters, hideCompleted: e.target.checked })} />
        Hide completed
      </label>
      {open && <FilterDialog {...props} onClose={() => setOpen(false)} />}
    </div>
  );
}

function FilterDialog({ filters, setFilters, countClues, onClose }: ToolbarProps & { onClose: () => void }) {
  const [draft, setDraft] = useState(filters);
  const count = countClues(draft);

  function toggleType(type: HuntFilters["types"][number]) {
    const types = draft.types.includes(type)
      ? draft.types.filter(t => t !== type)
      : [...draft.types, type];
    setDraft({ ...draft, types });
  }

  function apply() {
    setFilters(draft);
    onClose();
  }

  return (
    <Dialog
      title="Sort & filter"
      cardClassName="hunt-filters confirm-scroll"
      onClose={onClose}
      actions={
        <>
          <button type="button" className="alt" onClick={onClose}>Cancel</button>
          <button type="button" onClick={apply} aria-live="polite">
            Show {count} {count === 1 ? "clue" : "clues"}
          </button>
        </>
      }
    >
      <label>
        Sort by
        <select value={draft.sort} onChange={e => setDraft({ ...draft, sort: e.target.value as HuntFilters["sort"] })}>
          <option value="original">Original order</option>
          <option value="highest">Highest points</option>
          <option value="lowest">Lowest points</option>
          <option value="alphabetical">Alphabetical</option>
        </select>
      </label>
      <fieldset>
        <legend>Item type</legend>
        <div className="chips">
          {itemTypes.map(type => {
            const selected = draft.types.includes(type);
            return (
              <button key={type} type="button" className={`chip${selected ? " on" : ""}`}
                aria-pressed={selected} onClick={() => toggleType(type)}>{type}</button>
            );
          })}
        </div>
      </fieldset>
      <button type="button" className="link" onClick={() => setDraft(defaultFilters)}>Reset</button>
    </Dialog>
  );
}
