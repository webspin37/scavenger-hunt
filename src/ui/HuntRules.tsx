import type { HuntClockState } from "../use-hunt";

export function HuntRules({ clock }: { clock: HuntClockState }) {
  return (
    <div className="hunt-rules">
      <p className="rule-one">NUMBER ONE: THE DECISION OF THE JUDGES IS FINAL!!</p>

      <h3>Time</h3>
      <p>Time left in the hunt will count down in the app. THIS IS THE OFFICIAL SCAVENGER HUNT TIME.</p>
      <HuntTiming clock={clock} />

      <h3>Clues</h3>
      <p>Your team gets the points as soon as you upload a photo or video or check off a clue.
        If the judges reject it, you lose those points. You can try again while the hunt is open.</p>
      <ul>
        <li><strong>Photo:</strong> Upload a photo.</li>
        <li><strong>Video:</strong> Upload a video.</li>
        <li><strong>IRL:</strong> Mark it “Found” and bring it back to the judges.</li>
        <li><strong>Any:</strong> Upload a photo or video, <strong>or</strong> check it off and bring it back.</li>
      </ul>
      <p>If your IRL items don't make it back to the judges, NO POINTS!</p>
      <p>Teams ARE allowed to purchase some of the items needed for points (but DON'T spend more than $25!!!)</p>

      <h3>Photos and videos</h3>
      <p>One member of your team must be visible and identifiable in EVERY photo and EVERY video submitted.</p>
      <p>Please try to keep your videos to less than 30 seconds.</p>

      <h3>Riddles</h3>
      <p>EVERYONE IS ON THEIR HONOR to NOT USE their devices to solve these riddles.</p>
      <p>You ARE allowed to ask strangers, other groups, etc. for answers to the riddles.</p>
    </div>
  );
}

function HuntTiming({ clock }: { clock: HuntClockState }) {
  if (!clock.ready) return <p>{clock.error || "Loading hunt times…"}</p>;
  const { strategyMinutes, activeMinutes, graceMinutes } = clock;
  return (
    <ul>
      {strategyMinutes > 0 && <li><strong>Planning: {strategyMinutes} min.</strong> All teams get this time to strategize.</li>}
      <li><strong>Active hunt: {activeMinutes} min.</strong> When THIS countdown ends, the app stops taking uploads and checkoffs.</li>
      {graceMinutes > 0 ? (
        <li><strong>Final handoff: {graceMinutes} min.</strong> The judges MUST have your IRL items in their possession by the end of this time.</li>
      ) : (
        <li>The judges MUST have your IRL items in their possession by the end of the active hunt.</li>
      )}
    </ul>
  );
}
