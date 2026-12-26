import { useState } from "react";
import type { SubmissionWithRefs } from "../types";
import type { HuntAuth, PlayerHunt } from "../use-hunt";
import { GalleryTab } from "./GalleryTab";
import { DeleteDialog } from "./GameDialogs";
import { GameTabs, useToast } from "./GameTabs";
import { HuntHeader } from "./HuntHeader";
import { HuntTab } from "./HuntTab";
import { ScoresTab } from "./ScoresTab";
import { UnsentUploads } from "./UnsentUploads";
import { submissionActions } from "./submissionActions";
import { clearHuntFilters } from "./useHuntFilters";

const tabs = ["Hunt", "Gallery", "Scores"] as const;
type PlayerTab = typeof tabs[number];

export function PlayerApp({ hunt, error, leave }: {
  hunt: PlayerHunt;
  error: string;
  leave: HuntAuth["leave"];
}) {
  const { player, clock, items, submissions } = hunt;
  const [tab, setTab] = useState<PlayerTab>("Hunt");
  const [deleting, setDeleting] = useState<SubmissionWithRefs | null>(null);
  const { toast, setToast } = useToast();
  const teamName = player.teams?.team_name;

  function selectTab(next: PlayerTab) {
    setTab(next);
    if (next === "Hunt" || next === "Gallery") window.scrollTo(0, 0);
  }

  async function leaveTeam() {
    const message = await leave();
    if (message === null) clearHuntFilters(player);
    return message;
  }

  return (
    <>
      <HuntHeader
        clock={clock}
        title={`${player.player_name} · Team ${teamName ?? ""}`}
        leaveTitle={`Are you sure you want to leave ${teamName || "your team"}?`}
        hasUnsent={!!submissions.drafts?.rows.length}
        leave={leaveTeam}
        setToast={setToast}
      />
      <GameTabs tabs={tabs} active={tab} onSelect={selectTab} error={error} toast={toast}>
        {submissions.drafts && (
          <UnsentUploads key={player.player_id} drafts={submissions.drafts} items={items} open={clock.open} setToast={setToast} />
        )}
        {tab === "Hunt" && (
          <HuntTab
            items={items}
            me={player}
            submissions={submissions}
            photosOpen={clock.open}
            actions={submissionActions(submissions, setDeleting, setToast)}
          />
        )}
        {tab === "Gallery" && (
          <GalleryTab
            items={items}
            subs={submissions.rows}
            actions={{
              kind: "remove",
              teamId: player.fk_team_id,
              busy: submissions.busy,
              photosOpen: clock.open,
              onDelete: setDeleting,
            }}
          />
        )}
        {tab === "Scores" && (
          <ScoresTab
            items={items}
            subs={submissions.rows}
            playerTeamId={player.fk_team_id}
          />
        )}
      </GameTabs>
      {deleting && (
        <DeleteDialog
          submission={deleting}
          item={items.find((item) => item.item_id === deleting.fk_item_id)}
          open={clock.open}
          onClose={() => setDeleting(null)}
          remove={submissions.remove}
          setToast={setToast}
        />
      )}
    </>
  );
}
