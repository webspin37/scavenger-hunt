import {
  useEffect,
  useMemo,
  useState,
  type FormEvent,
  type ReactNode,
} from "react";
import { CONNECTION_UNSURE, useHunt } from "./use-hunt";
import { photoUrl } from "./supabase";
import { STATUS, countsForScore } from "./types";
import type { Item, PlayerWithTeam, SubmissionStatus, SubmissionWithRefs } from "./types";
import "./style.css";

type Tab = "hunt" | "gallery" | "scores";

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
      disabled={disabled}
      onClick={onClick}
    >
      <span aria-hidden="true">×</span>
    </button>
  );
}

function HuntTab({
  items,
  subs,
  me,
  busy,
  onFile,
  onDelete,
}: {
  items: Item[];
  subs: SubmissionWithRefs[];
  me: PlayerWithTeam;
  busy: Record<string, "upload" | "delete">;
  onFile: (i: Item, file: File) => void;
  onDelete: (s: SubmissionWithRefs) => void;
}) {
  const mine = new Map(
    subs
      .filter((s) => s.fk_team_id === me.fk_team_id)
      .map((s) => [s.fk_item_id, s]),
  );
  const found = items.filter((i) => {
    const s = mine.get(i.item_id);
    return !!s && countsForScore(s);
  });
  const total = found.reduce((a, i) => a + i.item_points, 0);
  return (
    <>
      <p className="note">
        {found.length} of {items.length} found · {total} points
      </p>
      {items.map((i) => {
        const s = mine.get(i.item_id);
        const ok = !!s && countsForScore(s);
        const uploadedBy = s?.photo_path
          ? s.players?.player_name ||
            (s.fk_player_id === me.player_id ? me.player_name : "")
          : "";
        return (
          <div key={i.item_id} className={"item" + (ok ? " done" : "")}>
            <div className="badge">{ok ? "✓" : i.item_points}</div>
            <div className="t">
              <div className="name">{i.item_name}</div>
              <div className="note">
                {i.item_points} points
                {uploadedBy ? ` · by ${uploadedBy}` : ""}
                {s?.submission_status === STATUS.approved ? " · Approved" : ""}
              </div>
              {s?.submission_status === STATUS.rejected && (
                <div className="bad">A judge rejected this photo. Try again.
                </div>
              )}
            </div>
            {s?.photo_path && (
              <div className="thumb-wrap">
                <img className="thumb" src={photoUrl(s.photo_path)} alt="" />
                <DeletePhotoButton
                  label={`Delete photo for ${i.item_name}`}
                  disabled={!!busy[i.item_id]}
                  onClick={() => onDelete(s)}
                />
              </div>
            )}
            <label
              className={
                "file" +
                (s ? " alt sm" : "") +
                (busy[i.item_id] ? " is-busy" : "")
              }
            >
              {busy[i.item_id] === "delete"
                ? "Deleting…"
                : busy[i.item_id]
                  ? "Uploading…"
                  : s
                    ? "Replace"
                    : "Add photo"}
              <input
                type="file"
                accept="image/*"
                aria-label={
                  s
                    ? `Replace photo for ${i.item_name}`
                    : `Add photo for ${i.item_name}`
                }
                disabled={!!busy[i.item_id]}
                onChange={(e) => {
                  const file = e.currentTarget.files?.[0];
                  e.currentTarget.value = "";
                  if (file) onFile(i, file);
                }}
              />
            </label>
          </div>
        );
      })}
    </>
  );
}

