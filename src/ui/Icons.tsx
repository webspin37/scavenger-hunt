import { type ReactNode } from "react";

export function IconCamera() {
  return (
    <IconSvg>
      <path d="M4 8h3l2-2h6l2 2h3v11H4z" />
      <circle cx="12" cy="13" r="3.5" />
    </IconSvg>
  );
}

export function IconVideo() {
  return (
    <IconSvg>
      <rect x="3" y="6" width="12" height="12" rx="2" />
      <path d="M15 10.5 21 7v10l-6-3.5z" />
    </IconSvg>
  );
}

export function IconCheckbox({ checked }: { checked: boolean }) {
  return (
    <IconSvg>
      <rect x="4" y="4" width="16" height="16" rx="3" />
      {checked ? <path d="m8 12 2.8 2.8L16.5 9" /> : null}
    </IconSvg>
  );
}

export function IconTrash() {
  return (
    <IconSvg>
      <path d="M4 7h16" />
      <path d="M9 7V5h6v2" />
      <path d="M7 7v12a2 2 0 0 0 2 2h6a2 2 0 0 0 2-2V7" />
      <path d="M10 11v6M14 11v6" />
    </IconSvg>
  );
}

export function IconSpinner() {
  return (
    <IconSvg>
      <path d="M12 3a9 9 0 1 1-9 9" />
    </IconSvg>
  );
}

export function IconPlay() {
  return (
    <IconSvg>
      <path d="M8 5.5v13l11-6.5z" fill="currentColor" stroke="none" />
    </IconSvg>
  );
}

export function IconPause() {
  return (
    <IconSvg>
      <path d="M8 5h3v14H8zM13 5h3v14h-3z" fill="currentColor" stroke="none" />
    </IconSvg>
  );
}

function IconSvg({ children }: { children: ReactNode }) {
  return (
    <svg
      className="btn-icon"
      width="20"
      height="20"
      viewBox="0 0 24 24"
      fill="none"
      stroke="currentColor"
      strokeWidth="2"
      strokeLinecap="round"
      strokeLinejoin="round"
      aria-hidden="true"
    >
      {children}
    </svg>
  );
}
