import { expect, it } from "vitest";
import { ITEM_TYPE, STATUS, type Item, type SubmissionWithRefs } from "../types";
import { defaultGalleryFilters, filterGallery, galleryEntries } from "./galleryFilters";

const leaf: Item = { item_id: "leaf", item_name: "Leaf", item_type: ITEM_TYPE.any, item_points: 2, sort_by: 1 };
const coin = { ...leaf, item_id: "coin", item_name: "Coin", item_type: ITEM_TYPE.irl };
const items = [leaf, coin];
const photo: SubmissionWithRefs = {
  submission_id: "pic", revision: "1", fk_team_id: "red", fk_item_id: "leaf", fk_player_id: "ada",
  kind: "photo", media_path: "red/pic.jpg", submission_status: STATUS.submitted, fk_last_judge_id: null, rejection_reason: null,
  created_at: "2026-12-20T00:00:00Z", last_modified: null, teams: null, players: null,
};
const video: SubmissionWithRefs = {
  ...photo, submission_id: "clip", fk_team_id: "blue", kind: "video", media_path: "blue/clip.mov",
  created_at: "2026-12-20T00:01:00Z",
};
const approved = { ...photo, submission_id: "ok", submission_status: STATUS.accepted };
const rejected = { ...video, submission_id: "no", submission_status: STATUS.rejected };
const checkoff: SubmissionWithRefs = { ...photo, submission_id: "any", kind: "checkoff", media_path: null };
const found = { ...checkoff, submission_id: "irl", fk_item_id: "coin", submission_status: STATUS.rejected };

it("keeps real checkoffs and media in source order, dropping malformed uploads", () => {
  const entries = galleryEntries(items, [
    checkoff, { ...photo, media_path: null }, { ...photo, fk_item_id: "coin" }, video, found,
  ]);
  expect(entries).toEqual([
    { submission: checkoff, item: leaf }, { submission: video, item: leaf }, { submission: found, item: coin },
  ]);
});

it("defaults to all submissions, preserving the exact rows and their order across statuses", () => {
  const rows = [video, found, approved, checkoff, photo, rejected];
  const visible = filterGallery(galleryEntries(items, rows), defaultGalleryFilters, () => false);
  expect(visible).toHaveLength(rows.length);
  rows.forEach((row, index) => expect(visible[index].submission).toBe(row));
});

it.each([
  { type: "irl", expected: found },
  { type: "any", expected: checkoff },
  { type: "photo", expected: photo },
  { type: "video", expected: video },
] as const)("isolates $type by submission method, including media for Any clues", ({ type, expected }) => {
  const entries = galleryEntries(items, [checkoff, found, video, photo]);
  const visible = filterGallery(entries, { ...defaultGalleryFilters, type }, () => false);
  expect(visible.map(entry => entry.submission)).toEqual([expected]);
});

it("filters rejected submissions by team and type together", () => {
  const entries = galleryEntries(items, [video, approved, photo, rejected, found, checkoff]);
  const filters = { ...defaultGalleryFilters, view: STATUS.rejected } as const;
  const visible = filterGallery(entries, filters, () => false);
  expect(visible.map(entry => entry.submission)).toEqual([rejected, found]);
  const red = { ...filters, teamId: "red" };
  expect(filterGallery(entries, red, () => false)).toEqual([{ submission: found, item: coin }]);
  expect(filterGallery(entries, { ...red, type: "video" }, () => false)).toEqual([]);
});

it("matches only media favorites at every status and narrows them by team and type", () => {
  const entries = galleryEntries(items, [found, video, approved, checkoff, photo, rejected]);
  const isFavorite = (sub: SubmissionWithRefs) => sub !== photo;
  const filters = { ...defaultGalleryFilters, view: "Favorites" } as const;
  const result = filterGallery(entries, filters, isFavorite);
  expect(result.map(entry => entry.submission)).toEqual([video, approved, rejected]);
  const red = filterGallery(entries, { ...filters, teamId: "red" }, isFavorite);
  expect(red).toEqual([{ submission: approved, item: leaf }]);
  const clips = filterGallery(entries, { ...filters, type: "video" }, isFavorite);
  expect(clips.map(entry => entry.submission)).toEqual([video, rejected]);
});
