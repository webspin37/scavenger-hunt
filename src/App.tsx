import {
  useEffect,
  useMemo,
  useRef,
  useState,
  type CSSProperties,
  type FormEvent,
  type ReactNode,
} from "react";
import {
  durationFieldError,
  parseMinuteInput,
  SUBMISSIONS_CLOSED,
  type HuntDurations,
} from "./hunt-clock";
import {
  CONNECTION_UNSURE,
  TIMING_CONFLICT,
  VIDEO_MIME_TYPES,
  useHunt,
  type BusyKind,
} from "./use-hunt";
import { mediaUrl } from "./supabase";
import {
  ITEM_TYPE,
  ITEM_TYPE_ORDER,
  STATUS,
  allowsCheckoff,
  allowsPhoto,
  allowsVideo,
  anySelectionWouldOverwrite,
  countsOfficial,
  irlAwaitingCount,
  mediaKind,
  rowsForViewer,
  scoreTeam,
} from "./types";
import type { IrlReceipt, Item, MediaKind, PlayerWithTeam, ScoreBuckets, SubmissionStatus, SubmissionWithRefs, TeamRef } from "./types";
import "./style.css";

type Tab = "hunt" | "gallery" | "receive" | "scores";

const VIDEO_ACCEPT = VIDEO_MIME_TYPES.join(",");

function scoreBreakdown(buckets: ScoreBuckets): string {
  return ITEM_TYPE_ORDER.map((k) => `${k} ${buckets[k]}`).join(" · ");
}

function JoinScreen({
  err,
  onJoin,
  onJudge,
}: {
  err: string;
  onJoin: (name: string, code: string) => void;
  onJudge: () => void;
}) {
  const [pending, setPending] = useState(false);
  const submit = async (e: FormEvent<HTMLFormElement>) => {
    e.preventDefault();
    if (pending) return;
    const data = new FormData(e.currentTarget);
    setPending(true);
    try {
      await onJoin(
        String(data.get("name") ?? ""),
        String(data.get("code") ?? ""),
      );
    } finally {
      setPending(false);
    }
  };
  return (
    <form className="box" onSubmit={submit}>
      <h2>Join the hunt</h2>
      <p className="note">
        Enter your name and the team code your host gave you.
      </p>
      <label htmlFor="name">Your name</label>
      <input id="name" name="name" maxLength={40} autoComplete="name" />
      <label htmlFor="code">Team code</label>
      <input id="code" name="code" autoComplete="off" />
      <div className="err">{err}</div>
      <button type="submit" disabled={pending}>
        {pending ? "Joining…" : "Start hunting"}
      </button>
      <div>
        <button type="button" className="link" onClick={onJudge}>
          I’m a judge
        </button>
      </div>
    </form>
  );
}

function JudgeScreen({
  err,
  onLogin,
  onBack,
}: {
  err: string;
  onLogin: (p: string) => void | Promise<void>;
  onBack: () => void;
}) {
  const [pin, setPin] = useState("");
  const [pending, setPending] = useState(false);
  const submit = async () => {
    if (pending) return;
    setPending(true);
    try {
      await onLogin(pin.trim());
    } finally {
      setPending(false);
    }
  };
  return (
    <div className="box">
      <h2>Judge sign-in</h2>
      <label htmlFor="pin">Judge PIN</label>
      <input
        id="pin"
        type="password"
        autoComplete="off"
        value={pin}
        onChange={(e) => setPin(e.target.value)}
      />
      <div className="err">{err}</div>
      <button type="button" onClick={() => void submit()} disabled={pending}>
        {pending ? "Signing in…" : "Sign in"}
      </button>
      <div>
        <button className="link" onClick={onBack}>
          Back
        </button>
      </div>
    </div>
  );
}

function DeletePhotoButton({
  label,
  disabled,
  onClick,
}: {
  label: string;
  disabled: boolean;
  onClick: () => void;
}) {
  return (
    <button
      type="button"
      className="del"
      aria-label={label}
      title={label}
      disabled={disabled}
      onClick={onClick}
    >
      <IconTrash />
    </button>
  );
}

function IconSvg({ children }: { children: ReactNode }) {
  return (
    <svg
      className="btn-icon"
      width="20"
      height="20"
      viewBox="0 0 24 24"
      fill="none"
      stroke="currentColor"
      strokeWidth="2"
      strokeLinecap="round"
      strokeLinejoin="round"
      aria-hidden="true"
    >
      {children}
    </svg>
  );
}

function IconCamera() {
  return (
    <IconSvg>
      <path d="M4 8h3l2-2h6l2 2h3v11H4z" />
      <circle cx="12" cy="13" r="3.5" />
    </IconSvg>
  );
}

function IconVideo() {
  return (
    <IconSvg>
      <rect x="3" y="6" width="12" height="12" rx="2" />
      <path d="M15 10.5 21 7v10l-6-3.5z" />
    </IconSvg>
  );
}

function IconCheckbox({ checked }: { checked: boolean }) {
  return (
    <IconSvg>
      <rect x="4" y="4" width="16" height="16" rx="3" />
      {checked ? <path d="m8 12 2.8 2.8L16.5 9" /> : null}
    </IconSvg>
  );
}

function IconTrash() {
  return (
    <IconSvg>
      <path d="M4 7h16" />
      <path d="M9 7V5h6v2" />
      <path d="M7 7v12a2 2 0 0 0 2 2h6a2 2 0 0 0 2-2V7" />
      <path d="M10 11v6M14 11v6" />
    </IconSvg>
  );
}

function IconSpinner() {
  return (
    <IconSvg>
      <path d="M12 3a9 9 0 1 1-9 9" />
    </IconSvg>
  );
}

function IconPlay() {
  return (
    <IconSvg>
      <path d="M8 5.5v13l11-6.5z" fill="currentColor" stroke="none" />
    </IconSvg>
  );
}

function IconPause() {
  return (
    <IconSvg>
      <path d="M8 5h3v14H8zM13 5h3v14h-3z" fill="currentColor" stroke="none" />
    </IconSvg>
  );
}

function IconPencil() {
  return (
    <IconSvg>
      <path d="M4 20h4.5L19 9.5 14.5 5 4 15.5V20z" />
      <path d="m13.5 6.5 4 4" />
    </IconSvg>
  );
}

type ItemStatusTone = "idle" | "pending" | "ok" | "bad";

function itemClosedStatus(s: SubmissionWithRefs | undefined): {
  label: string;
  tone: ItemStatusTone;
} {
  if (!s || s.submission_status == null || s.submission_status === STATUS.notStarted) {
    return { label: "Not completed", tone: "idle" };
  }
  if (s.submission_status === STATUS.submitted) {
    return { label: "Awaiting approval", tone: "pending" };
  }
  if (s.submission_status === STATUS.accepted) {
    return { label: "Approved", tone: "ok" };
  }
  if (s.submission_status === STATUS.rejected) {
    return { label: "Rejected", tone: "bad" };
  }
  return { label: "Not completed", tone: "idle" };
}

