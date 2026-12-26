import { useEffect, useState } from "react";
import { durationFieldError, parseMinuteInput, type HuntDurations } from "../hunt-clock";
import { TIMING_CONFLICT, type HuntClock } from "../use-hunt";
import { Dialog } from "./Dialog";

type TimingProps = {
  clock: HuntClock;
  onClose: () => void;
};

export function BeginHuntDialog(props: TimingProps) {
  const { onClose } = props;
  const { minutes, updateMinute, pending, formErr, start } = useTimingForm(props);

  return (
    <Dialog
      title="Begin hunt"
      titleId="timing-title"
      cardClassName="confirm-scroll"
      onClose={() => { if (!pending) onClose(); }}
      actions={
        <>
          <button type="button" className="alt" disabled={pending} onClick={onClose}>
            Cancel
          </button>
          <button type="button" disabled={pending} onClick={start}>
            {pending ? "Starting…" : "Start"}
          </button>
        </>
      }
    >
      <p className="note">Enter whole minutes for each period. The clock starts for everyone as soon as you select Start.</p>
      <div className="mins timing-modal-mins">
        <MinuteInput
          label="Strategic Planning"
          value={minutes.strategy}
          onChange={value => updateMinute("strategy", value)}
          disabled={pending}
          maxLength={10}
        />
        <MinuteInput
          label="Active Hunt"
          value={minutes.active}
          onChange={value => updateMinute("active", value)}
          disabled={pending}
        />
        <MinuteInput
          label="Final Submissions"
          value={minutes.grace}
          onChange={value => updateMinute("grace", value)}
          disabled={pending}
        />
      </div>
      <div className="err" role="alert">{formErr}</div>
    </Dialog>
  );
}

type MinuteInputs = { strategy: string; active: string; grace: string };

function useTimingForm({ clock, onClose }: TimingProps) {
  const { strategyMinutes, activeMinutes, graceMinutes } = clock.state;
  const clockInputs = (): MinuteInputs => ({
    strategy: String(strategyMinutes),
    active: String(activeMinutes),
    grace: String(graceMinutes),
  });
  const [minutes, setMinutes] = useState(clockInputs);
  const [formErr, setFormErr] = useState("");
  const [pending, setPending] = useState(false);

  const updateMinute = (period: keyof MinuteInputs, value: string) => {
    setMinutes(current => ({ ...current, [period]: value }));
  };

  const restore = () => setMinutes(clockInputs());
  useEffect(restore, [strategyMinutes, activeMinutes, graceMinutes]);

  const start = async () => {
    if (pending) return;
    const fields = minuteFields(minutes);
    if (!fields) {
      setFormErr("Enter whole minutes for each period.");
      return;
    }
    const invalid = durationFieldError(fields);
    if (invalid) {
      setFormErr(invalid);
      return;
    }
    setPending(true);
    setFormErr("");
    try {
      const message = await clock.start(fields);
      if (message == null) {
        onClose();
        return;
      }
      if (message === TIMING_CONFLICT) restore();
      setFormErr(message);
    } catch {
      setFormErr("Couldn’t start the hunt. Try again.");
    } finally {
      setPending(false);
    }
  };

  return { minutes, updateMinute, pending, formErr, start };
}

function minuteFields({ strategy, active, grace }: MinuteInputs): HuntDurations | null {
  const strategyMinutes = parseMinuteInput(strategy);
  const activeMinutes = parseMinuteInput(active);
  const graceMinutes = parseMinuteInput(grace);
  if (strategyMinutes == null || activeMinutes == null || graceMinutes == null) return null;
  return { strategyMinutes, activeMinutes, graceMinutes };
}

function MinuteInput({ label, value, onChange, disabled, maxLength = 4 }: {
  label: string;
  value: string;
  onChange: (value: string) => void;
  disabled: boolean;
  maxLength?: number;
}) {
  return (
    <label>
      {label}
      <input
        className="mins-input"
        inputMode="numeric"
        pattern="[0-9]*"
        maxLength={maxLength}
        autoComplete="off"
        value={value}
        disabled={disabled}
        onChange={(event) => {
          const next = event.target.value;
          if (!disabled && (next === "" || /^\d{1,4}$/.test(next))) onChange(next);
        }}
      />
    </label>
  );
}
