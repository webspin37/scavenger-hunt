import { SUBMISSIONS_CLOSED } from "../hunt-clock";
import { CONNECTION_UNSURE, type PlayerSubmissions } from "../use-hunt";
import { ITEM_TYPE, type Item, type SubmissionWithRefs } from "../types";

type TeamWrites = Pick<PlayerSubmissions, "uploadPhoto" | "uploadVideo" | "checkOff" | "remove">;

export function submissionActions(
  { uploadPhoto, uploadVideo, checkOff, remove }: TeamWrites,
  onDelete: (submission: SubmissionWithRefs) => void,
  setToast: (message: string) => void,
) {
  const upload = (kind: "photo" | "video", item: Item, file: File, expectedRevision?: string) => {
    const send = kind === "photo" ? uploadPhoto : uploadVideo;
    void send(item, file, expectedRevision).then(
      (e) => {
        if (!e) setToast(`${kind === "photo" ? "Photo" : "Video"} sent for “${item.item_name}”`);
        else if (e === CONNECTION_UNSURE || e === SUBMISSIONS_CLOSED) setToast(e);
        else setToast("Upload failed: " + e);
      },
      () => setToast(`Upload failed: Couldn’t save that ${kind}. Try again.`),
    );
  };

  const onToggleCheckOff = (item: Item, s: SubmissionWithRefs | undefined) => {
    const irl = item.item_type === ITEM_TYPE.irl;
    if (s?.kind === "checkoff") {
      void remove(s).then(
        (e) => {
          if (!e) setToast(irl ? `Cleared found for “${item.item_name}”` : `Cleared checkoff for “${item.item_name}”`);
          else setToast(e);
        },
        () => setToast("Couldn’t clear that checkoff. Try again."),
      );
      return;
    }
    void checkOff(item, s?.revision).then(
      (e) => {
        if (!e) setToast(irl ? `Found “${item.item_name}”` : `Marked complete: “${item.item_name}”`);
        else setToast(e);
      },
      () => setToast("Couldn’t mark that item complete. Try again."),
    );
  };

  return {
    onFile: (item: Item, file: File, expectedRevision?: string) => upload("photo", item, file, expectedRevision),
    onVideo: (item: Item, file: File, expectedRevision?: string) => upload("video", item, file, expectedRevision),
    onToggleCheckOff,
    onDelete,
  };
}
