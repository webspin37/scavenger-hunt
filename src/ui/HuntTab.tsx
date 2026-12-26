import { useRef, type RefObject } from "react";
import type { BusyKind, PlayerSubmissions } from "../use-hunt";
import { mediaUrl } from "../supabase";
import {
  ITEM_TYPE,
  STATUS,
  allowsCheckoff,
  allowsPhoto,
  allowsVideo,
  countsForScore,
  type Item,
  type SubmissionWithRefs,
  type TeamMember,
} from "../types";
import { IconCamera, IconVideo, IconCheckbox, IconSpinner } from "./Icons";
import { DeletePhotoButton } from "./DeletePhotoButton";
import { Dialog } from "./Dialog";
import { HuntToolbar } from "./HuntToolbar";
import type { submissionActions } from "./submissionActions";
import { defaultFilters, filterClues, useHuntFilters } from "./useHuntFilters";
import { useSubmissionChoice } from "./useSubmissionChoice";

type ItemActions = ReturnType<typeof submissionActions>;

type HuntProps = {
  items: Item[];
  me: TeamMember;
  submissions: Pick<PlayerSubmissions, "rows" | "busy">;
  photosOpen: boolean;
  actions: ItemActions;
};

export function HuntTab({
  items,
  me,
  submissions: { rows: subs, busy },
  photosOpen,
  actions,
}: HuntProps) {
  const teamId = me.fk_team_id;
  const picker = useRef<HTMLInputElement>(null);
  const { filters, setFilters } = useHuntFilters(me);
  const mine = new Map(
    subs
      .filter((s) => s.fk_team_id === teamId)
      .map((s) => [s.fk_item_id, s]),
  );
  const matching = (options: typeof filters) => filterClues(items, mine, options);
  const visible = matching(filters);
  const showVideoTip = photosOpen && visible.some((item) =>
    allowsVideo(item.item_type) && mine.get(item.item_id)?.submission_status !== STATUS.accepted,
  );
  return (
    <>
      <HuntToolbar
        filters={filters}
        setFilters={setFilters}
        countClues={(options) => matching({ ...options, sort: "original" }).length}
      />
      {showVideoTip && (
        <p id="hunt-video-tip" className="hunt-video-tip">
          <IconVideo /> Keep videos to less than 30 seconds.
        </p>
      )}
      {items.length > 0 && visible.length === 0 && (
        <div className="hunt-empty">
          <p role="status">No matching clues</p>
          <button type="button" className="alt" onClick={() => setFilters(defaultFilters)}>
            Reset
          </button>
        </div>
      )}
      {visible.map((item) => (
        <HuntItem
          key={item.item_id}
          item={item}
          submission={mine.get(item.item_id)}
          me={me}
          itemBusy={busy[item.item_id]}
          closed={!photosOpen}
          actions={actions}
          picker={picker}
        />
      ))}
      {/* Keep the camera open across clue updates for this player and team. */}
      <input
        key={`${me.player_id}:${teamId}`}
        ref={picker}
        type="file"
        hidden
      />
    </>
  );
}

type HuntItemProps = {
  item: Item;
  submission?: SubmissionWithRefs;
  me: TeamMember;
  itemBusy?: BusyKind;
  closed: boolean;
  actions: ItemActions;
  picker: RefObject<HTMLInputElement | null>;
};

function HuntItem(props: HuntItemProps) {
  const { item, submission, me, closed, itemBusy, actions } = props;
  const done = submission && countsForScore(submission);
  const editable = !closed && submission?.submission_status !== STATUS.accepted;
  const kind = submission?.kind;
  const status = completionLabel(item, submission);
  const media = mediaUrl(submission);
  // A new edit key dismisses a stale overwrite confirmation.
  const editKey = [
    me.player_id, me.fk_team_id, item.item_type, submission?.revision, itemBusy,
  ].join(":");
  let uploadedBy = "";
  if (submission) {
    uploadedBy = submission.players?.player_name || "";
    if (!uploadedBy && submission.fk_player_id === me.player_id) uploadedBy = me.player_name;
  }

  return (
    <div className={"item" + (done ? " done" : "")}>
      <div className="badge">{done ? "✓" : item.item_points}</div>
      <div className="t">
        <div className="name">{item.item_name}</div>
        <div className="note">
          {item.item_points} points · {item.item_type}
          {uploadedBy && ` · by ${uploadedBy}`}
          {!closed && done && ` · ${status}`}
        </div>
        {submission?.submission_status === STATUS.rejected && (
          <Rejection submission={submission} closed={closed} />
        )}
      </div>
      {submission && kind !== "checkoff" && media && (
        <div className={kind === "video" ? "thumb-wrap is-video" : "thumb-wrap"}>
          {kind === "video" ? (
            <video className="thumb" src={media} muted playsInline />
          ) : (
            <img className="thumb" src={media} alt="" />
          )}
          {editable && (
            <DeletePhotoButton
              label={`Delete ${kind} for ${item.item_name}`}
              disabled={!!itemBusy}
              onClick={() => actions.onDelete(submission)}
            />
          )}
        </div>
      )}
      {closed && (
        <span
          className={`item-status is-${done ? "ok" : submission ? "bad" : "idle"}`}
          title={status}
          aria-label={`${item.item_name}: ${status}`}
        >
          {status}
        </span>
      )}
      {editable && (
        <SubmissionControls
          key={editKey}
          item={item}
          submission={submission}
          itemBusy={itemBusy}
          actions={actions}
          picker={props.picker}
        />
      )}
    </div>
  );
}

