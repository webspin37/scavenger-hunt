import { useState } from "react";
import type { Item, SubmissionWithRefs } from "../types";
import type { HuntAuth, HuntClock, HuntClockState, PlayerSubmissions } from "../use-hunt";
import { Dialog } from "./Dialog";
import { HuntRules } from "./HuntRules";
import "./RulesDialog.css";

export function RulesDialog({ clock, onClose }: {
  clock: HuntClockState;
  onClose: () => void;
}) {
  return (
    <Dialog
      title="Scavenger Hunt Rules"
      titleId="rules-title"
      cardClassName="rules-dialog"
      onClose={onClose}
      actions={
        <button
          type="button"
          className="header-x"
          aria-label="Close rules"
          onClick={onClose}
        >
          <span aria-hidden="true">×</span>
        </button>
      }
    >
      <div className="rules-body" tabIndex={0} data-initial-focus>
        <HuntRules clock={clock} />
      </div>
    </Dialog>
  );
}

export function LeaveDialog({ title, hasUnsent, leave, onClose, onError }: {
  title: string;
  hasUnsent?: boolean;
  leave: HuntAuth["leave"];
  onClose: () => void;
  onError: (message: string) => void;
}) {
  const onConfirm = async () => {
    onClose();
    const error = await leave();
    if (error) onError(error);
  };
  return (
    <Dialog
      title={title}
      titleId="leave-title"
      onClose={onClose}
      actions={
        <>
          <button
            type="button"
            className="alt"
            onClick={onClose}
          >
            Cancel
          </button>
          <button type="button" onClick={onConfirm}>
            Confirm
          </button>
        </>
      }
    >
      {hasUnsent && <p>You have unsent photos or videos. Save them to your device before you log out or you may lose them.</p>}
    </Dialog>
  );
}

export function EndHuntDialog({ startedAt, end, onClose }: {
  startedAt: string;
  end: HuntClock["end"];
  onClose: () => void;
}) {
  const [pending, setPending] = useState(false);
  const [error, setError] = useState("");
  const confirm = async () => {
    if (pending) return;
    setPending(true);
    setError("");
    try {
      const message = await end(startedAt);
      if (message) setError(message);
      else onClose();
    } catch {
      setError("Couldn’t end the hunt. Try again.");
    } finally {
      setPending(false);
    }
  };
  return (
    <Dialog
      title="Are you sure you want to end the hunt?"
      titleId="end-hunt-title"
      cardClassName="confirm-scroll"
      onClose={() => { if (!pending) onClose(); }}
      actions={
        <>
          <button type="button" className="alt" disabled={pending} onClick={onClose}>Cancel</button>
          <button type="button" className="danger" disabled={pending} onClick={confirm}>
            {pending ? "Ending…" : "End hunt"}
          </button>
        </>
      }
    >
      <p>The hunt, including the final handoff, ends immediately for everyone. Players can’t submit anything else.</p>
      <p>Existing submissions and scores are preserved. You can begin another hunt right away.</p>
      {error && <p role="alert" className="err">{error}</p>}
    </Dialog>
  );
}

export function DeleteDialog({ submission, item, open, onClose, remove, setToast }: {
  submission: SubmissionWithRefs;
  item?: Item;
  open: boolean;
  onClose: () => void;
  remove: PlayerSubmissions["remove"];
  setToast: (message: string) => void;
}) {
  const { kind } = submission;
  const checkoff = kind === "checkoff";
  const onConfirm = () => {
    onClose();
    const noun = { photo: "Photo", video: "Video", checkoff: "Checkoff" }[kind];
    void remove(submission).then(
      (error) => setToast(error ?? `${noun} removed${item ? ` for “${item.item_name}”` : ""}`),
      () => setToast(`Couldn’t delete that ${kind}. Try again.`),
    );
  };
  return (
    <Dialog
      title={checkoff ? "Undo this checkoff?" : `Delete this ${kind}?`}
      onClose={onClose}
      actions={
        <>
          <button type="button" className="alt" onClick={onClose}>Cancel</button>
          <button type="button" className="danger" onClick={onConfirm} disabled={!open}>
            {checkoff ? "Undo" : "Delete"}
          </button>
        </>
      }
    >
      <p>
        This {checkoff ? "clears" : "removes"} the {kind}{item?.item_name ? ` for ${item.item_name}` : ""}. You can submit again later.
      </p>
    </Dialog>
  );
}
