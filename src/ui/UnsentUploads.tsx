import type { Item } from "../types";
import type { PlayerSubmissions, UploadDraft } from "../use-hunt";

type Props = {
  drafts: NonNullable<PlayerSubmissions["drafts"]>;
  items: Item[];
  open: boolean;
  setToast: (message: string) => void;
};

export function UnsentUploads(props: Props) {
  const rows = props.drafts.rows.filter(row => !row.saving || row.message);
  if (!rows.length) return null;
  return (
    <details className="unsent" open>
      <summary aria-live="polite">Unsent ({rows.length})
        {rows.some(row => !row.durable) && " · Save before you leave!"}
      </summary>
      {rows.map(row => <UnsentUpload key={row.id} {...props} row={row} />)}
    </details>
  );
}

function UnsentUpload({ drafts, items, open, setToast, row }: Props & { row: UploadDraft }) {
  const { id, itemId, kind, file, durable, message, saving, canRetry } = row;
  const clue = items.find(item => item.item_id === itemId)?.item_name ?? "Unknown clue";
  const label = `${kind === "photo" ? "Photo" : "Video"} for “${clue}”`;
  const time = new Date(row.createdAt).toLocaleTimeString();
  const details = `${file.name} · ${file.size.toLocaleString()} bytes · ${time}`;

  async function retry() {
    try {
      const error = await drafts.retry(id);
      setToast(error ?? `${label} sent`);
    } catch {
      setToast(`Couldn’t send that ${kind}. Try again.`);
    }
  }

  async function discard() {
    if (!window.confirm(`Discard the unsent ${kind} for “${clue}”?\n${details}\nYou can’t undo this.`)) return;
    try {
      await drafts.discard(id);
    } catch {
      setToast(`Couldn’t discard that ${kind}. Try again.`);
    }
  }

  return (
    <article>
      <strong className="name">{label}</strong>
      <p className="note">{details}</p>
      <p>{saving ? "Sending…" : message}</p>
      {durable ? (
        <p className="note">This browser may keep a copy for up to 24 hours.</p>
      ) : (
        <p className="bad">Only on this page! Save it to your device before you refresh or leave.</p>
      )}
      <div className="item-actions">
        {canRetry && open && <button type="button" className="sm" disabled={saving} onClick={retry}>Retry</button>}
        <button type="button" className="sm alt" onClick={() => download(file)}>Save to device</button>
        <button type="button" className="link" disabled={saving} onClick={discard}>Discard</button>
      </div>
    </article>
  );
}

function download(file: File) {
  const link = document.createElement("a");
  const url = URL.createObjectURL(file);
  link.href = url;
  link.download = file.name;
  window.setTimeout(() => URL.revokeObjectURL(url), 60_000);
  link.click();
}