export function shouldShowFor(
  item: Pick<Item, "item_type">,
  submission: Pick<SubmissionWithRefs, "photo_path"> | undefined,
  method: MediaKind,
) {
  // Players can switch methods on Any items after removing the current submission.
  if (item.item_type === ITEM_TYPE.any && submission) return mediaKind(submission.photo_path) === method;
  if (method === "checkoff") return allowsCheckoff(item.item_type);
  if (method === "photo") return allowsPhoto(item.item_type);
  return allowsVideo(item.item_type);
}

function HuntTab({
  items,
  subs,
  receipts,
  receiptsActive,
  me,
  busy,
  photosOpen,
  onFile,
  onVideo,
  onToggleCheckOff,
  onDelete,
}: {
  items: Item[];
  subs: SubmissionWithRefs[];
  receipts: IrlReceipt[];
  receiptsActive: boolean;
  me: PlayerWithTeam;
  busy: Record<string, BusyKind>;
  photosOpen: boolean;
  onFile: (i: Item, file: File) => void;
  onVideo: (i: Item, file: File) => void;
  onToggleCheckOff: (i: Item, s: SubmissionWithRefs | undefined) => void;
  onDelete: (s: SubmissionWithRefs) => void;
}) {
  const [pendingOverwrite, setPendingOverwrite] = useState<{
    item: Item;
    next: MediaKind;
    submission: SubmissionWithRefs | undefined;
  } | null>(null);
  const photoInputs = useRef<Record<string, HTMLInputElement | null>>({});
  const videoInputs = useRef<Record<string, HTMLInputElement | null>>({});
  const skipOverwriteConfirm = useRef<string | null>(null);
  const teamId = me.fk_team_id ?? "";
  const mine = new Map(
    subs
      .filter((s) => s.fk_team_id === teamId)
      .map((s) => [s.fk_item_id, s]),
  );
  const scored = scoreTeam(items, subs, receipts, teamId, receiptsActive);
  const buckets = scored.official;
  return (
    <>
      <p className="note">
        {receiptsActive
          ? `${buckets.n} of ${items.length} scoring · ${buckets.total} points`
          : `${buckets.n} of ${items.length} found · ${buckets.total} points`}
      </p>
      <p className="note score-cats">{scoreBreakdown(buckets)}</p>
      {receiptsActive && scored.pendingIrlPoints > 0 && (
        <p className="note">
          IRL found, not yet received: {scored.pendingIrlPoints} points
        </p>
      )}
      {items.map((i) => {
        const s = mine.get(i.item_id);
        const received = receipts.some(
          (r) => r.fk_team_id === teamId && r.fk_item_id === i.item_id && r.received_at,
        );
        const useReceipt = receiptsActive && i.item_type === ITEM_TYPE.irl;
        const ok = countsOfficial(i, s, received, receiptsActive);
        const accepted = s?.submission_status === STATUS.accepted;
        const canReplace = !!s && !accepted;
        const kind = mediaKind(s?.photo_path);
        const media = mediaUrl(s?.photo_path);
        const uploadedBy =
          s && (kind !== "checkoff" || s.submission_status)
            ? s.players?.player_name ||
              (s.fk_player_id === me.player_id ? me.player_name : "")
            : "";
        const itemBusy = busy[i.item_id];
        const closed = !photosOpen;
        const showCheckoff = shouldShowFor(i, s, "checkoff");
        const showPhoto = shouldShowFor(i, s, "photo");
        const showVideo = shouldShowFor(i, s, "video");
        const rejectLabel =
          kind === "checkoff"
            ? "A judge rejected this checkoff. Try again."
            : kind === "video"
              ? "A judge rejected this video. Try again."
              : "A judge rejected this photo. Try again.";
        const closedStatus = useReceipt
          ? received
            ? { label: "Received", tone: "ok" as const }
            : s
              ? { label: "Found", tone: "pending" as const }
              : { label: "Not found", tone: "idle" as const }
          : itemClosedStatus(s);
        const photoLabel =
          itemBusy === "upload"
            ? `Uploading photo for ${i.item_name}`
            : canReplace && kind === "photo"
              ? `Replace photo for ${i.item_name}`
              : `Add photo for ${i.item_name}`;
        const videoLabel =
          itemBusy === "upload"
            ? `Uploading video for ${i.item_name}`
            : canReplace && kind === "video"
              ? `Replace video for ${i.item_name}`
              : `Add video for ${i.item_name}`;
        const checkedOff = kind === "checkoff" && !!s;
        const checkBusy = itemBusy === "checkoff" || (checkedOff && itemBusy === "delete");
        const foundLabel = useReceipt ? "found" : "checkoff";
        const checkLabel = checkBusy
          ? checkedOff
            ? `Clearing ${foundLabel} for ${i.item_name}`
            : `Saving ${foundLabel} for ${i.item_name}`
          : checkedOff
            ? `Clear ${foundLabel} for ${i.item_name}`
            : useReceipt
              ? `Mark ${i.item_name} found`
              : `Mark ${i.item_name} complete`;
        const requestOverwrite = (next: MediaKind) => {
          setPendingOverwrite({ item: i, next, submission: s });
        };
        return (
          <div key={i.item_id} className={"item" + (ok ? " done" : "")}>
            <div className="badge">{ok ? "✓" : i.item_points}</div>
            <div className="t">
              <div className="name">{i.item_name}</div>
              <div className="note">
                {i.item_points} points · {i.item_type}
                {uploadedBy ? ` · by ${uploadedBy}` : ""}
                {!closed && accepted ? " · Accepted" : ""}
                {!closed && useReceipt && received ? " · Received" : ""}
                {!closed && useReceipt && !!s && !received ? " · Found" : ""}
                {!closed && ok && kind === "checkoff" && !useReceipt ? " · Checked off" : ""}
              </div>
              {!closed && s?.submission_status === STATUS.rejected && (
                <div className="bad">{rejectLabel}</div>
              )}
            </div>
            {kind === "photo" && media && (
              <div className="thumb-wrap">
                <img className="thumb" src={media} alt="" />
                {!closed && !accepted && (
                  <DeletePhotoButton
                    label={`Delete photo for ${i.item_name}`}
                    disabled={!!itemBusy}
                    onClick={() => onDelete(s!)}
                  />
                )}
              </div>
            )}
            {kind === "video" && media && (
              <div className="thumb-wrap is-video">
                <video className="thumb" src={media} muted playsInline />
                {!closed && !accepted && (
                  <DeletePhotoButton
                    label={`Delete video for ${i.item_name}`}
                    disabled={!!itemBusy}
                    onClick={() => onDelete(s!)}
                  />
                )}
              </div>
            )}
            {closed ? (
              <span
                className={`item-status is-${closedStatus.tone}`}
                title={closedStatus.label}
                aria-label={`${i.item_name}: ${closedStatus.label}`}
              >
                {closedStatus.label}
              </span>
            ) : (
              !accepted && (
                <div className="item-actions">
                  {showCheckoff && (
                    <button
                      type="button"
                      className={
                        "icon-btn" +
                        (checkedOff ? " is-current" : " alt") +
                        (checkBusy ? " is-loading" : "")
                      }
                      disabled={!!itemBusy}
                      aria-label={checkLabel}
                      title={checkLabel}
                      aria-pressed={checkedOff}
                      aria-busy={checkBusy || undefined}
                      onClick={() => {
                        if (!checkedOff && anySelectionWouldOverwrite(i.item_type, s, "checkoff")) {
                          requestOverwrite("checkoff");
                          return;
                        }
                        onToggleCheckOff(i, s);
                      }}
                    >
                      {checkBusy ? <IconSpinner /> : <IconCheckbox checked={checkedOff} />}
                    </button>
                  )}
                  {showPhoto && (
                    <label
                      className={
                        "file icon-btn" +
                        (kind === "photo" ? " is-current" : " alt") +
                        (itemBusy ? " is-busy" : "") +
                        (itemBusy === "upload" ? " is-loading" : "")
                      }
                      title={photoLabel}
                    >
                      {itemBusy === "upload" ? <IconSpinner /> : <IconCamera />}
                      <input
                        ref={(el) => {
                          photoInputs.current[i.item_id] = el;
                        }}
                        type="file"
                        accept="image/*"
                        aria-label={photoLabel}
                        disabled={!!itemBusy}
                        onClick={(e) => {
                          if (skipOverwriteConfirm.current === `${i.item_id}:photo`) {
                            skipOverwriteConfirm.current = null;
                            return;
                          }
                          if (anySelectionWouldOverwrite(i.item_type, s, "photo")) {
                            e.preventDefault();
                            requestOverwrite("photo");
                          }
                        }}
                        onChange={(e) => {
                          const file = e.currentTarget.files?.[0];
                          e.currentTarget.value = "";
                          if (file) onFile(i, file);
                        }}
                      />
                    </label>
                  )}
                  {showVideo && (
                    <label
                      className={
                        "file icon-btn" +
                        (kind === "video" ? " is-current" : " alt") +
                        (itemBusy ? " is-busy" : "") +
                        (itemBusy === "upload" ? " is-loading" : "")
                      }
                      title={videoLabel}
                    >
                      {itemBusy === "upload" ? <IconSpinner /> : <IconVideo />}
                      <input
                        ref={(el) => {
                          videoInputs.current[i.item_id] = el;
                        }}
                        type="file"
                        accept={VIDEO_ACCEPT}
                        aria-label={videoLabel}
                        disabled={!!itemBusy}
                        onClick={(e) => {
                          if (skipOverwriteConfirm.current === `${i.item_id}:video`) {
                            skipOverwriteConfirm.current = null;
                            return;
                          }
                          if (anySelectionWouldOverwrite(i.item_type, s, "video")) {
                            e.preventDefault();
                            requestOverwrite("video");
                          }
                        }}
                        onChange={(e) => {
                          const file = e.currentTarget.files?.[0];
                          e.currentTarget.value = "";
                          if (file) onVideo(i, file);
                        }}
                      />
                    </label>
                  )}
                </div>
              )
            )}
          </div>
        );
      })}
      {pendingOverwrite && (
        <Dialog
          title="Overwrite previous selection?"
          onClose={() => setPendingOverwrite(null)}
          actions={
            <>
              <button
                type="button"
                className="alt"
                onClick={() => setPendingOverwrite(null)}
              >
                Cancel
              </button>
              <button
                type="button"
                onClick={() => {
                  const pending = pendingOverwrite;
                  setPendingOverwrite(null);
                  if (pending.next === "checkoff") {
                    onToggleCheckOff(pending.item, pending.submission);
                    return;
                  }
                  skipOverwriteConfirm.current = `${pending.item.item_id}:${pending.next}`;
                  const input =
                    pending.next === "photo"
                      ? photoInputs.current[pending.item.item_id]
                      : videoInputs.current[pending.item.item_id];
                  input?.click();
                }}
              >
                Continue
              </button>
            </>
          }
        >
          <p>The previous selection will be overwritten.</p>
        </Dialog>
      )}
    </>
  );
}

