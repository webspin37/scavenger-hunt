import { useState } from "react";
import type { TeamRef } from "../types";
import { defaultGalleryFilters, galleryViews, type GalleryEntry, type GalleryFilters } from "./galleryFilters";
import { Highlights } from "./Highlights";
import styles from "./JudgeGallery.module.css";

export type GalleryControls = {
  filters: GalleryFilters;
  setFilters: (next: GalleryFilters) => void;
  teams: TeamRef[];
};

type ToolbarProps = GalleryControls & {
  visible: GalleryEntry[];
  warning: string;
};

export function GalleryToolbar({ filters, setFilters, teams, visible, warning }: ToolbarProps) {
  const { view, teamId, type } = filters;
  return (
    <div className={styles.toolbar}>
      <div className={styles.views} role="group" aria-label="Gallery view">
        {galleryViews.map((option) => (
          <button
            key={option}
            type="button"
            className={"chip" + (view === option ? " on" : "")}
            aria-pressed={view === option}
            onClick={() => setFilters({ ...filters, view: option })}
          >
            {option}
          </button>
        ))}
      </div>
      <div className={styles.selects}>
        <select aria-label="Team" value={teamId} onChange={e => setFilters({ ...filters, teamId: e.target.value })}>
          <option value="">All teams</option>
          {teams.map(team => <option key={team.team_id} value={team.team_id}>{team.team_name}</option>)}
        </select>
        <select aria-label="Submission type" value={type}
          onChange={e => setFilters({ ...filters, type: e.target.value as GalleryFilters["type"] })}>
          <option value="">All types</option>
          <option value="irl">IRL</option>
          <option value="any">Any checkoff</option>
          <option value="photo">Photo</option>
          <option value="video">Video</option>
        </select>
      </div>
      {(teamId || type) && (
        <div className={styles.summary}>
          <span className="note" role="status">{visible.length} shown</span>
          <button type="button" className="link" onClick={() => setFilters({ ...defaultGalleryFilters, view })}>
            Clear filters
          </button>
        </div>
      )}
      {warning && <div className="bad" role="alert">{warning}</div>}
      {view === "Favorites" && <GalleryHighlights entries={visible} />}
    </div>
  );
}

function GalleryHighlights({ entries }: { entries: GalleryEntry[] }) {
  const [open, setOpen] = useState(false);
  return (
    <>
      {entries.length > 0 && (
        <div className={styles.summary}>
          <span className="note">Favorites stay in this browser.</span>
          <button type="button" className="sm" aria-haspopup="dialog" onClick={() => setOpen(true)}>
            Show highlights
          </button>
        </div>
      )}
      {open && <Highlights entries={entries} onClose={() => setOpen(false)} />}
    </>
  );
}
