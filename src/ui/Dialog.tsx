import { useLayoutEffect, useRef, type ReactNode } from "react";

export function Dialog({
  title,
  titleId = "confirm-title",
  cardClassName,
  onClose,
  children,
  actions,
}: {
  title: string;
  titleId?: string;
  cardClassName?: string;
  onClose: () => void;
  children?: ReactNode;
  actions?: ReactNode;
}) {
  const cardRef = useRef<HTMLDivElement>(null);

  useLayoutEffect(() => {
    const opener = document.activeElement;
    const card = cardRef.current!;
    const initial = card.querySelector<HTMLElement>("[data-initial-focus]")
      ?? card.querySelector<HTMLButtonElement>(".confirm-actions button:enabled")
      ?? card;
    initial.focus({ preventScroll: true });
    return () => {
      if (opener instanceof HTMLElement && opener.isConnected) opener.focus();
    };
  }, []);

  useLayoutEffect(() => {
    const onKey = (e: KeyboardEvent) => {
      if (e.key === "Escape") onClose();
      if (e.key !== "Tab") return;

      const card = cardRef.current!;
      const stops = tabStops(card);
      const first = stops.at(0) ?? card;
      const last = stops.at(-1) ?? card;
      const active = document.activeElement;
      if (!card.contains(active) || active === card || active === (e.shiftKey ? first : last)) {
        e.preventDefault();
        (e.shiftKey ? last : first).focus();
      }
    };
    document.addEventListener("keydown", onKey);
    return () => document.removeEventListener("keydown", onKey);
  }, [onClose]);

  return (
    <div className="confirm" role="presentation" onClick={onClose}>
      <div
        ref={cardRef}
        tabIndex={-1}
        className={"confirm-card" + (cardClassName ? ` ${cardClassName}` : "")}
        role="dialog"
        aria-modal="true"
        aria-labelledby={titleId}
        onClick={(e) => e.stopPropagation()}
      >
        <h2 id={titleId}>{title}</h2>
        {children}
        {actions && <div className="confirm-actions">{actions}</div>}
      </div>
    </div>
  );
}

function tabStops(card: HTMLElement) {
  const controls = card.querySelectorAll<HTMLElement>("button, input, select, textarea, a[href], [tabindex]");
  return Array.from(controls).filter(el =>
    el.tabIndex >= 0 && !el.matches(":disabled") && el.getClientRects().length > 0
  );
}