export function GalleryTab({
  itemsById,
  subs,
  me,
  judge,
  busy,
  reviewing,
  photosOpen,
  onReview,
  onDelete,
}: {
  itemsById: Map<string, Item>;
  subs: SubmissionWithRefs[];
  me: PlayerWithTeam | null;
  judge: boolean;
  busy: Record<string, BusyKind>;
  reviewing: Record<string, true>;
  photosOpen: boolean;
  onReview: (s: SubmissionWithRefs, status: SubmissionStatus) => void;
  onDelete: (s: SubmissionWithRefs) => void;
}) {
  const gallerySubs = subs.filter((s) => {
    const item = s.fk_item_id ? itemsById.get(s.fk_item_id) : undefined;
    return item?.item_type !== ITEM_TYPE.irl;
  });
  if (!gallerySubs.length)
    return <p className="msg">No submissions yet. The first one sets the pace.</p>;
  return (
    <>
      {gallerySubs.map((s) => {
        const item = s.fk_item_id ? itemsById.get(s.fk_item_id) : undefined;
        const rejected = s.submission_status === STATUS.rejected;
        const reviewBusy = Object.keys(reviewing).length > 0;
        const kind = mediaKind(s.photo_path);
        const media = mediaUrl(s.photo_path);
        const canDelete =
          !!me &&
          s.fk_team_id === me.fk_team_id &&
          s.submission_status !== STATUS.accepted;
        return (
          <div
            key={s.submission_id}
            className={"shot" + (rejected ? " rej" : "") + (kind === "checkoff" ? " is-checkoff" : "")}
          >
            {kind === "photo" && media && (
              <div className="shot-photo">
                <img
                  src={media}
                  alt={item?.item_name ?? "Photo"}
                  loading="lazy"
                />
                {canDelete && (
                  <DeletePhotoButton
                    label={`Delete photo for ${item?.item_name ?? "this item"}`}
                    disabled={(s.fk_item_id ? !!busy[s.fk_item_id] : false) || !photosOpen}
                    onClick={() => onDelete(s)}
                  />
                )}
              </div>
            )}
            {kind === "video" && media && (
              <div className="shot-photo">
                <video src={media} controls playsInline preload="metadata" />
                {canDelete && (
                  <DeletePhotoButton
                    label={`Delete video for ${item?.item_name ?? "this item"}`}
                    disabled={(s.fk_item_id ? !!busy[s.fk_item_id] : false) || !photosOpen}
                    onClick={() => onDelete(s)}
                  />
                )}
              </div>
            )}
            {kind === "checkoff" && (
              <div className="shot-checkoff">Checked off</div>
            )}
            <div className="m">
              <div>
                <div className="name">{item?.item_name ?? "Item"}</div>
                <div className="note">
                  {s.teams?.team_name ?? "Team"}, {item?.item_points ?? 0}{" "}
                  points
                  {item ? ` · ${item.item_type}` : ""}
                  {s.players?.player_name
                    ? ` · by ${s.players.player_name}`
                    : ""}
                </div>
                {rejected && <div className="bad">Rejected</div>}
                {s.submission_status === STATUS.accepted && (
                  <div className="note">Accepted</div>
                )}
              </div>
              <div className="gallery-actions">
                {canDelete && kind === "checkoff" && (
                  <button
                    type="button"
                    className="alt sm"
                    disabled={(s.fk_item_id ? !!busy[s.fk_item_id] : false) || !photosOpen}
                    onClick={() => onDelete(s)}
                  >
                    Undo
                  </button>
                )}
                {judge && (
                  <div>
                    {s.submission_status !== STATUS.accepted && (
                      <button
                        className="alt sm"
                        disabled={reviewBusy}
                        onClick={() => onReview(s, STATUS.accepted)}
                      >
                        Approve
                      </button>
                    )}{" "}
                    {!rejected && (
                      <button
                        className="alt sm"
                        disabled={reviewBusy}
                        onClick={() => onReview(s, STATUS.rejected)}
                      >
                        Reject
                      </button>
                    )}
                  </div>
                )}
              </div>
            </div>
          </div>
        );
      })}
    </>
  );
}

