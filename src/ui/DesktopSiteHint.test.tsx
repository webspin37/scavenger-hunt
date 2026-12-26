import { renderToStaticMarkup } from "react-dom/server";
import { afterEach, expect, it, vi } from "vitest";
import { DesktopSiteHint } from "./DesktopSiteHint";

afterEach(() => vi.unstubAllGlobals());

function renderHint(width: number, height: number, innerWidth: number, maxTouchPoints = 5) {
  vi.stubGlobal("window", {
    screen: { width, height },
    innerWidth,
    navigator: { maxTouchPoints },
    get sessionStorage() { throw new Error("Storage blocked"); },
  });
  return renderToStaticMarkup(<DesktopSiteHint />);
}

it("offers a dismissible hint on a phone with a desktop viewport even when storage is blocked", () => {
  const html = renderHint(390, 844, 980);
  expect(html).toContain("Using a phone?");
  expect(html).toContain("Desktop site");
  expect(html).toContain('<button type="button">Dismiss</button>');
  expect(renderHint(844, 390, 980)).toContain("Desktop site");
});

it("skips normal phone layouts in either orientation", () => {
  expect(renderHint(430, 932, 430)).toBe("");
  expect(renderHint(932, 430, 932)).toBe("");
});

it("skips tablets, touch laptops and screens without touch", () => {
  expect(renderHint(768, 1024, 980)).toBe("");
  expect(renderHint(1366, 768, 1366)).toBe("");
  expect(renderHint(390, 844, 980, 0)).toBe("");
});

it("honors a previous dismissal in the tab", () => {
  vi.stubGlobal("window", {
    screen: { width: 390, height: 844 },
    innerWidth: 980,
    navigator: { maxTouchPoints: 5 },
    sessionStorage: { getItem: () => "1" },
  });
  expect(renderToStaticMarkup(<DesktopSiteHint />)).toBe("");
});
