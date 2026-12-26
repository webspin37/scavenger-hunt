import { renderToStaticMarkup } from "react-dom/server";
import { expect, it } from "vitest";
import type { HuntClockState } from "../use-hunt";
import { HuntClockBanner } from "./HuntClock";

const clock: HuntClockState = {
  ready: true,
  error: "",
  strategyMinutes: 5,
  activeMinutes: 60,
  graceMinutes: 10,
  phase: "active",
  started: true,
  paused: false,
  open: true,
  progressRemaining: 0.5,
  timeLabel: "27:30",
  background: "green",
  text: "white",
};

it("leaves no banner space during play without timing controls", () => {
  expect(renderToStaticMarkup(<HuntClockBanner clock={clock} />)).toBe("");
});

it("keeps the waiting notice on join without the timing row", () => {
  const html = renderToStaticMarkup(
    <HuntClockBanner clock={{ ...clock, phase: "waiting", started: false, open: false }} />,
  );
  expect(html).toContain("Waiting for judge to start the hunt");
  expect(html).not.toContain("timing-summary");
});

it("keeps the pause notice for players without the timing row", () => {
  const html = renderToStaticMarkup(<HuntClockBanner clock={{ ...clock, paused: true, open: false }} />);
  expect(html).toContain("The hunt is temporarily paused");
  expect(html).not.toContain("timing-summary");
});

it("keeps clock load errors visible without timing controls", () => {
  const html = renderToStaticMarkup(<HuntClockBanner clock={{ ...clock, ready: false, error: "Clock unavailable" }} />);
  expect(html).toContain("Clock unavailable");
});