function useDismissToast(toast: string, setToast: (value: string) => void) {
  useEffect(() => {
    if (!toast) return;
    const t = window.setTimeout(() => setToast(""), 3500);
    return () => window.clearTimeout(t);
  }, [toast, setToast]);
}

function Dialog({
  title,
  titleId = "confirm-title",
  cardClassName,
  onClose,
  children,
  actions,
}: {
  title: string;
  titleId?: string;
  cardClassName?: string;
  onClose: () => void;
  children?: ReactNode;
  actions?: ReactNode;
}) {
  useEffect(() => {
    const onKey = (e: KeyboardEvent) => {
      if (e.key === "Escape") onClose();
    };
    document.addEventListener("keydown", onKey);
    return () => document.removeEventListener("keydown", onKey);
  }, [onClose]);

  return (
    <div className="confirm" role="presentation" onClick={onClose}>
      <div
        className={"confirm-card" + (cardClassName ? ` ${cardClassName}` : "")}
        role="dialog"
        aria-modal="true"
        aria-labelledby={titleId}
        onClick={(e) => e.stopPropagation()}
      >
        <h2 id={titleId}>{title}</h2>
        {children}
        {actions && <div className="confirm-actions">{actions}</div>}
      </div>
    </div>
  );
}

function ScoresTab({
  items,
  subs,
  receipts,
  receiptsActive,
  teams,
}: {
  items: Item[];
  subs: SubmissionWithRefs[];
  receipts: IrlReceipt[];
  receiptsActive: boolean;
  teams: TeamRef[];
}) {
  const rows = useMemo(() => {
    const names = new Map<string, string>();
    for (const team of teams) names.set(team.team_id, team.team_name);
    for (const s of subs) {
      if (s.fk_team_id && s.teams?.team_name) names.set(s.fk_team_id, s.teams.team_name);
    }
    const ids = new Set<string>();
    for (const s of subs) if (s.fk_team_id) ids.add(s.fk_team_id);
    if (receiptsActive) {
      for (const r of receipts) if (r.fk_team_id) ids.add(r.fk_team_id);
    }
    return [...ids]
      .map((id) => {
        const scored = scoreTeam(items, subs, receipts, id, receiptsActive);
        return { id, name: names.get(id) ?? "Team", ...scored };
      })
      .sort((a, b) => b.official.total - a.official.total || a.name.localeCompare(b.name));
  }, [items, subs, receipts, receiptsActive, teams]);
  if (!rows.length) return <p className="msg">No scores yet.</p>;
  return (
    <>
      {rows.map((r, k) => (
        <div key={r.id} className="row">
          <div className="rank">{k + 1}</div>
          <div className="t">
            <div className="name">{r.name}</div>
            <div className="note">{r.official.n} items</div>
            <div className="note score-cats">{scoreBreakdown(r.official)}</div>
            {receiptsActive && r.pendingIrlPoints > 0 && (
              <div className="note">IRL pending {r.pendingIrlPoints}</div>
            )}
          </div>
          <div className="pts">{r.official.total}</div>
        </div>
      ))}
    </>
  );
}

function minuteFields(strategy: string, active: string, grace: string): HuntDurations | null {
  const strategyMinutes = parseMinuteInput(strategy);
  const activeMinutes = parseMinuteInput(active);
  const graceMinutes = parseMinuteInput(grace);
  if (strategyMinutes == null || activeMinutes == null || graceMinutes == null) return null;
  return { strategyMinutes, activeMinutes, graceMinutes };
}

type HuntClockState = ReturnType<typeof useHunt>["huntClock"];

/** Header fill uses existing phase colors; width is overall remaining time. */
function headerClockStyle(clock: HuntClockState): CSSProperties | undefined {
  if (!clock.ready || clock.phase === "waiting" || clock.phase === "closed") return undefined;
  if (!clock.background) return undefined;
  return {
    ["--header-fill" as string]: clock.background,
    ["--header-progress" as string]: String(clock.progressRemaining),
  };
}

function headerClockClass(clock: HuntClockState): string {
  const showProgress = clock.ready && clock.started && clock.phase !== "waiting" && clock.phase !== "closed";
  return "app-header"
    + (showProgress ? " has-progress" : "")
    + (clock.phase === "closed" ? " is-over" : "")
    + (clock.paused ? " is-paused" : "");
}

function HeaderCountdown({ clock }: { clock: HuntClockState }) {
  if (!clock.ready || !clock.started) return null;
  return (
    <p
      className="header-clock"
      role="timer"
      aria-live="off"
      aria-label={clock.paused ? `Paused ${clock.timeLabel}` : clock.timeLabel}
    >
      {clock.timeLabel}
    </p>
  );
}

function timingSummary(clock: HuntClockState): string {
  return `Strategic Planning: ${clock.strategyMinutes} · Active Hunt: ${clock.activeMinutes} · Final Submissions: ${clock.graceMinutes}`;
}

