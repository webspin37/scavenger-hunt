import { useState, type RefObject } from "react";
import { VIDEO_MIME_TYPES } from "../use-hunt";
import {
  anySelectionWouldOverwrite,
  type Item,
  type SubmissionWithRefs,
} from "../types";
import type { submissionActions } from "./submissionActions";

const VIDEO_ACCEPT = VIDEO_MIME_TYPES.join(",");

type FileKind = "photo" | "video";
type Source = "camera" | "existing";
type Choice = {
  kind: FileKind;
  overwrite: boolean;
  open: (source: Source) => void;
} | {
  kind: "checkoff";
  submission?: SubmissionWithRefs;
};

export function useSubmissionChoice(
  item: Item,
  submission: SubmissionWithRefs | undefined,
  actions: ReturnType<typeof submissionActions>,
  picker: RefObject<HTMLInputElement | null>,
) {
  const [pending, setPending] = useState<Choice | null>(null);

  function chooseCheckoff() {
    if (anySelectionWouldOverwrite(item.item_type, submission, "checkoff")) {
      setPending({ kind: "checkoff", submission });
    } else {
      actions.onToggleCheckOff(item, submission);
    }
  }

  function chooseFile(kind: FileKind) {
    const input = picker.current;
    if (!input || input.onchange) return;
    setPending({
      kind,
      overwrite: anySelectionWouldOverwrite(item.item_type, submission, kind),
      open: (source) => openPicker(input, kind, source),
    });
  }

  function confirm() {
    if (pending?.kind !== "checkoff") return;
    setPending(null);
    actions.onToggleCheckOff(item, pending.submission);
  }

  function openPicker(input: HTMLInputElement, kind: FileKind, source: Source) {
    setPending(null);
    // Keep the first gesture's upload bound until the chooser finishes.
    if (picker.current !== input || input.onchange) return;
    const expectedRevision = submission?.revision;
    const send = kind === "photo" ? actions.onFile : actions.onVideo;
    const reset = () => {
      input.onchange = input.oncancel = null;
      input.value = "";
    };
    if (source === "camera") {
      input.accept = kind === "photo" ? "image/*" : "video/*";
      input.setAttribute("capture", "environment");
    } else {
      input.accept = kind === "photo" ? "image/*" : VIDEO_ACCEPT;
      input.removeAttribute("capture");
    }
    input.oncancel = reset;
    input.onchange = () => {
      const file = input.files?.[0];
      reset();
      if (file && picker.current === input) send(item, file, expectedRevision);
    };
    input.click();
  }

  return {
    chooseCheckoff,
    chooseFile,
    confirming: pending?.kind === "checkoff",
    media: pending?.kind === "checkoff" ? null : pending,
    confirm,
    cancel: () => setPending(null),
  };
}
