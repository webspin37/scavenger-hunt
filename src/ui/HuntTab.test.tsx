import { renderToStaticMarkup } from "react-dom/server";
import { expect, it, vi } from "vitest";
import { ITEM_TYPE, STATUS, type SubmissionWithRefs } from "../types";
import { HuntTab } from "./HuntTab";
import { defaultFilters, useHuntFilters } from "./useHuntFilters";

vi.mock(import("./useHuntFilters"), async (original) => ({
  ...await original(),
  useHuntFilters: vi.fn(),
}));

it("starts with the toolbar and sorts matching clues", () => {
  const html = renderHunt({ search: "bird", sort: "highest" });
  expect(html).toMatch(/^<div class="hunt-toolbar">/);
  expect(html).not.toContain("Leaf");
  expect(html).not.toContain("Stone");
  expect(html).toMatch(/Uploading photo for Bluebird.*Add photo for Blackbird/);
});

it("hides only this team's completed clues", () => {
  const html = renderHunt({ hideCompleted: true });
  expect(html).not.toContain("Leaf");
  expect(html).not.toContain("Stone");
  expect(html).toContain("Blackbird");
  expect(html).toContain("Acorn");
});

it("marks Found as complete immediately and keeps it complete after the cutoff", () => {
  const open = renderHunt({ search: "Stone" });
  expect(open).toContain('class="item done"');
  expect(open).toContain("3 points · IRL · by Ada · Found");
  expect(open).toContain("Clear found for Stone");
  const closed = renderHunt({ search: "Stone" }, false);
  expect(closed).toContain('class="item done"');
  expect(closed).toContain('class="item-status is-ok"');
  expect(closed).toContain("Stone: Found");
  expect(closed).not.toContain("Clear found for Stone");
});

it("explains how to retry a rejected IRL checkoff only while the hunt is open", () => {
  const open = renderHunt({ search: "Acorn" });
  expect(open).not.toContain('class="item done"');
  expect(open).toContain("Rejected: Bring back the whole acorn.");
  expect(open).toContain("Clear the checkmark");
  expect(open).toContain("Clear found for Acorn");
  const closed = renderHunt({ search: "Acorn" }, false);
  expect(closed).toContain("Acorn: Rejected");
  expect(closed).toContain("Reason: Bring back the whole acorn.");
  expect(closed).toContain('class="item-status is-bad"');
  expect(closed).not.toContain("Clear the checkmark");
  expect(closed).not.toContain("Clear found for Acorn");
});

it("shows one tip for visible video options while uploads are open", () => {
  const html = renderHunt({});
  expect(html.match(/Keep videos to less than 30 seconds\./g)).toHaveLength(1);
  expect(html.match(/aria-describedby="hunt-video-tip"/g)).toHaveLength(2);
  expect(renderHunt({ types: [ITEM_TYPE.video] })).toContain("30 seconds");
  expect(renderHunt({ types: [ITEM_TYPE.photo] })).toContain("30 seconds");
  expect(renderHunt({ types: [ITEM_TYPE.photo], hideCompleted: true })).not.toContain("30 seconds");
  expect(renderHunt({}, false)).not.toContain("30 seconds");
});

it("pins only this team's rejections before and after cutoff", () => {
  for (const open of [true, false]) {
    const html = renderHunt({ search: "Bluebird", types: [ITEM_TYPE.photo], hideCompleted: true }, open);
    expect(html).toMatch(/class="name">Acorn.*class="name">Bluebird/);
    expect(html).not.toContain("Dance");
    expect(html).not.toContain("Blue team only");
  }
});

it("offers a reset when no clues match and no rejections remain", () => {
  const html = renderHunt({ search: "missing" }, true, STATUS.submitted);
  expect(html).toContain("No matching clues");
  expect(html).toContain(">Reset</button>");
  expect(html).not.toContain('class="item-actions"');
});

function renderHunt(options: Partial<typeof defaultFilters>, photosOpen = true,
  acornStatus: SubmissionWithRefs["submission_status"] = STATUS.rejected) {
  vi.mocked(useHuntFilters).mockReturnValue({
    filters: { ...defaultFilters, ...options },
    setFilters: vi.fn(),
  });
  const checked: SubmissionWithRefs = {
    submission_id: "sub", revision: "r1", fk_team_id: "red", fk_item_id: "leaf", fk_player_id: "ada",
    kind: "checkoff", media_path: null, submission_status: STATUS.submitted, fk_last_judge_id: null,
    rejection_reason: null,
    created_at: "2026-12-20T00:00:00Z", last_modified: null, teams: null, players: null,
  };
  return renderToStaticMarkup(
    <HuntTab
      items={[
        { item_id: "leaf", item_name: "Leaf", item_type: ITEM_TYPE.any, item_points: 5, sort_by: 1 },
        { item_id: "stone", item_name: "Stone", item_type: ITEM_TYPE.irl, item_points: 3, sort_by: 2 },
        { item_id: "acorn", item_name: "Acorn", item_type: ITEM_TYPE.irl, item_points: 2, sort_by: 3 },
        { item_id: "black", item_name: "Blackbird", item_type: ITEM_TYPE.photo, item_points: 1, sort_by: 3 },
        { item_id: "blue", item_name: "Bluebird", item_type: ITEM_TYPE.photo, item_points: 2, sort_by: 4 },
        { item_id: "dance", item_name: "Dance", item_type: ITEM_TYPE.video, item_points: 2, sort_by: 5 },
      ]}
      me={{ player_id: "ada", player_name: "Ada", fk_team_id: "red", teams: null }}
      submissions={{ rows: [
        checked, { ...checked, fk_item_id: "stone" },
        { ...checked, fk_item_id: "acorn", submission_status: acornStatus, rejection_reason: "Bring back the whole acorn." },
        { ...checked, fk_team_id: "blue", fk_item_id: "dance", kind: "video", submission_status: STATUS.rejected,
          rejection_reason: "Blue team only" },
        { ...checked, fk_team_id: "blue", fk_item_id: "black", kind: "photo" },
      ], busy: { blue: "photo" } }}
      photosOpen={photosOpen}
      actions={{ onFile() {}, onVideo() {}, onToggleCheckOff() {}, onDelete() {} }}
    />,
  );
}
