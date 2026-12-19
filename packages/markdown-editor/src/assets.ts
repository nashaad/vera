// File drops and pastes. The editor never decides where bytes land: it
// hands them to the host and inserts whatever markdown comes back.

import { EditorView, ViewPlugin, type PluginValue } from "@codemirror/view";
import type { EditorState } from "@codemirror/state";
import { imagePlaceNear, isLiteralText } from "./image-place";

export type DroppedFile = {
  name: string;
  type: string;
  bytes: ArrayBuffer;
};

export type AssetHost = {
  // Store the file and return the markdown to insert at the cursor.
  // Returning null means the host declined it.
  store: (file: DroppedFile) => Promise<string | null>;
  // Turn a stored ref into something an <img> can load.
  resolve?: (ref: string) => string;
};

async function read(file: File): Promise<DroppedFile> {
  return { name: file.name, type: file.type, bytes: await file.arrayBuffer() };
}

// Where the markdown goes: replaces the selection, or sits beside it when
// the text is code. `before` and `after` keep the image apart from its neighbours.
interface Slot {
  from: number;
  to: number;
  before: string;
  after: string;
}

function slotFor(state: EditorState): Slot {
  const { from, to } = state.selection.main;
  if (from === to) return slotAt(state, from);
  if (isLiteralText(state, from, to)) return slotAt(state, to);
  return { from, to, before: "", after: "" };
}

// Inserts at `at` unless an image there would be lost, then beside the span that holds it.
function slotAt(state: EditorState, at: number): Slot {
  const place = imagePlaceNear(state, at);
  if (!place) return { from: at, to: at, before: "", after: "" };
  return { from: place.at, to: place.at, before: place.before, after: place.after };
}

async function insert(view: EditorView, host: AssetHost, files: File[]) {
  for (const file of files) {
    const markdown = await host.store(await read(file));
    if (!markdown) continue;
    // Read after the await: the selection may have moved while the file was stored.
    const slot = slotFor(view.state);
    const text = slot.before + markdown + slot.after;
    view.dispatch({
      changes: { from: slot.from, to: slot.to, insert: text },
      selection: { anchor: slot.from + slot.before.length + markdown.length },
    });
  }
  view.focus();
}

export function assetDropHandler(host: AssetHost) {
  // Listeners go on view.dom, not the content element. domEventHandlers
  // binds to the content, which is only as tall as the text: a file
  // dropped in the empty space under a short post lands on the scroller
  // and would otherwise be ignored. They run in the capture phase because
  // the content's own drop handler types a dropped file's text into the note.
  const dropTarget = ViewPlugin.define((view): PluginValue => {
    const onDrop = (event: DragEvent) => {
      const files = Array.from(event.dataTransfer?.files ?? []);
      if (files.length === 0) return;
      event.preventDefault();
      // Second argument false: snap to the nearest position rather than
      // returning null when the drop is past the end of the text.
      const pos = view.posAtCoords({ x: event.clientX, y: event.clientY }, false);
      view.dispatch({ selection: { anchor: pos } });
      insert(view, host, files);
    };
    const onDragOver = (event: DragEvent) => {
      if (event.dataTransfer?.types.includes("Files")) event.preventDefault();
    };
    view.dom.addEventListener("drop", onDrop, true);
    view.dom.addEventListener("dragover", onDragOver, true);
    return {
      destroy() {
        view.dom.removeEventListener("drop", onDrop, true);
        view.dom.removeEventListener("dragover", onDragOver, true);
      },
    };
  });

  const pasteHandler = EditorView.domEventHandlers({
    paste(event, view) {
      const files = Array.from(event.clipboardData?.files ?? []);
      if (files.length === 0) return false;
      event.preventDefault();
      insert(view, host, files);
      return true;
    },
  });

  return [dropTarget, pasteHandler];
}