function HuntClockBanner({
  clock,
  judge,
  onEditTiming,
}: {
  clock: HuntClockState;
  judge: boolean;
  onEditTiming?: () => void;
}) {
  if (!clock.ready) {
    return clock.error ? (
      <div className="clock-note">
        <p className="err">{clock.error}</p>
      </div>
    ) : null;
  }

  const showPencil = judge && !!onEditTiming;
  const summary = timingSummary(clock);

  return (
    <div className="clock-note">
      <div className="timing-summary-row">
        <p className="timing-summary" aria-label={summary}>
          {summary}
        </p>
        {showPencil && (
          <button
            type="button"
            className="timing-edit"
            onClick={onEditTiming}
            aria-label="Edit hunt timing"
            title="Edit hunt timing"
          >
            <IconPencil />
          </button>
        )}
      </div>
      {clock.phase === "waiting" && (
        <p className="note">Waiting for judge to start the hunt</p>
      )}
      {clock.paused && (
        <p className="note">The hunt is temporarily paused. Photos are closed until a judge resumes.</p>
      )}
    </div>
  );
}

function TimingSettingsDialog({
  clock,
  onSave,
  onReset,
  onClose,
}: {
  clock: HuntClockState;
  onSave: (d: HuntDurations) => Promise<string | null>;
  onReset: () => Promise<string | null>;
  onClose: () => void;
}) {
  const locked = clock.started;
  const [strategy, setStrategy] = useState(String(clock.strategyMinutes));
  const [active, setActive] = useState(String(clock.activeMinutes));
  const [grace, setGrace] = useState(String(clock.graceMinutes));
  const [formErr, setFormErr] = useState("");
  const [pending, setPending] = useState<"save" | "reset" | null>(null);

  useEffect(() => {
    setStrategy(String(clock.strategyMinutes));
    setActive(String(clock.activeMinutes));
    setGrace(String(clock.graceMinutes));
  }, [clock.strategyMinutes, clock.activeMinutes, clock.graceMinutes, clock.started]);

  const edit = (setter: (value: string) => void, value: string) => {
    if (locked) return;
    if (value !== "" && !/^\d{1,4}$/.test(value)) return;
    setter(value);
  };

  const save = async () => {
    if (pending || locked) return;
    const fields = minuteFields(strategy, active, grace);
    const invalid = fields == null
      ? "Enter whole minutes for each period."
      : durationFieldError(fields);
    if (!fields || invalid) {
      setFormErr(invalid ?? "Enter whole minutes for each period.");
      return;
    }
    setPending("save");
    setFormErr("");
    try {
      const message = await onSave(fields);
      if (message == null) {
        onClose();
        return;
      }
      if (message === TIMING_CONFLICT) {
        setStrategy(String(clock.strategyMinutes));
        setActive(String(clock.activeMinutes));
        setGrace(String(clock.graceMinutes));
      }
      setFormErr(message);
    } finally {
      setPending(null);
    }
  };

  const reset = async () => {
    if (pending || !locked) return;
    setPending("reset");
    setFormErr("");
    try {
      const message = await onReset();
      if (message) setFormErr(message);
    } finally {
      setPending(null);
    }
  };

  return (
    <Dialog
      title="Hunt timing"
      titleId="timing-title"
      onClose={() => { if (!pending) onClose(); }}
      actions={
        locked ? (
          <>
            <button type="button" className="alt" disabled={pending != null} onClick={onClose}>
              Close
            </button>
            <button type="button" disabled={pending != null} onClick={() => void reset()}>
              {pending === "reset" ? "Resetting…" : "Reset clock"}
            </button>
          </>
        ) : (
          <>
            <button type="button" className="alt" disabled={pending != null} onClick={onClose}>
              Cancel
            </button>
            <button type="button" disabled={pending != null} onClick={() => void save()}>
              {pending === "save" ? "Saving…" : "Save"}
            </button>
          </>
        )
      }
    >
      <p className="note">
        {locked
          ? "Timing is locked while the clock is running. Reset the clock to change these values."
          : "Enter whole minutes for each period, then save."}
      </p>
      <div className="mins timing-modal-mins">
        <label>Strategic Planning
          <input
            className="mins-input"
            inputMode="numeric"
            pattern="[0-9]*"
            maxLength={10}
            autoComplete="off"
            value={strategy}
            disabled={locked || pending != null}
            onChange={(e) => edit(setStrategy, e.target.value)}
          />
        </label>
        <label>Active Hunt
          <input
            className="mins-input"
            inputMode="numeric"
            pattern="[0-9]*"
            maxLength={4}
            autoComplete="off"
            value={active}
            disabled={locked || pending != null}
            onChange={(e) => edit(setActive, e.target.value)}
          />
        </label>
        <label>Final Submissions
          <input
            className="mins-input"
            inputMode="numeric"
            pattern="[0-9]*"
            maxLength={4}
            autoComplete="off"
            value={grace}
            disabled={locked || pending != null}
            onChange={(e) => edit(setGrace, e.target.value)}
          />
        </label>
      </div>
      <div className="err">{formErr}</div>
    </Dialog>
  );
}

