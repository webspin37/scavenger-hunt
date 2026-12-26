import { renderToStaticMarkup } from "react-dom/server";
import { expect, it, vi } from "vitest";
import { ITEM_TYPE } from "../types";
import type { PlayerHunt, UploadDraft } from "../use-hunt";
import { LeaveDialog } from "./GameDialogs";
import { PlayerApp } from "./PlayerApp";
import { defaultFilters, useHuntFilters } from "./useHuntFilters";

vi.mock(import("./useHuntFilters"), async original => ({ ...await original(), useHuntFilters: vi.fn() }));

it("offers recovery even when the clue is filtered out", () => {
  const html = renderUploads({});
  expect(html).toContain("No matching clues");
  expect(html).toContain("Photo for “Leaf”");
  expect(html).toContain("Check your connection.");
  expect(html).toContain("up to 24 hours");
  expect(html).toContain(">Retry</button>");
  expect(html).toContain(">Save to device</button>");
  expect(html).toContain(">Discard</button>");
});

it("identifies captures for the same clue by file, size and local time", () => {
  const html = renderUploads({}, true, { file: new File(["second"], "leaf2.jpg"), createdAt: 2000 });
  expect(html).toContain(`leaf.jpg · 5 bytes · ${new Date(1000).toLocaleTimeString()}`);
  expect(html).toContain(`leaf2.jpg · 6 bytes · ${new Date(2000).toLocaleTimeString()}`);
});

it.each([false, true])("hides normal work while saving (durable: %s)", durable => {
  expect(renderUploads({ durable, saving: true, message: "" })).not.toContain("Unsent");
});

it("warns when the browser couldn’t save a video", () => {
  const html = renderUploads({ kind: "video", durable: false, message: "Storage full.", canRetry: false });
  expect(html).toContain("Video for “Leaf”");
  expect(html).toContain("Storage full.");
  expect(html).toContain("before you refresh or leave");
  expect(html).not.toContain("24 hours");
  expect(html).toContain(">Save to device</button>");
  expect(html).toMatch(/<button(?![^>]*disabled)[^>]*>Discard/);
});

it("keeps save and discard available when submissions close", () => {
  const html = renderUploads({}, false);
  expect(html).not.toContain(">Retry</button>");
  expect(html).toContain(">Save to device</button>");
  expect(html).toContain(">Discard</button>");
});

it("respects a blocked retry during the hunt", () => {
  expect(renderUploads({ canRetry: false })).not.toContain(">Retry</button>");
});

it("warns before logout only when there are unsent files", () => {
  const props = { title: "Leave?", leave: vi.fn(), onClose: vi.fn(), onError: vi.fn() };
  expect(renderToStaticMarkup(<LeaveDialog {...props} hasUnsent />)).toContain("before you log out");
  expect(renderToStaticMarkup(<LeaveDialog {...props} />)).not.toContain("before you log out");
});

function renderUploads(changes: Partial<UploadDraft>, open = true, second?: Partial<UploadDraft>) {
  vi.mocked(useHuntFilters).mockReturnValue({ filters: { ...defaultFilters, search: "bird" }, setFilters: vi.fn() });
  const row: UploadDraft = {
    id: "a", itemId: "leaf", kind: "photo", file: new File(["first"], "leaf.jpg"), createdAt: 1000,
    durable: true, message: "Check your connection.", canRetry: true, saving: false, ...changes,
  };
  const items = [{ item_id: "leaf", item_name: "Leaf", item_type: ITEM_TYPE.any, item_points: 1, sort_by: 1 }];
  const drafts = { rows: [row], retry: vi.fn(), discard: vi.fn() };
  if (second) drafts.rows.push({ ...row, id: "b", ...second });
  const action = async () => null;
  const hunt: PlayerHunt = {
    role: "player", items,
    player: { player_id: "ada", player_name: "Ada", fk_team_id: "red", teams: null },
    clock: {
      ready: true, error: "", strategyMinutes: 5, activeMinutes: 120, graceMinutes: 5,
      started: true, phase: open ? "active" : "closed", open, paused: false, progressRemaining: 0,
      timeLabel: "", background: null, text: null,
    },
    submissions: { drafts, rows: [], busy: {}, uploadPhoto: action, uploadVideo: action, checkOff: action, remove: action },
  };
  return renderToStaticMarkup(<PlayerApp hunt={hunt} error="" leave={action} />);
}
