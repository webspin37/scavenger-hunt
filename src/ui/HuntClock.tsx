import type { HuntClockState } from "../use-hunt";

export function HeaderCountdown({ clock }: { clock: HuntClockState }) {
  if (!clock.ready || !clock.started) return null;
  return (
    <p
      className={clock.paused ? "header-clock is-paused" : "header-clock"}
      role="timer"
      aria-live="off"
      aria-label={clock.paused ? `Paused ${clock.timeLabel}` : clock.timeLabel}
    >
      {clock.timeLabel}
    </p>
  );
}

export function HuntClockBanner({ clock }: { clock: HuntClockState }) {
  if (!clock.ready) {
    return clock.error ? (
      <div className="clock-note">
        <p className="err">{clock.error}</p>
      </div>
    ) : null;
  }

  const waiting = clock.phase === "waiting";
  if (!waiting && !clock.paused) return null;

  return (
    <div className="clock-note">
      {waiting && <p className="note">Waiting for judge to start the hunt</p>}
      {clock.paused && (
        <p className="note">The hunt is temporarily paused. Photos are closed until a judge resumes.</p>
      )}
    </div>
  );
}

export function HuntProgress({ clock }: { clock: HuntClockState }) {
  if (!clock.ready || !clock.started || !clock.background || clock.phase === "closed") return null;
  return (
    <div className="hunt-progress" aria-hidden="true">
      <div style={{ width: `${clock.progressRemaining * 100}%`, color: clock.background }} />
    </div>
  );
}
