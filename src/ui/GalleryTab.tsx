import { useMemo, useState, type MouseEvent } from "react";
import type { JudgeSubmissions, PlayerSubmissions } from "../use-hunt";
import { mediaUrl } from "../supabase";
import { ITEM_TYPE, MAX_REJECTION_REASON_LENGTH, STATUS, type Item, type SubmissionWithRefs } from "../types";
import { DeletePhotoButton } from "./DeletePhotoButton";
import { Dialog } from "./Dialog";
import { filterGallery, galleryEntries, type GalleryEntry } from "./galleryFilters";
import { GalleryToolbar, type GalleryControls } from "./GalleryToolbar";
import styles from "./JudgeGallery.module.css";
import type { useGalleryFavorites } from "./useGalleryFavorites";

type TeamRemoval = {
  kind: "remove";
  teamId: string;
  busy: PlayerSubmissions["busy"];
  photosOpen: boolean;
  onDelete: (s: SubmissionWithRefs) => void;
};

type JudgeReview = {
  kind: "review";
  startedAt: string | null;
  reviewBusy: boolean;
  onReview: JudgeSubmissions["review"];
  favorites: ReturnType<typeof useGalleryFavorites>;
  controls: GalleryControls;
};

type GalleryProps = {
  items: Item[];
  subs: SubmissionWithRefs[];
  actions: TeamRemoval | JudgeReview;
};

export function GalleryTab({ items, subs, actions }: GalleryProps) {
  const entries = useMemo(() => galleryEntries(items, subs), [items, subs]);
  if (actions.kind === "remove") {
    const media = entries.filter(({ submission }) => submission.kind !== "checkoff");
    if (!media.length) return <p className="msg">No photos or videos yet.</p>;
    const pinned = ({ submission }: GalleryEntry) =>
      submission.fk_team_id === actions.teamId && submission.submission_status === STATUS.rejected;
    media.sort((a, b) => Number(pinned(b)) - Number(pinned(a)));
    return media.map(entry => <PlayerCard key={entry.submission.submission_id} {...entry} actions={actions} />);
  }
  return <JudgeGallery entries={entries} actions={actions} />;
}

function JudgeGallery({ entries, actions }: { entries: GalleryEntry[]; actions: JudgeReview }) {
  const { controls, favorites } = actions;
  const visible = filterGallery(entries, controls.filters, favorites.isFavorite);
  const guard = useMemo(createReviewGuard, []);

  return (
    <>
      <GalleryToolbar {...controls} visible={visible} warning={favorites.warning} />
      {visible.map(({ submission, item }) => (
        <ReviewCard
          key={`${submission.submission_id}:${submission.kind}:${submission.media_path}`}
          submission={submission} item={item} actions={actions} guard={guard}
        />
      ))}
      {!visible.length && <p className="msg" role="status">{emptyMessage(controls.filters, entries.length)}</p>}
    </>
  );
}

function emptyMessage({ view, teamId, type }: GalleryControls["filters"], total: number) {
  if (!total) return "No submissions yet.";
  if (teamId || type) return "No matches for these filters.";
  if (view === "Favorites") return "No favorites yet. Mark a photo or video as a favorite to save it in this browser.";
  return "No rejected submissions.";
}

type ReviewCardProps = GalleryEntry & {
  actions: JudgeReview;
  guard: ReturnType<typeof createReviewGuard>;
};

