import { useState } from "react";
import type { HuntAuth, HuntClock, JudgeHunt, JudgeSubmissions } from "../use-hunt";
import { BeginHuntDialog } from "./BeginHuntDialog";
import { GalleryTab } from "./GalleryTab";
import { defaultGalleryFilters } from "./galleryFilters";
import { EndHuntDialog } from "./GameDialogs";
import { GameTabs, useToast } from "./GameTabs";
import { HuntHeader, JudgeClockControls } from "./HuntHeader";
import { ScoresTab } from "./ScoresTab";
import { useGalleryFavorites } from "./useGalleryFavorites";

const tabs = ["Gallery", "Scores"] as const;
type JudgeTab = typeof tabs[number];
type ClockDialog = { kind: "timing"; startedAt: string | null } | { kind: "end"; startedAt: string };

export function currentClockDialog(
  dialog: ClockDialog | null,
  { state, startedAt }: Pick<HuntClock, "state" | "startedAt">,
) {
  if (!dialog || !state.ready) return null;
  const running = state.started && state.phase !== "closed";
  if (dialog.kind === "timing") return running || (startedAt !== null && startedAt !== dialog.startedAt) ? null : dialog;
  return running && dialog.startedAt === startedAt ? dialog : null;
}

export function JudgeApp({ hunt, error, leave }: {
  hunt: JudgeHunt;
  error: string;
  leave: HuntAuth["leave"];
}) {
  const { clock, items, teams, submissions } = hunt;
  const [tab, setTab] = useState<JudgeTab>("Gallery");
  const [filters, setFilters] = useState(defaultGalleryFilters);
  const favorites = useGalleryFavorites(hunt.judgeId);
  const [opened, setDialog] = useState<ClockDialog | null>(null);
  const { toast, setToast } = useToast();

  const dialog = currentClockDialog(opened, clock);
  if (dialog !== opened) setDialog(dialog);
  const closeDialog = () => setDialog(current => current === dialog ? null : current);

  const onReview: JudgeSubmissions["review"] = async (submission, status, reason) => {
    const message = await submissions.review(submission, status, reason);
    if (message) setToast(message);
    return message;
  };

  return (
    <>
      <HuntHeader
        clock={clock.state}
        title="Judge view"
        leaveTitle="Are you sure you want to stop judging the scavenger hunt?"
        leave={leave}
        setToast={setToast}
        judgeControls={
          <JudgeClockControls
            clock={clock}
            setToast={setToast}
            onBegin={() => setDialog({ kind: "timing", startedAt: clock.startedAt })}
            onEnd={startedAt => setDialog({ kind: "end", startedAt })}
          />
        }
      />
      <GameTabs tabs={tabs} active={tab} onSelect={setTab} error={error} toast={toast}>
        {tab === "Gallery" && (
          <GalleryTab
            items={items}
            subs={submissions.rows}
            actions={{
              kind: "review", startedAt: clock.startedAt, reviewBusy: submissions.reviewing, onReview, favorites,
              controls: { filters, setFilters, teams },
            }}
          />
        )}
        {tab === "Scores" && <ScoresTab items={items} teams={teams} subs={submissions.rows} />}
      </GameTabs>
      {dialog?.kind === "timing" && <BeginHuntDialog clock={clock} onClose={closeDialog} />}
      {dialog?.kind === "end" && (
        <EndHuntDialog startedAt={dialog.startedAt} end={clock.end} onClose={closeDialog} />
      )}
    </>
  );
}
