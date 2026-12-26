import { useState, type FormEvent } from "react";
import type { HuntAuth, HuntClockState, HuntNotifications } from "../use-hunt";
import { HeaderCountdown, HuntClockBanner, HuntProgress } from "./HuntClock";
import { LeaveDialog } from "./GameDialogs";
import { DesktopSiteHint } from "./DesktopSiteHint";

export function Login({ auth, clock, notifications }: {
  auth: Pick<HuntAuth, "join" | "judgeLogin">;
  clock: HuntClockState;
  notifications: HuntNotifications;
}) {
  const [judgeForm, setJudgeForm] = useState(false);
  const switchForm = (showJudgeForm: boolean) => {
    notifications.setError("");
    setJudgeForm(showJudgeForm);
  };
  const clockBar = clock.started ? (
    <div className="app-header join-clock">
      <HeaderCountdown clock={clock} />
      <HuntProgress clock={clock} />
    </div>
  ) : null;
  return (
    <>
      {clockBar}
      <HuntClockBanner clock={clock} />
      <DesktopSiteHint />
      {judgeForm ? (
        <JudgeScreen
          err={notifications.error}
          onLogin={auth.judgeLogin}
          onBack={() => switchForm(false)}
        />
      ) : (
        <JoinScreen
          err={notifications.error}
          onJoin={auth.join}
          onJudge={() => switchForm(true)}
        />
      )}
    </>
  );
}

function JudgeScreen({
  err,
  onLogin,
  onBack,
}: {
  err: string;
  onLogin: HuntAuth["judgeLogin"];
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
        <button className="link" onClick={onBack} disabled={pending}>
          Back
        </button>
      </div>
    </div>
  );
}

function JoinScreen({
  err,
  onJoin,
  onJudge,
}: {
  err: string;
  onJoin: HuntAuth["join"];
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
        <button type="button" className="link" onClick={onJudge} disabled={pending}>
          I’m a judge
        </button>
      </div>
    </form>
  );
}

export function SessionConflict({ leave }: Pick<HuntAuth, "leave">) {
  const [confirming, setConfirming] = useState(false);
  const [error, setError] = useState("");
  return (
    <div className="box">
      <h2>Sign-in conflict</h2>
      <p>This session belongs to both a team member and a judge. Leave and sign in again to continue.</p>
      {error && <p className="err">{error}</p>}
      <button type="button" onClick={() => setConfirming(true)}>Leave</button>
      {confirming && (
        <LeaveDialog
          title="Are you sure you want to leave this session?"
          leave={leave}
          onError={setError}
          onClose={() => setConfirming(false)}
        />
      )}
    </div>
  );
}
