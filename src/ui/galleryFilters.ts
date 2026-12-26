import { ITEM_TYPE, STATUS, type Item, type SubmissionWithRefs } from "../types";

export type GalleryEntry = { submission: SubmissionWithRefs; item?: Item };
export const galleryViews = ["All", "Favorites", STATUS.rejected] as const;

export type GalleryFilters = {
  view: typeof galleryViews[number];
  teamId: string;
  type: "" | "irl" | "any" | "photo" | "video";
};

export const defaultGalleryFilters: GalleryFilters = { view: "All", teamId: "", type: "" };

export function galleryEntries(items: Item[], subs: SubmissionWithRefs[]): GalleryEntry[] {
  const itemsById = new Map(items.map((item) => [item.item_id, item]));
  return subs
    .filter(({ kind, fk_item_id, media_path }) =>
      kind === "checkoff" || (media_path && itemsById.get(fk_item_id)?.item_type !== ITEM_TYPE.irl)
    )
    .map((submission) => ({ submission, item: itemsById.get(submission.fk_item_id) }));
}

export function filterGallery(
  entries: GalleryEntry[],
  { view, teamId, type }: GalleryFilters,
  isFavorite: (submission: SubmissionWithRefs) => boolean,
) {
  return entries.filter(({ submission, item }) => {
    if (teamId && submission.fk_team_id !== teamId) return false;
    if (type && type !== submissionType(submission, item)) return false;
    if (view === "Favorites") return submission.kind !== "checkoff" && isFavorite(submission);
    return view === "All" || submission.submission_status === view;
  });
}

function submissionType(submission: SubmissionWithRefs, item?: Item) {
  if (submission.kind !== "checkoff") return submission.kind;
  if (item?.item_type === ITEM_TYPE.irl) return "irl";
  if (item?.item_type === ITEM_TYPE.any) return "any";
}
