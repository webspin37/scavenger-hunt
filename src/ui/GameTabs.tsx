import { useEffect, useState, type ReactNode } from "react";

export function GameTabs<Tab extends string>({ tabs, active, onSelect, error, toast, children }: {
  tabs: readonly Tab[];
  active: Tab;
  onSelect: (tab: Tab) => void;
  error: string;
  toast: string;
  children: ReactNode;
}) {
  return (
    <>
      <nav>
        {tabs.map((tab) => (
          <button
            key={tab}
            className={active === tab ? "on" : ""}
            onClick={() => onSelect(tab)}
          >
            {tab}
          </button>
        ))}
      </nav>
      <main>
        {error && <p className="err">{error}</p>}
        {children}
      </main>
      {toast && <div id="toast">{toast}</div>}
    </>
  );
}

export function useToast() {
  const [toast, setToast] = useState("");
  useEffect(() => {
    if (!toast) return;
    const timer = window.setTimeout(() => setToast(""), 3500);
    return () => window.clearTimeout(timer);
  }, [toast]);
  return { toast, setToast };
}