function ReviewCard(props: ReviewCardProps) {
  const { submission, item, actions } = props;
  const { kind } = submission;
  const checkoff = kind === "checkoff";
  const [state, setState] = useState<"loading" | "ready" | "error">(checkoff ? "ready" : "loading");
  const ready = () => setState("ready");
  const failed = () => setState("error");
  const media = mediaUrl(submission);
  return (
    <div className={`shot ${styles.review}`}>
      {!checkoff && (
        <div className="shot-photo">
          {state === "error" || !media ? (
            <div className={styles.failed}>
              <span role="alert">Couldn’t load this {kind}.</span>
              <button type="button" className="alt sm" onClick={() => setState("loading")}>Retry</button>
            </div>
          ) : kind === "photo" ? (
            <img src={media} alt={item?.item_name ?? "Photo"} loading="lazy" onLoad={ready} onError={failed} />
          ) : (
            <video src={media} controls playsInline preload="metadata" onLoadedData={ready} onCanPlay={ready} onError={failed} />
          )}
        </div>
      )}
      <div className={styles.caption}>
        <Caption submission={submission} item={item} />
        <div className={checkoff ? "gallery-actions" : `gallery-actions ${styles.mediaActions}`}>
          {!checkoff && <FavoriteButton submission={submission} item={item} favorites={actions.favorites} />}
          <ReviewButton key={`${actions.startedAt}:${submission.revision}:${submission.submission_status}`}
            {...props} disabled={actions.reviewBusy || state !== "ready"} />
        </div>
      </div>
    </div>
  );
}

function PlayerCard({ submission, item, actions }: GalleryEntry & { actions: TeamRemoval }) {
  const rejected = submission.submission_status === STATUS.rejected;
  const { kind } = submission;
  const media = mediaUrl(submission);
  const canDelete = submission.fk_team_id === actions.teamId
    && submission.submission_status !== STATUS.accepted;
  const deleteDisabled = canDelete && (!actions.photosOpen || !!actions.busy[submission.fk_item_id]);
  return (
    <div className={"shot" + (rejected ? " rej" : "")}>
      {media && (
        <div className="shot-photo">
          {kind === "photo" ? (
            <img src={media} alt={item?.item_name ?? "Photo"} loading="lazy" />
          ) : (
            <video src={media} controls playsInline preload="metadata" />
          )}
          {canDelete && (
            <DeletePhotoButton
              label={`Delete ${kind} for ${item?.item_name ?? "this item"}`}
              disabled={deleteDisabled}
              onClick={() => actions.onDelete(submission)}
            />
          )}
        </div>
      )}
      <div className="m">
        <Caption submission={submission} item={item} />
      </div>
    </div>
  );
}

function Caption({ submission, item }: GalleryEntry) {
  const anyCheckoff = item?.item_type === ITEM_TYPE.any && submission.kind === "checkoff";
  const reason = submission.rejection_reason?.trim();
  return (
    <div className={styles.details}>
      <div className="name">{item?.item_name ?? "Item"}</div>
      <div className="note">
        {submission.teams?.team_name ?? "Team"}, {item?.item_points ?? 0} points
        {item ? ` · ${anyCheckoff ? "Any checkoff" : item.item_type}` : ""}
        {submission.players?.player_name ? ` · by ${submission.players.player_name}` : ""}
      </div>
      {submission.submission_status === STATUS.rejected
        ? <div className={`bad ${styles.rejection}`}>{reason ? `Rejected: ${reason}` : "Rejected"}</div>
        : <div className="note">Accepted</div>}
    </div>
  );
}

function FavoriteButton({ submission, item, favorites }: GalleryEntry & Pick<JudgeReview, "favorites">) {
  const selected = favorites.isFavorite(submission);
  const team = submission.teams?.team_name;
  const label = `Favorite ${submission.kind} for ${item?.item_name ?? "this item"}${team ? ` by ${team}` : ""}`;
  return (
    <button
      type="button"
      className={`alt sm ${styles.favorite}${selected ? " on" : ""}`}
      aria-label={label}
      aria-pressed={selected}
      onClick={() => favorites.toggleFavorite(submission)}
    >
      <svg aria-hidden="true" width="18" height="18" viewBox="0 0 24 24" stroke="currentColor"
        strokeWidth="2" strokeLinejoin="round" fill={selected ? "currentColor" : "none"}>
        <path d="m12 2 3 6.5 7 1-5 5 1.2 7-6.2-3.4-6.2 3.4 1.2-7-5-5 7-1z" />
      </svg>
      Favorite
    </button>
  );
}