function GalleryTab({
  itemsById,
  subs,
  me,
  judge,
  busy,
  reviewing,
  onReview,
  onDelete,
}: {
  itemsById: Map<string, Item>;
  subs: SubmissionWithRefs[];
  me: PlayerWithTeam | null;
  judge: boolean;
  busy: Record<string, "upload" | "delete">;
  reviewing: Record<string, true>;
  onReview: (s: SubmissionWithRefs, status: SubmissionStatus) => void;
  onDelete: (s: SubmissionWithRefs) => void;
}) {
  const shown = subs.filter(
    (s): s is SubmissionWithRefs & { photo_path: string } => !!s.photo_path,
  );
  if (!shown.length)
    return <p className="msg">No photos yet. The first one sets the pace.</p>;
  return (
    <>
      {shown.map((s) => {
        const item = s.fk_item_id ? itemsById.get(s.fk_item_id) : undefined;
        const rejected = s.submission_status === STATUS.rejected;
        const reviewBusy = Object.keys(reviewing).length > 0;
        return (
          <div
            key={s.submission_id}
            className={"shot" + (rejected ? " rej" : "")}
          >
            <div className="shot-photo">
              <img
                src={photoUrl(s.photo_path)}
                alt={item?.item_name ?? "Photo"}
                loading="lazy"
              />
              {me && s.fk_team_id === me.fk_team_id && (
                <DeletePhotoButton
                  label={`Delete photo for ${item?.item_name ?? "this item"}`}
                  disabled={s.fk_item_id ? !!busy[s.fk_item_id] : false}
                  onClick={() => onDelete(s)}
                />
              )}
            </div>
            <div className="m">
              <div>
                <div className="name">{item?.item_name ?? "Item"}</div>
                <div className="note">
                  {s.teams?.team_name ?? "Team"}, {item?.item_points ?? 0}{" "}
                  points
                  {s.players?.player_name
                    ? ` · by ${s.players.player_name}`
                    : ""}
                </div>
                {rejected && <div className="bad">Rejected</div>}
                {s.submission_status === STATUS.approved && (
                  <div className="note">Approved</div>
                )}
              </div>
              {judge && (
                <div>
                  {s.submission_status !== STATUS.approved && (
                    <button
                      className="alt sm"
                      disabled={reviewBusy}
                      onClick={() => onReview(s, STATUS.approved)}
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
  itemsById,
  subs,
}: {
  itemsById: Map<string, Item>;
  subs: SubmissionWithRefs[];
}) {
  const rows = useMemo(() => {
    const t = new Map<string, { name: string; pts: number; n: number }>();
    for (const s of subs) {
      if (!s.fk_item_id) continue;
      const item = itemsById.get(s.fk_item_id);
      if (!item) continue;
      const teamId = s.fk_team_id ?? "";
      const r = t.get(teamId) ?? {
        name: s.teams?.team_name ?? "Team",
        pts: 0,
        n: 0,
      };
      if (countsForScore(s)) {
        r.pts += item.item_points;
        r.n++;
      }
      t.set(teamId, r);
    }
    return [...t.entries()]
      .map(([id, r]) => ({ id, ...r }))
      .sort((a, b) => b.pts - a.pts);
  }, [itemsById, subs]);
  if (!rows.length) return <p className="msg">No scores yet.</p>;
  return (
    <>
      {rows.map((r, k) => (
        <div key={r.id} className="row">
          <div className="rank">{k + 1}</div>
          <div className="t">
            <div className="name">{r.name}</div>
            <div className="note">{r.n} items</div>
          </div>
          <div className="pts">{r.pts}</div>
        </div>
      ))}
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

  useDismissToast(toast, setToast);

  const me = h.me?.fk_team_id ? h.me : null;
  const activeTab: Tab = !me && tab === "hunt" ? "gallery" : tab;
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
        else if (e === CONNECTION_UNSURE) setToast(e);
        else setToast("Upload failed: " + e);
      },
      () => setToast("Upload failed: Couldn’t save that photo. Try again."),
    );
  };

  const onDelete = (s: SubmissionWithRefs) => setPendingDelete(s);

  const confirmDelete = () => {
    const s = pendingDelete;
    if (!s) return;
    setPendingDelete(null);
    const item = s.fk_item_id ? itemsById.get(s.fk_item_id) : undefined;
    void h.removePhoto(s).then(
      (e) => {
        setToast(e ?? `Photo removed${item ? ` for “${item.item_name}”` : ""}`);
      },
      () => setToast("Couldn’t delete that photo. Try again."),
    );
  };

  const confirmLeave = () => {
    setPendingLeave(false);
    setPendingDelete(null);
    setShowRules(false);
    setJudgeForm(false);
    setTab("hunt");
    void h.leave().then((e) => {
      if (e) setToast(e);
    });
  };

  const onReview = async (s: SubmissionWithRefs, status: SubmissionStatus) => {
    const e = await h.review(s, status);
    if (e) setToast(e);
  };

  if (h.screen === "loading") return <p className="msg">Loading…</p>;
  if (h.screen === "error")
    return <p className="msg">Couldn’t start the app: {h.err}</p>;
  if (h.screen === "join") {
    const switchForm = (v: boolean) => {
      h.setErr("");
      setJudgeForm(v);
    };
    return judgeForm ? (
      <JudgeScreen
        err={h.err}
        onLogin={h.judgeLogin}
        onBack={() => switchForm(false)}
      />
    ) : (
      <JoinScreen
        err={h.err}
        onJoin={h.join}
        onJudge={() => switchForm(true)}
      />
    );
  }

  const tabs: [Tab, string][] = [
    ...(me ? [["hunt", "Hunt"] as [Tab, string]] : []),
    ["gallery", "Gallery"],
    ["scores", "Scores"],
  ];

  return (
    <>
      <header>
        <div>
          <h1>Scavenger Hunt</h1>
          <p>
            {me
              ? `${me.player_name} · Team ${me.teams?.team_name ?? ""}`
              : "Judge view"}
            {me && h.judge ? " · Judge" : ""}
          </p>
        </div>
        <div className="header-actions">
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
            subs={h.subs}
            me={me}
            busy={h.busy}
            onFile={onFile}
            onDelete={onDelete}
          />
        )}
        {activeTab === "gallery" && (
          <GalleryTab
            itemsById={itemsById}
            subs={h.subs}
            me={me}
            judge={h.judge}
            busy={h.busy}
            reviewing={h.reviewing}
            onReview={onReview}
            onDelete={onDelete}
          />
        )}
        {activeTab === "scores" && (
          <ScoresTab itemsById={itemsById} subs={h.subs} />
        )}
      </main>
      {toast && <div id="toast">{toast}</div>}
      {pendingDelete && (
        <Dialog
          title="Delete this photo?"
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
              <button type="button" className="danger" onClick={confirmDelete}>
                Delete
              </button>
            </>
          }
        >
          <p>
            {pendingName
              ? `This removes the photo for ${pendingName}.`
              : "This removes the photo."}{" "}
            You can add another one later.
          </p>
        </Dialog>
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
          title="Rules"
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
            Rules content will go here. No game rules were found in the project
            yet—paste the official rules when ready.
          </p>
        </Dialog>
      )}
    </>
  );
}

export default App;