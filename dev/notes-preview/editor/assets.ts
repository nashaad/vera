// File drops and pastes. The editor never decides where bytes land: it
// hands them to the host and inserts whatever markdown comes back.

import { EditorView, ViewPlugin, type PluginValue } from "@codemirror/view";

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

async function insert(view: EditorView, host: AssetHost, files: File[]) {
  for (const file of files) {
    const markdown = await host.store(await read(file));
    if (!markdown) continue;
    const at = view.state.selection.main;
    view.dispatch({
      changes: { from: at.from, to: at.to, insert: markdown },
      selection: { anchor: at.from + markdown.length },
    });
  }
  view.focus();
}

export function assetDropHandler(host: AssetHost) {
  // Listeners go on view.dom, not the content element. domEventHandlers
  // binds to the content, which is only as tall as the text: a file
  // dropped in the empty space under a short post lands on the scroller
  // and would otherwise be ignored.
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
    view.dom.addEventListener("drop", onDrop);
    view.dom.addEventListener("dragover", onDragOver);
    return {
      destroy() {
        view.dom.removeEventListener("drop", onDrop);
        view.dom.removeEventListener("dragover", onDragOver);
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