export function IrlReceivingTab({
  items,
  teams,
  subs,
  receipts,
  receiptsActive,
  receiving,
  onReceive,
  onUnreceive,
}: {
  items: Item[];
  teams: TeamRef[];
  subs: SubmissionWithRefs[];
  receipts: IrlReceipt[];
  receiptsActive: boolean;
  receiving: boolean;
  onReceive: (teamId: string, itemIds: string[]) => void;
  onUnreceive: (teamId: string, itemId: string) => void;
}) {
  const [teamId, setTeamId] = useState<string | null>(null);
  const [awaitingOnly, setAwaitingOnly] = useState(false);
  const [picked, setPicked] = useState<Record<string, true>>({});
  const activeTeamId =
    teamId && teams.some((team) => team.team_id === teamId) ? teamId : (teams[0]?.team_id ?? null);
  const irlItems = items.filter((item) => item.item_type === ITEM_TYPE.irl);
  const foundIds = new Set(
    subs
      .filter((s) => s.fk_team_id === activeTeamId && s.fk_item_id)
      .map((s) => s.fk_item_id as string),
  );
  const receivedIds = new Set(
    receipts
      .filter((r) => r.fk_team_id === activeTeamId && r.fk_item_id && r.received_at)
      .map((r) => r.fk_item_id as string),
  );
  const visible = irlItems.filter((item) => {
    if (!awaitingOnly) return true;
    return foundIds.has(item.item_id) && !receivedIds.has(item.item_id);
  });
  const scored = activeTeamId ? scoreTeam(items, subs, receipts, activeTeamId, true) : null;
  const selectable = visible.filter((item) => !receivedIds.has(item.item_id));
  const selectedIds = selectable.filter((item) => picked[item.item_id]).map((item) => item.item_id);
  const chooseTeam = (id: string) => {
    setTeamId(id);
    setPicked({});
  };

  if (!receiptsActive) {
    return (
      <p className="msg">
        IRL receiving is not available until the database update is applied.
      </p>
    );
  }
  if (!teams.length) return <p className="msg">No teams yet.</p>;

  return (
    <>
      <div className="receive-head">
        <p className="note">Official IRL points: {scored?.official.IRL ?? 0}</p>
        <p className="note">Pending: {scored?.pendingIrlPoints ?? 0}</p>
      </div>
      <div className="chips" role="group" aria-label="Teams">
        {teams.map((team) => {
          const waiting = irlAwaitingCount(items, subs, receipts, team.team_id);
          const on = team.team_id === activeTeamId;
          return (
            <button
              key={team.team_id}
              type="button"
              className={"chip" + (on ? " on" : "")}
              aria-pressed={on}
              onClick={() => chooseTeam(team.team_id)}
            >
              {team.team_name}
              <span className="chip-count">{waiting}</span>
            </button>
          );
        })}
      </div>
      <div className="receive-tools">
        <button
          type="button"
          className={"alt sm" + (awaitingOnly ? " on" : "")}
          aria-pressed={awaitingOnly}
          onClick={() => setAwaitingOnly((value) => !value)}
        >
          Awaiting receipt
        </button>
        <button
          type="button"
          className="alt sm"
          disabled={receiving || !visible.some((item) => foundIds.has(item.item_id) && !receivedIds.has(item.item_id))}
          onClick={() => {
            const next: Record<string, true> = {};
            for (const item of visible) {
              if (foundIds.has(item.item_id) && !receivedIds.has(item.item_id)) next[item.item_id] = true;
            }
            setPicked(next);
          }}
        >
          Select awaiting
        </button>
        <button
          type="button"
          disabled={selectedIds.length === 0 || receiving || !activeTeamId}
          onClick={() => {
            if (activeTeamId) onReceive(activeTeamId, selectedIds);
          }}
        >
          {receiving ? "Receiving…" : "Receive selected"}
        </button>
      </div>
      {!visible.length && (
        <p className="msg">{awaitingOnly ? "Nothing awaiting receipt." : "No IRL items."}</p>
      )}
      {visible.map((item) => {
        const found = foundIds.has(item.item_id);
        const got = receivedIds.has(item.item_id);
        return (
          <div key={item.item_id} className={"item" + (got ? " received" : "")}>
            {!got && (
              <label className="pick">
                <input
                  type="checkbox"
                  checked={!!picked[item.item_id]}
                  disabled={receiving}
                  aria-label={`Select ${item.item_name}`}
                  onChange={() => {
                    setPicked((current) => {
                      const next = { ...current };
                      if (next[item.item_id]) delete next[item.item_id];
                      else next[item.item_id] = true;
                      return next;
                    });
                  }}
                />
              </label>
            )}
            <div className="badge">{got ? "✓" : item.item_points}</div>
            <div className="t">
              <div className="name">{item.item_name}</div>
              <div className="note">
                {item.item_points} points · {found ? "Found" : "Not found"}
                {got ? " · Received" : ""}
              </div>
            </div>
            {got ? (
              <button
                type="button"
                className="alt sm"
                disabled={receiving || !activeTeamId}
                onClick={() => {
                  if (activeTeamId) onUnreceive(activeTeamId, item.item_id);
                }}
              >
                Unreceive
              </button>
            ) : (
              <button
                type="button"
                className="alt sm"
                disabled={receiving || !activeTeamId}
                onClick={() => {
                  if (activeTeamId) onReceive(activeTeamId, [item.item_id]);
                }}
              >
                Receive
              </button>
            )}
          </div>
        );
      })}
    </>
  );
}

