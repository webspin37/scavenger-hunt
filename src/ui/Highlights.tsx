import { useLayoutEffect, useRef, useState, type KeyboardEvent } from "react";
import { mediaUrl } from "../supabase";
import type { Item, SubmissionWithRefs } from "../types";
import { Dialog } from "./Dialog";
import "./Highlights.css";

type Entry = { submission: SubmissionWithRefs; item?: Item };

export function Highlights({ entries, onClose }: { entries: Entry[]; onClose: () => void }) {
  const [selected, setSelected] = useState(entries[0]?.submission.submission_id);
  const index = Math.max(0, entries.findIndex(({ submission }) => submission.submission_id === selected));
  const entry = entries[index];
  const url = mediaUrl(entry?.submission);
  const multiple = entries.length > 1;
  const close = useRef<HTMLButtonElement>(null);

  useLayoutEffect(() => {
    if (document.activeElement === document.body) close.current?.focus();
  }, [url, multiple]);

  function move(step: number) {
    if (!multiple) return;
    const next = (index + step + entries.length) % entries.length;
    setSelected(entries[next].submission.submission_id);
  }

  function navigate(event: KeyboardEvent) {
    if (event.target instanceof HTMLVideoElement || event.altKey || event.metaKey || event.ctrlKey) return;
    if (event.key !== "ArrowLeft" && event.key !== "ArrowRight") return;
    event.preventDefault();
    move(event.key === "ArrowLeft" ? -1 : 1);
  }

  return (
    <Dialog title="Highlights" titleId="highlights-title" cardClassName="highlights" onClose={onClose}>
      <div className="highlights-view" onKeyDown={navigate}>
        <button ref={close} className="highlights-close" data-initial-focus onClick={onClose}>Close</button>
        <div className="highlights-stage">
          {entry && url ? (
            <Media key={url} url={url} entry={entry} />
          ) : entry ? "Media unavailable" : "No highlights yet"}
        </div>
        <div className="highlights-caption" aria-live="polite" aria-atomic="true">
          {entry && <>
            <span>{index + 1} of {entries.length}</span>
            <strong>{entry.submission.teams?.team_name ?? "Team"}</strong>
            {entry.item && ` · ${entry.item.item_name}`}
          </>}
        </div>
        <div className="highlights-nav">
          <button disabled={!multiple} onClick={() => move(-1)}>Previous</button>
          <button disabled={!multiple} onClick={() => move(1)}>Next</button>
        </div>
      </div>
    </Dialog>
  );
}

function Media({ url, entry }: { url: string; entry: Entry }) {
  const [failed, setFailed] = useState(false);
  const label = entry.item?.item_name ?? "Highlight";
  if (failed) return <>Media unavailable</>;
  if (entry.submission.kind === "photo") {
    return <img src={url} alt={label} onError={() => setFailed(true)} />;
  }
  return (
    <video src={url} aria-label={label} tabIndex={0} controls playsInline preload="metadata"
      onError={() => setFailed(true)} />
  );
}