type ReviewButtonProps = ReviewCardProps & { disabled: boolean };

function ReviewButton(props: ReviewButtonProps) {
  const { submission, guard, actions, disabled } = props;
  const { accept, ...pointer } = guard;
  const rejected = submission.submission_status === STATUS.rejected;
  const [confirming, setConfirming] = useState(false);
  return (
    <>
      <button
        type="button"
        className={rejected ? "sm" : "alt sm"}
        aria-haspopup={rejected ? undefined : "dialog"}
        disabled={disabled}
        {...pointer}
        onClick={event => {
          if (!accept(event)) return;
          if (rejected) void actions.onReview(submission, STATUS.submitted);
          else setConfirming(true);
        }}
      >
        {rejected ? "Undo rejection" : "Reject"}
      </button>
      {confirming && <RejectDialog {...props} onClose={() => setConfirming(false)} />}
    </>
  );
}

function RejectDialog({ submission, item, actions, guard, disabled, onClose }: ReviewButtonProps & { onClose: () => void }) {
  const [reason, setReason] = useState("");
  const [pending, setPending] = useState(false);
  const [error, setError] = useState("");
  const { accept, ...pointer } = guard;
  const team = submission.teams?.team_name
    ?? actions.controls.teams.find(t => t.team_id === submission.fk_team_id)?.team_name
    ?? submission.fk_team_id;

  async function confirm(event: MouseEvent<HTMLButtonElement>) {
    if (pending || disabled || !accept(event)) return;
    setPending(true);
    setError("");
    try {
      const message = await actions.onReview(submission, STATUS.rejected, reason.trim() || undefined);
      if (message) setError(message);
      else onClose();
    } catch {
      setError("Couldn’t reject that submission. Try again.");
    } finally {
      setPending(false);
    }
  }

  return (
    <Dialog
      title={`Reject this ${submission.kind}?`}
      titleId="reject-title"
      cardClassName={`confirm-scroll ${styles.rejectDialog}`}
      onClose={() => { if (!pending) onClose(); }}
      actions={
        <>
          <button type="button" className="alt" disabled={pending} onClick={onClose}>Cancel</button>
          <button type="button" className="danger" disabled={disabled || pending} {...pointer} onClick={confirm}>
            {pending ? "Rejecting…" : "Reject"}
          </button>
        </>
      }
    >
      <p><strong>Team {team}</strong> · {item?.item_name ?? submission.fk_item_id}</p>
      <label htmlFor="reject-reason">Reason for the team (optional)</label>
      <textarea
        id="reject-reason" rows={3} aria-describedby="reject-count"
        value={reason} disabled={pending}
        onChange={event => setReason([...event.target.value].slice(0, MAX_REJECTION_REASON_LENGTH).join(""))}
      />
      <div id="reject-count" className="note">{[...reason].length} of {MAX_REJECTION_REASON_LENGTH} characters</div>
      {error && <p className="err" role="alert">{error}</p>}
    </Dialog>
  );
}

type ReviewPress = { currentTarget: Pick<HTMLButtonElement, "disabled"> };
type ReviewClick = ReviewPress & Pick<MouseEvent, "detail" | "timeStamp" | "clientX" | "clientY">;

export function createReviewGuard() {
  let pressed: ReviewPress["currentTarget"] | null = null;
  let lastTap: { time: number; x: number; y: number } | null = null;
  return {
    onPointerDown({ currentTarget }: ReviewPress) {
      pressed = currentTarget.disabled ? null : currentTarget;
    },
    onPointerCancel() {
      pressed = null;
    },
    accept({ currentTarget, detail, timeStamp: time, clientX: x, clientY: y }: ReviewClick) {
      const start = pressed;
      pressed = null;
      if (detail === 0) return true;
      if (start !== currentTarget) return false;
      if (lastTap && time - lastTap.time < 450 && Math.hypot(x - lastTap.x, y - lastTap.y) < 24) return false;
      lastTap = { time, x, y };
      return true;
    },
  };
}