function App(): ReactNode {
  const h = useHunt();
  const [tab, setTab] = useState<Tab>("hunt");
  const [judgeForm, setJudgeForm] = useState(false);
  const [toast, setToast] = useState("");
  const [pendingDelete, setPendingDelete] = useState<SubmissionWithRefs | null>(
    null,
  );
  const [pendingLeave, setPendingLeave] = useState(false);
  const [showRules, setShowRules] = useState(false);
  const [showTiming, setShowTiming] = useState(false);
  const [clockPending, setClockPending] = useState<"start" | "pause" | "resume" | null>(null);

  useDismissToast(toast, setToast);

  const me = h.me?.fk_team_id ? h.me : null;
  const activeTab: Tab =
    !me && tab === "hunt" ? "gallery" : !h.judge && tab === "receive" ? "gallery" : tab;
  const viewer = { judge: h.judge, teamId: me?.fk_team_id ?? null };
  const visibleSubs = useMemo(
    () => rowsForViewer(h.subs, viewer),
    [h.subs, h.judge, me?.fk_team_id],
  );
  const visibleReceipts = useMemo(
    () => rowsForViewer(h.receipts, viewer),
    [h.receipts, h.judge, me?.fk_team_id],
  );
  const itemsById = useMemo(
    () => new Map(h.items.map((i) => [i.item_id, i])),
    [h.items],
  );
  const pendingName = pendingDelete
    ? pendingDelete.fk_item_id
      ? itemsById.get(pendingDelete.fk_item_id)?.item_name
      : undefined
    : "";
  const leaveTitle = me
    ? `Are you sure you want to leave ${me.teams?.team_name || "your team"}?`
    : "Are you sure you want to stop judging the scavenger hunt?";

  const onFile = (item: Item, file: File) => {
    void h.upload(item, file).then(
      (e) => {
        if (!e) setToast(`Photo sent for “${item.item_name}”`);
        else if (e === CONNECTION_UNSURE || e === SUBMISSIONS_CLOSED) setToast(e);
        else setToast("Upload failed: " + e);
      },
      () => setToast("Upload failed: Couldn’t save that photo. Try again."),
    );
  };

  const onVideo = (item: Item, file: File) => {
    void h.uploadVideo(item, file).then(
      (e) => {
        if (!e) setToast(`Video sent for “${item.item_name}”`);
        else if (e === CONNECTION_UNSURE || e === SUBMISSIONS_CLOSED) setToast(e);
        else setToast("Upload failed: " + e);
      },
      () => setToast("Upload failed: Couldn’t save that video. Try again."),
    );
  };

  const onToggleCheckOff = (item: Item, s: SubmissionWithRefs | undefined) => {
    const irl = item.item_type === ITEM_TYPE.irl && h.receiptsActive;
    if (s && mediaKind(s.photo_path) === "checkoff") {
      void h.removePhoto(s).then(
        (e) => {
          if (!e) setToast(irl ? `Cleared found for “${item.item_name}”` : `Cleared checkoff for “${item.item_name}”`);
          else if (e === CONNECTION_UNSURE || e === SUBMISSIONS_CLOSED) setToast(e);
          else setToast(e);
        },
        () => setToast("Couldn’t clear that checkoff. Try again."),
      );
      return;
    }
    void h.checkOff(item).then(
      (e) => {
        if (!e) setToast(irl ? `Found “${item.item_name}”` : `Marked complete: “${item.item_name}”`);
        else if (e === CONNECTION_UNSURE || e === SUBMISSIONS_CLOSED) setToast(e);
        else setToast(e);
      },
      () => setToast("Couldn’t mark that item complete. Try again."),
    );
  };

  const onDelete = (s: SubmissionWithRefs) => setPendingDelete(s);

  const confirmDelete = () => {
    const s = pendingDelete;
    if (!s) return;
    setPendingDelete(null);
    const item = s.fk_item_id ? itemsById.get(s.fk_item_id) : undefined;
    const kind = mediaKind(s.photo_path);
    const noun = kind === "video" ? "Video" : kind === "checkoff" ? "Checkoff" : "Photo";
    void h.removePhoto(s).then(
      (e) => {
        setToast(e ?? `${noun} removed${item ? ` for “${item.item_name}”` : ""}`);
      },
      () => setToast(`Couldn’t delete that ${noun.toLowerCase()}. Try again.`),
    );
  };

  const confirmLeave = () => {
    setPendingLeave(false);
    setPendingDelete(null);
    setShowRules(false);
    setShowTiming(false);
    setJudgeForm(false);
    setTab("hunt");
    void h.leave().then((e) => {
      if (e) setToast(e);
    });
  };

  const runClockAction = async (kind: "start" | "pause" | "resume") => {
    if (clockPending) return;
    setClockPending(kind);
    try {
      let message: string | null = null;
      if (kind === "start") {
        const fields: HuntDurations = {
          strategyMinutes: h.huntClock.strategyMinutes,
          activeMinutes: h.huntClock.activeMinutes,
          graceMinutes: h.huntClock.graceMinutes,
        };
        const invalid = durationFieldError(fields);
        if (invalid) {
          setToast(invalid);
          return;
        }
        message = await h.startHunt(fields);
      } else if (kind === "pause") {
        message = await h.pauseHunt();
      } else {
        message = await h.resumeHunt();
      }
      if (message) setToast(message);
    } catch {
      setToast(
        kind === "start"
          ? "Couldn’t start the hunt. Try again."
          : kind === "pause"
            ? "Couldn’t pause the hunt. Try again."
            : "Couldn’t resume the hunt. Try again.",
      );
    } finally {
      setClockPending(null);
    }
  };

  const onReview = async (s: SubmissionWithRefs, status: SubmissionStatus) => {
    const e = await h.review(s, status);
    if (e) setToast(e);
  };

  const onReceive = async (teamId: string, itemIds: string[]) => {
    const e = await h.receiveItems(teamId, itemIds);
    if (e === undefined) return;
    if (e) setToast(e);
    else setToast(itemIds.length === 1 ? "Received" : `Received ${itemIds.length} items`);
  };

  const onUnreceive = async (teamId: string, itemId: string) => {
    const e = await h.unreceiveItem(teamId, itemId);
    if (e === undefined) return;
    if (e) setToast(e);
    else setToast("Unreceived");
  };

  const judgeClockControls = h.judge && h.huntClock.ready ? (
    !h.huntClock.started ? (
      <button
        type="button"
        className={"header-x" + (clockPending === "start" ? " is-loading" : "")}
        aria-label={clockPending === "start" ? "Starting hunt" : "Start hunt"}
        title="Start hunt"
        disabled={clockPending != null}
        onClick={() => void runClockAction("start")}
      >
        {clockPending === "start" ? <IconSpinner /> : <IconPlay />}
      </button>
    ) : h.huntClock.paused ? (
      <button
        type="button"
        className={"header-x" + (clockPending === "resume" ? " is-loading" : "")}
        aria-label={clockPending === "resume" ? "Resuming hunt" : "Resume hunt"}
        title="Resume hunt"
        disabled={clockPending != null}
        onClick={() => void runClockAction("resume")}
      >
        {clockPending === "resume" ? <IconSpinner /> : <IconPlay />}
      </button>
    ) : h.huntClock.phase !== "closed" ? (
      <button
        type="button"
        className={"header-x" + (clockPending === "pause" ? " is-loading" : "")}
        aria-label={clockPending === "pause" ? "Pausing hunt" : "Pause hunt"}
        title="Pause hunt"
        disabled={clockPending != null}
        onClick={() => void runClockAction("pause")}
      >
        {clockPending === "pause" ? <IconSpinner /> : <IconPause />}
      </button>
    ) : null
  ) : null;

  if (h.screen === "loading") return <p className="msg">Loading…</p>;
  if (h.screen === "error")
    return <p className="msg">Couldn’t start the app: {h.err}</p>;
  if (h.screen === "join") {
    const switchForm = (v: boolean) => {
      h.setErr("");
      setJudgeForm(v);
    };
    const clockBar = h.huntClock.started ? (
      <div
        className={headerClockClass(h.huntClock) + " join-clock"}
        style={headerClockStyle(h.huntClock)}
      >
        <HeaderCountdown clock={h.huntClock} />
      </div>
    ) : null;
    const clock = <HuntClockBanner clock={h.huntClock} judge={false} />;
    return judgeForm ? (
      <>
        {clockBar}
        {clock}
        <JudgeScreen
          err={h.err}
          onLogin={h.judgeLogin}
          onBack={() => switchForm(false)}
        />
      </>
    ) : (
      <>
        {clockBar}
        {clock}
        <JoinScreen
          err={h.err}
          onJoin={h.join}
          onJudge={() => switchForm(true)}
        />
      </>
    );
  }

  const tabs: [Tab, string][] = [
    ...(me ? [["hunt", "Hunt"] as [Tab, string]] : []),
    ["gallery", "Gallery"],
    ...(h.judge ? [["receive", "Receive"] as [Tab, string]] : []),
    ["scores", "Scores"],
  ];

  return (
    <>
      <header
        className={headerClockClass(h.huntClock)}
        style={headerClockStyle(h.huntClock)}
      >
        <div className="header-brand">
          <p>
           <strong>Howell Annual Scavenger Hunt</strong>
          </p>
          <h1> {me
              ? `${me.player_name} · Team ${me.teams?.team_name ?? ""}`
              : "Judge view"}
            {me && h.judge ? " · Judge" : ""}</h1>
        </div>
        <HeaderCountdown clock={h.huntClock} />
        <div className="header-actions">
          {judgeClockControls}
          <button
            type="button"
            className="header-x"
            aria-label="Game rules"
            onClick={() => setShowRules(true)}
          >
            <span aria-hidden="true">?</span>
          </button>
          <button
            type="button"
            className="header-x"
            aria-label={me ? "Leave this team" : "Leave judge view"}
            onClick={() => setPendingLeave(true)}
          >
            <span aria-hidden="true">×</span>
          </button>
        </div>
      </header>
      <HuntClockBanner
        clock={h.huntClock}
        judge={h.judge}
        onEditTiming={h.judge ? () => setShowTiming(true) : undefined}
      />
      <nav>
        {tabs.map(([k, label]) => (
          <button
            key={k}
            className={activeTab === k ? "on" : ""}
            onClick={() => setTab(k)}
          >
            {label}
          </button>
        ))}
      </nav>
      <main>
        {h.err && <p className="err">{h.err}</p>}
        {activeTab === "hunt" && me && (
          <HuntTab
            items={h.items}
            subs={visibleSubs}
            receipts={visibleReceipts}
            receiptsActive={h.receiptsActive}
            me={me}
            busy={h.busy}
            photosOpen={h.huntClock.open}
            onFile={onFile}
            onVideo={onVideo}
            onToggleCheckOff={onToggleCheckOff}
            onDelete={onDelete}
          />
        )}
        {activeTab === "gallery" && (
          <GalleryTab
            itemsById={itemsById}
            subs={visibleSubs}
            me={me}
            judge={h.judge}
            busy={h.busy}
            reviewing={h.reviewing}
            photosOpen={h.huntClock.open}
            onReview={onReview}
            onDelete={onDelete}
          />
        )}
        {activeTab === "receive" && h.judge && (
          <IrlReceivingTab
            items={h.items}
            teams={h.teams}
            subs={visibleSubs}
            receipts={visibleReceipts}
            receiptsActive={h.receiptsActive}
            receiving={h.receiving}
            onReceive={(teamId, itemIds) => void onReceive(teamId, itemIds)}
            onUnreceive={(teamId, itemId) => void onUnreceive(teamId, itemId)}
          />
        )}
        {activeTab === "scores" && (
          <ScoresTab
            items={h.items}
            subs={visibleSubs}
            receipts={visibleReceipts}
            receiptsActive={h.receiptsActive}
            teams={h.teams}
          />
        )}
      </main>
      {toast && <div id="toast">{toast}</div>}
      {pendingDelete && (
        <Dialog
          title={
            mediaKind(pendingDelete.photo_path) === "checkoff"
              ? "Undo this checkoff?"
              : mediaKind(pendingDelete.photo_path) === "video"
                ? "Delete this video?"
                : "Delete this photo?"
          }
          onClose={() => setPendingDelete(null)}
          actions={
            <>
              <button
                type="button"
                className="alt"
                onClick={() => setPendingDelete(null)}
              >
                Cancel
              </button>
              <button type="button" className="danger" onClick={confirmDelete} disabled={!h.huntClock.open}>
                {mediaKind(pendingDelete.photo_path) === "checkoff" ? "Undo" : "Delete"}
              </button>
            </>
          }
        >
          <p>
            {mediaKind(pendingDelete.photo_path) === "checkoff"
              ? pendingName
                ? `This clears the checkoff for ${pendingName}.`
                : "This clears the checkoff."
              : pendingName
                ? `This removes the ${mediaKind(pendingDelete.photo_path) === "video" ? "video" : "photo"} for ${pendingName}.`
                : `This removes the ${mediaKind(pendingDelete.photo_path) === "video" ? "video" : "photo"}.`}{" "}
            You can submit again later.
          </p>
        </Dialog>
      )}
      {showTiming && h.judge && (
        <TimingSettingsDialog
          clock={h.huntClock}
          onSave={h.saveHuntTiming}
          onReset={h.resetHunt}
          onClose={() => setShowTiming(false)}
        />
      )}
      {pendingLeave && (
        <Dialog
          title={leaveTitle}
          titleId="leave-title"
          onClose={() => setPendingLeave(false)}
          actions={
            <>
              <button
                type="button"
                className="alt"
                onClick={() => setPendingLeave(false)}
              >
                Cancel
              </button>
              <button type="button" onClick={confirmLeave}>
                Confirm
              </button>
            </>
          }
        />
      )}
      {showRules && (
        <Dialog
          title="Scavenger Hunt Rules"
          titleId="rules-title"
          cardClassName="confirm-scroll"
          onClose={() => setShowRules(false)}
          actions={
            <button
              type="button"
              className="alt"
              onClick={() => setShowRules(false)}
            >
              Close
            </button>
          }
        >
          <p>
          NUMBER ONE: THE DECISION OF THE JUDGES IS FINAL!!
This is a 2 hour scavenger hunt.
All teams will have 5 minutes to strategize before the timer starts.
One member of the team must be visible and identifiable in every photo submitted
Some items need to be actually brought back with you, designated as IRL, for judging and point approval. Each team is responsible for noting WHICH ONES THESE ARE, if you didn’t notice - NO POINTS!
You can submit a photo of your IRL item, but the item must be presented to the judges before time has expired.
The app will stop taking submissions after 2 hours have transpired. IRL (physical) must be in possession of the judges no later than 5 minutes after the 2 hours timer ends.
NO exceptions, NO excuses.
All teams may encounter obstacles, such as no cell service, no wifi, traffic jams, or any other issues that may arise resulting in items not being submitted on time. It is the responsibility of every team to plan for and ensure that these hurdles are overcome and submissions of items remain timely.
Plan to come back before the time transpires so you can avoid not being able to get something submitted in time.
There will be a 5 minute allotment when the timer ends to allow IRL items to be submitted to the judges. Any items not received and in the possession of the judges by the end of the 5 minutes will not be counted
Some of the items are riddles. EVERYONE IS ON THEIR HONOR to NOT USE their devices in order to solve these riddles. If you feel you MUST CHEAT. That is on you… 
You ARE allowed to ask strangers, other groups, etc. for answers to the riddles. So you are not COMPLETELY cut off from options!
Once you have figured out the riddle, you MUST get an IRL or photo of the answer to the riddle and submit it in order for points to be given for the clue.
Teams ARE allowed to purchase some of the items needed for points, but this SHOULD NOT exceed a total of $25 for the entire team and the amount spent will be estimated by the judges if no receipts are provided. Any item deemed over the $25 limit will be subtracted from the team score.
A single photo can be used for up to THREE (3) clues, as long as ALL terms are met for ALL clues represented. The photo must be uploaded using the app for EVERY clue to which it applies in order to receive those points.
Tech support available for the app @ 314.566.8599
If you have SOMEHOW logged into the INCORRECT team, you will find an “X” in the upper right corner that when tapped, will let you leave the current team and reconnect.
You can leave and reenter the app as many times as you need to, although why, I wouldn’t know…
Only you and your teammates see your photos, clues, progress and score.
NO password resets will be allowed once the scavenger hunt timer has begun.
DO NOT share your team's password with any other team as they will then be able to access your team and its progress in the hunt… Unless that is your intention!
You can see of list of all players logged into the app using the “people” icon in the upper right corner. 
If you can’t figure out how to close something, or go back, look for a  large black or white “X” icon somewhere on the screen. It will normally be in an upper right corner, possibly another corner, or just generally sitting on the screen somewhere. Click it.
Time left in the hunt will count down in the app. THIS IS THE OFFICIAL SCAVENGER HUNT TIME. NO EXCEPTIONS. THE APP WILL STOP TAKING SUBMISSIONS when the 2 hour timer has expired.
You can find these rules by clicking on the question mark “?” in the upper right hand corner of the app. Again, look for the “X” in the corner to close the rules.

          </p>
        </Dialog>
      )}
    </>
  );
}

export default App;