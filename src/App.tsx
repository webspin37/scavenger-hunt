import { useHunt } from "./use-hunt";
import { JudgeApp } from "./ui/JudgeApp";
import { Login, SessionConflict } from "./ui/Login";
import { PlayerApp } from "./ui/PlayerApp";
import "./style.css";

export default function App() {
  const hunt = useHunt();
  const { auth, notifications } = hunt;
  if (!hunt.session) {
    if (hunt.screen === "loading") return <p className="msg">Loading…</p>;
    if (hunt.screen === "error") {
      return <p className="msg">Couldn’t start the app: {notifications.error}</p>;
    }
    if (hunt.screen === "conflict") return <SessionConflict leave={auth.leave} />;
    return <Login auth={auth} clock={hunt.clock} notifications={notifications} />;
  }

  const { session } = hunt;
  if (session.role === "player") {
    return <PlayerApp hunt={session} error={notifications.error} leave={auth.leave} />;
  }
  return <JudgeApp hunt={session} error={notifications.error} leave={auth.leave} />;
}