function Rejection({ submission, closed }: { submission: SubmissionWithRefs; closed: boolean }) {
  const reason = submission.rejection_reason?.trim();
  if (closed) return reason ? <div className="bad">Reason: {reason}</div> : null;
  return (
    <div className="bad">
      {reason ? `Rejected: ${reason}` : `A judge rejected this ${submission.kind}.`}
      <div>{submission.kind === "checkoff" ? "Clear the checkmark, then check it again when complete." : "Try again."}</div>
    </div>
  );
}

function completionLabel(item: Item, submission?: SubmissionWithRefs) {
  const irl = item.item_type === ITEM_TYPE.irl;
  if (!submission) return irl ? "Not found" : "Not completed";
  if (submission.submission_status === STATUS.rejected) return "Rejected";
  if (submission.kind === "checkoff") return irl ? "Found" : "Checked off";
  return "Accepted";
}

type ControlProps = Pick<
  HuntItemProps, "item" | "submission" | "itemBusy" | "actions" | "picker"
>;

function SubmissionControls(props: ControlProps) {
  const { item, submission, itemBusy, actions, picker } = props;
  const choice = useSubmissionChoice(item, submission, actions, picker);
  const { media } = choice;
  const controls = { item, submission, itemBusy, choice };
  return (
    <div className="item-actions">
      {allowsCheckoff(item.item_type) && <CheckoffButton {...controls} />}
      {allowsPhoto(item.item_type) && <UploadButton type="photo" {...controls} />}
      {allowsVideo(item.item_type) && <UploadButton type="video" {...controls} />}
      {media && (
        <Dialog
          title={`${media.kind === "photo" ? "Photo" : "Video"} for ${item.item_name}`}
          cardClassName="confirm-scroll media-source"
          onClose={choice.cancel}
          actions={
            <>
              <button type="button" onClick={() => media.open("camera")}>
                {media.kind === "photo" ? "Take photo" : "Record video"}
              </button>
              <button type="button" className="alt" onClick={() => media.open("existing")}>
                Choose existing {media.kind}
              </button>
              <button type="button" className="alt" onClick={choice.cancel}>Cancel</button>
            </>
          }
        >
          {media.overwrite && <p>Submitting this {media.kind} will overwrite your team’s previous selection.</p>}
        </Dialog>
      )}
      {choice.confirming && (
        <Dialog
          title="Overwrite previous selection?"
          onClose={choice.cancel}
          actions={
            <>
              <button type="button" className="alt" onClick={choice.cancel}>Cancel</button>
              <button type="button" onClick={choice.confirm}>Continue</button>
            </>
          }
        >
          <p>The previous selection will be overwritten.</p>
        </Dialog>
      )}
    </div>
  );
}

type ButtonProps = Omit<ControlProps, "actions" | "picker"> & {
  choice: ReturnType<typeof useSubmissionChoice>;
};

function CheckoffButton({ item, submission, itemBusy, choice }: ButtonProps) {
  const checkedOff = submission?.kind === "checkoff";
  const checkBusy = itemBusy === "checkoff" || (checkedOff && itemBusy === "delete");
  let noun = "checkoff";
  let checkLabel = `Mark ${item.item_name} complete`;
  if (item.item_type === ITEM_TYPE.irl) {
    noun = "found";
    checkLabel = `Mark ${item.item_name} found`;
  }
  if (itemBusy === "checkoff") checkLabel = `Saving ${noun} for ${item.item_name}`;
  else if (checkBusy) checkLabel = `Clearing ${noun} for ${item.item_name}`;
  else if (checkedOff) checkLabel = `Clear ${noun} for ${item.item_name}`;
  return (
    <button
      type="button"
      className={
        "icon-btn" +
        (checkedOff ? " is-current" : " alt") +
        (checkBusy ? " is-loading" : "")
      }
      disabled={!!itemBusy}
      aria-label={checkLabel}
      title={checkLabel}
      aria-pressed={checkedOff}
      aria-busy={checkBusy || undefined}
      onClick={choice.chooseCheckoff}
    >
      {checkBusy ? <IconSpinner /> : <IconCheckbox checked={checkedOff} />}
    </button>
  );
}

function UploadButton(props: ButtonProps & { type: "photo" | "video" }) {
  const { type, item, submission, itemBusy, choice } = props;
  const current = submission?.kind === type;
  const loading = itemBusy === type;
  let verb = "Add";
  if (loading) verb = "Uploading";
  else if (current) verb = "Replace";
  const label = `${verb} ${type} for ${item.item_name}`;
  const Icon = type === "photo" ? IconCamera : IconVideo;

  return (
    <button
      type="button"
      className={
        "icon-btn" +
        (current ? " is-current" : " alt") +
        (loading ? " is-loading" : "")
      }
      title={label}
      aria-label={label}
      aria-describedby={type === "video" ? "hunt-video-tip" : undefined}
      disabled={!!itemBusy}
      onClick={() => choice.chooseFile(type)}
    >
      {loading ? <IconSpinner /> : <Icon />}
    </button>
  );
}
