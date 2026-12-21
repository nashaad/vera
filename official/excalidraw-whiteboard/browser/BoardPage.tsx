import { useEffect, useRef, useState } from "react";
import { CaptureUpdateAction, Excalidraw } from "@excalidraw/excalidraw";
import type { ExcalidrawImperativeAPI } from "@excalidraw/excalidraw/types";
import type { BoardElement } from "../core/types";
import { BoardSession } from "../core/session";
import type { BoardApi, ConflictView } from "./api";
import { BoardSync } from "./sync";
import type { SyncHost } from "./sync";
import { choiceLabels, conflictSentence } from "./conflictText";
import type { ShownConflict } from "./conflictText";

const SYNC_DELAY_MS = 150;
const DARK_QUERY = "(prefers-color-scheme: dark)";
const IMAGE_NOTE_MS = 3000;
const UI_OPTIONS = { tools: { image: false } };

export type BoardHandle = {
  elements(): BoardElement[];
  appState(): ReturnType<ExcalidrawImperativeAPI["getAppState"]>;
  rev(): number;
};

type Props = { api: BoardApi; onReady?: (handle: BoardHandle) => void };

function useSystemTheme(): "light" | "dark" {
  const [theme, setTheme] = useState<"light" | "dark">(() => (matchMedia(DARK_QUERY).matches ? "dark" : "light"));
  useEffect(() => {
    const query = matchMedia(DARK_QUERY);
    const listen = () => setTheme(query.matches ? "dark" : "light");
    query.addEventListener("change", listen);
    return () => query.removeEventListener("change", listen);
  }, []);
  return theme;
}

export function BoardPage({ api, onReady }: Props) {
  const [excalidraw, setExcalidraw] = useState<ExcalidrawImperativeAPI | null>(null);
  const [conflicts, setConflicts] = useState<ShownConflict[]>([]);
  const [saved, setSaved] = useState(true);
  const syncRef = useRef<BoardSync | null>(null);
  const scheduleRef = useRef<(() => void) | null>(null);
  const theme = useSystemTheme();
  const [imageRefused, setImageRefused] = useState(false);
  useRefusedImages(setImageRefused);

  useEffect(() => {
    if (!excalidraw) {
      return;
    }
    const editor = excalidraw;
    let disposed = false;
    let changeTimer: ReturnType<typeof setTimeout> | undefined;
    let source: EventSource | undefined;

    const host: SyncHost = {
      readScene: () => [...editor.getSceneElementsIncludingDeleted()],
      busyIds: () => busyIdsOf(editor),
      pointerDown: () => editor.getAppState().cursorButton === "down",
      applyScene: (elements) => editor.updateScene({ elements, captureUpdate: CaptureUpdateAction.NEVER }),
      showConflicts: (list, ownIds) => setConflicts(list.map((conflict) => shown(conflict, ownIds))),
      showSaveState: setSaved,
    };

    async function start() {
      const board = await api.board();
      if (disposed) {
        return;
      }
      const session = new BoardSession({ rev: board.rev, elements: board.elements });
      const sync = new BoardSync(session, api, host, board.conflicts);
      syncRef.current = sync;
      editor.updateScene({ elements: board.elements, captureUpdate: CaptureUpdateAction.NEVER });
      scheduleRef.current = () => {
        clearTimeout(changeTimer);
        changeTimer = setTimeout(() => sync.request(), SYNC_DELAY_MS);
      };
      source = openEvents(api, sync);
      onReady?.({
        elements: () => [...editor.getSceneElementsIncludingDeleted()],
        appState: () => editor.getAppState(),
        rev: () => session.rev,
      });
    }

    start().catch((error: unknown) => console.error("board did not load", error));
    return () => {
      disposed = true;
      clearTimeout(changeTimer);
      source?.close();
      scheduleRef.current = null;
      syncRef.current = null;
    };
  }, [excalidraw, api, onReady]);

  function choose(conflict: ShownConflict, choice: "mine" | "kept") {
    setConflicts((current) => current.filter((item) => item.id !== conflict.id));
    api
      .resolve(conflict.id, choice)
      .then(() => syncRef.current?.pullSoon())
      .catch((error: unknown) => console.error("could not resolve", error));
  }

  return (
    <div className="board-frame">
      <Excalidraw
        excalidrawAPI={setExcalidraw}
        onChange={() => scheduleRef.current?.()}
        theme={theme}
        UIOptions={UI_OPTIONS}
      />
      <div className="board-notices">
        {conflicts.map((conflict) => (
          <div className="board-notice" key={conflict.id} role="alert">
            <span>{conflictSentence(conflict)}</span>
            <button type="button" onClick={() => choose(conflict, "mine")}>
              {choiceLabels(conflict)[0]}
            </button>
            <button type="button" onClick={() => choose(conflict, "kept")}>
              {choiceLabels(conflict)[1]}
            </button>
          </div>
        ))}
      </div>
      {imageRefused ? <p className="board-status">Images are not supported yet.</p> : null}
      {saved ? null : <p className="board-status board-status-retry">Not saved, retrying</p>}
    </div>
  );
}

// The store keeps no image files yet, so pasted and dropped images are stopped
// before Excalidraw sees them.
function useRefusedImages(setRefused: (refused: boolean) => void): void {
  useEffect(() => {
    let timer: ReturnType<typeof setTimeout> | undefined;
    const refuse = (event: Event) => {
      if (!carriesImage(event)) {
        return;
      }
      event.preventDefault();
      event.stopImmediatePropagation();
      setRefused(true);
      clearTimeout(timer);
      timer = setTimeout(() => setRefused(false), IMAGE_NOTE_MS);
    };
    document.addEventListener("paste", refuse, true);
    document.addEventListener("drop", refuse, true);
    return () => {
      clearTimeout(timer);
      document.removeEventListener("paste", refuse, true);
      document.removeEventListener("drop", refuse, true);
    };
  }, [setRefused]);
}

function carriesImage(event: Event): boolean {
  const data = event instanceof ClipboardEvent ? event.clipboardData : event instanceof DragEvent ? event.dataTransfer : null;
  if (!data) {
    return false;
  }
  const items = Array.from(data.items ?? []);
  return items.some((item) => item.type.startsWith("image/")) || Array.from(data.files ?? []).some((file) => file.type.startsWith("image/"));
}

function busyIdsOf(excalidraw: ExcalidrawImperativeAPI): Set<string> {
  const state = excalidraw.getAppState();
  const ids = [state.editingTextElement?.id, state.newElement?.id];
  return new Set(ids.filter((id): id is string => id !== undefined));
}

function shown(conflict: ConflictView, ownIds: ReadonlySet<number>): ShownConflict {
  return { ...conflict, own: ownIds.has(conflict.id) };
}

function openEvents(api: BoardApi, sync: BoardSync): EventSource {
  const source = new EventSource(api.eventsUrl());
  let connectedBefore = false;
  source.onopen = () => {
    if (connectedBefore) {
      sync.pullSoon();
    }
    connectedBefore = true;
  };
  source.onmessage = (event: MessageEvent<string>) => {
    const message = JSON.parse(event.data) as { rev: number };
    sync.announce(message.rev);
  };
  return source;
}
