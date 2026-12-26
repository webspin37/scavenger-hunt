import { renderToStaticMarkup } from "react-dom/server";
import { expect, it, vi } from "vitest";
import type { HuntClockState } from "../use-hunt";
import { RulesDialog } from "./GameDialogs";

it("labels the rules dialog and shows the configured hunt time", () => {
  const clock: HuntClockState = {
    ready: true, error: "", strategyMinutes: 5, activeMinutes: 47,
    graceMinutes: 10, phase: "waiting", started: false, paused: false,
    open: false, progressRemaining: 0, timeLabel: "",
    background: null, text: null,
  };
  const html = renderToStaticMarkup(
    <RulesDialog clock={clock} onClose={vi.fn()} />,
  );

  expect(html).toContain('aria-labelledby="rules-title"');
  expect(html).toContain('<h2 id="rules-title">Scavenger Hunt Rules</h2>');
  expect(html).toContain('aria-label="Close rules"');
  expect(html).toContain("47 min");
  expect(html).toContain("Final handoff: 10 min.");
  expect(html).toContain("The judges MUST have your IRL items in their possession by the end of this time.");
  expect(html).toContain("Mark it “Found” and bring it back to the judges.");
  expect(html).toContain("gets the points as soon as");
  expect(html).toContain("If the judges reject it, you lose those points.");
  expect(html).toMatch(/Photos and videos.*less than 30 seconds.*Riddles/);
});
