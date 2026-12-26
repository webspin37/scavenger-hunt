import { useEffect, useState } from "react";

const dismissalKey = "hunt:desktop-site-hint-dismissed";

function looksLikeDesktopSite() {
  if (typeof window === "undefined" || !window.navigator.maxTouchPoints) return false;
  const { innerWidth, screen } = window;
  const shortSide = Math.min(screen.width, screen.height);
  return shortSide > 0 && shortSide <= 500 && innerWidth >= 900 && innerWidth > screen.width * 1.05;
}

function wasDismissed() {
  try {
    return window.sessionStorage.getItem(dismissalKey) === "1";
  } catch {
    return false;
  }
}

export function DesktopSiteHint() {
  const [dismissed, setDismissed] = useState(wasDismissed);
  const [visible, setVisible] = useState(looksLikeDesktopSite);

  useEffect(() => {
    if (dismissed) return;
    const update = () => setVisible(looksLikeDesktopSite());
    window.addEventListener("resize", update);
    return () => window.removeEventListener("resize", update);
  }, [dismissed]);

  if (dismissed || !visible) return null;

  function dismiss() {
    setDismissed(true);
    try {
      window.sessionStorage.setItem(dismissalKey, "1");
    } catch {
      return;
    }
  }

  return (
    <aside className="desktop-site-hint">
      <p><strong>Using a phone?</strong> Open your browser menu and turn off <strong>Desktop site</strong> to make the page easier to read.</p>
      <button type="button" onClick={dismiss}>Dismiss</button>
    </aside>
  );
}
