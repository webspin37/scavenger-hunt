import { useState, type ReactNode } from "react";
import type { HuntAuth, HuntClock, HuntClockState } from "../use-hunt";
import { LeaveDialog, RulesDialog } from "./GameDialogs";
import { IconPause, IconPlay, IconSpinner } from "./Icons";
import { HeaderCountdown, HuntClockBanner, HuntProgress } from "./HuntClock";

export function HuntHeader({
  clock,
  title,
  leaveTitle,
  hasUnsent,
  leave,
  setToast,
  judgeControls,
}: {
  clock: HuntClockState;
  title: string;
  leaveTitle: string;
  hasUnsent?: boolean;
  leave: HuntAuth["leave"];
  setToast: (message: string) => void;
  judgeControls?: ReactNode;
}) {
  const [dialog, setDialog] = useState<"rules" | "leave" | null>(null);
  const onClose = () => setDialog(null);
  return (
    <>
      <header className="app-header">
        <div className="header-brand">
          <p>
            <strong>Howell Annual Scavenger Hunt</strong>
          </p>
          <h1>{title}</h1>
        </div>
        <div className="header-menu">
          <button type="button" onClick={() => setDialog("leave")}>
            Logout
          </button>
          <button type="button" onClick={() => setDialog("rules")}>
            Rules
          </button>
        </div>
        {judgeControls ?? (
          <>
            <HeaderCountdown clock={clock} />
            <HuntProgress clock={clock} />
          </>
        )}
      </header>
      {!judgeControls && <HuntClockBanner clock={clock} />}
      {dialog === "rules" && <RulesDialog clock={clock} onClose={onClose} />}
      {dialog === "leave" && (
        <LeaveDialog title={leaveTitle} hasUnsent={hasUnsent} leave={leave} onClose={onClose} onError={setToast} />
      )}
    </>
  );
}

export function JudgeClockControls({ clock, setToast, onBegin, onEnd }: {
  clock: HuntClock;
  setToast: (message: string) => void;
  onBegin: () => void;
  onEnd: (startedAt: string) => void;
}) {
  const [pending, setPending] = useState<"pause" | "resume" | null>(null);
  const { state, startedAt } = clock;
  const running = state.started && state.phase !== "closed";
  const action = state.paused ? "resume" : "pause";
  const loading = pending === action;
  const label = actionLabels[action][loading ? "pending" : "idle"];

  const togglePause = async () => {
    if (pending) return;
    setPending(action);
    try {
      const message = await clock[action]();
      if (message) setToast(message);
    } catch {
      setToast(`Couldn’t ${action} the hunt. Try again.`);
    } finally {
      setPending(null);
    }
  };

  return (
    <>
      {state.ready && !running && (
        <div className="judge-clock">
          <button type="button" className="begin-hunt" aria-haspopup="dialog" onClick={onBegin}>
            Begin hunt
          </button>
        </div>
      )}
      {state.ready && running && (
        <div className="judge-clock">
          <div className="judge-time">
            {state.paused && <span>Paused</span>}
            <HeaderCountdown clock={state} />
          </div>
          <div className="judge-controls">
            <button
              type="button"
              aria-label={label}
              title={label}
              aria-busy={loading}
              disabled={pending != null}
              onClick={togglePause}
            >
              {loading ? <IconSpinner /> : action === "pause" ? <IconPause /> : <IconPlay />}
            </button>
            <button
              type="button"
              title="End hunt"
              disabled={pending != null || startedAt == null}
              onClick={() => startedAt != null && onEnd(startedAt)}
            >
              End hunt
            </button>
            <HuntProgress clock={state} />
          </div>
        </div>
      )}
      {state.error && <p className="clock-error" role="alert">{state.error}</p>}
    </>
  );
}

const actionLabels = {
  pause: { idle: "Pause hunt", pending: "Pausing hunt" },
  resume: { idle: "Resume hunt", pending: "Resuming hunt" },
};
