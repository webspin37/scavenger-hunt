import { useState } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { expect, it, vi } from "vitest";
import { mediaUrl } from "../supabase";
import { ITEM_TYPE, STATUS, type SubmissionWithRefs } from "../types";
import { Highlights } from "./Highlights";
import { GalleryToolbar } from "./GalleryToolbar";
import { defaultGalleryFilters } from "./galleryFilters";

vi.mock("react", { spy: true });

const item = { item_id: "leaf", item_name: "Maple leaf", item_type: ITEM_TYPE.any, item_points: 2, sort_by: 1 };
const photo: SubmissionWithRefs = {
  submission_id: "pic", revision: "1", fk_team_id: "red", fk_item_id: "leaf", fk_player_id: "ada",
  kind: "photo", media_path: "red/pic", submission_status: STATUS.submitted, fk_last_judge_id: null, rejection_reason: null,
  created_at: "2026-12-20T00:00:00Z", last_modified: null, teams: { team_name: "Red" }, players: null,
};
const video: SubmissionWithRefs = { ...photo, submission_id: "clip", kind: "video", media_path: "red/clip" };

function render(...submissions: SubmissionWithRefs[]) {
  const entries = submissions.map(submission => ({ submission, item }));
  return renderToStaticMarkup(<Highlights entries={entries} onClose={() => {}} />);
}

it("presents just the first highlight with team, clue and position", () => {
  const html = render(photo, video);
  expect(html).toContain(`src="${mediaUrl(photo)}"`);
  expect(html).not.toContain("<video");
  expect(html).toContain("Red");
  expect(html).toContain(" · Maple leaf");
  expect(html).toContain("1 of 2");
  expect(html.match(/<button[^>]*>[^<]+/g)?.map(button => button.split(">")[1]))
    .toEqual(["Close", "Previous", "Next"]);
});

it("leaves inline video playback to the judge", () => {
  const html = render(video);
  expect(html).toContain(`src="${mediaUrl(video)}"`);
  expect(html).toMatch(/<video[^>]*controls[^>]*playsinline/i);
  expect(html).not.toMatch(/autoplay/i);
});

it("keeps an open viewer dismissible when the last favorite disappears", () => {
  const toolbar = <GalleryToolbar filters={{ ...defaultGalleryFilters, view: "Favorites" }}
    setFilters={() => {}} teams={[]} visible={[]} warning="" />;
  expect(renderToStaticMarkup(toolbar)).not.toMatch(/Show highlights|No highlights yet/);

  vi.mocked(useState).mockReturnValueOnce([true, vi.fn()]);
  const html = renderToStaticMarkup(toolbar);
  expect(html).toContain("No highlights yet");
  expect(html).toMatch(/<button [^>]*>Close</);
  expect(html.match(/disabled/g)).toHaveLength(2);
});
