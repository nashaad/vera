import { useEffect, useRef, useState } from "react";
import { CaptureUpdateAction, Excalidraw } from "@excalidraw/excalidraw";
import type { ExcalidrawImperativeAPI } from "@excalidraw/excalidraw/types";
import type { BoardElement } from "../core/types";
import { BoardSession } from "../core/session";
import { BoardGoneError } from "./api";
import type { BoardApi, ConflictView } from "./api";
import { DARK_QUERY, readScheme, watchScheme } from "./scheme";
import type { Scheme } from "./scheme";
import { BoardSync } from "./sync";
import type { SyncHost } from "./sync";
import { choiceLabels, conflictSentence } from "./conflictText";
import type { ShownConflict } from "./conflictText";

const SYNC_DELAY_MS = 150;
const IMAGE_NOTE_MS = 3000;
const UNTITLED_DRAWING = "Untitled drawing";
const UI_OPTIONS = { tools: { image: false } };

export type BoardHandle = {
  elements(): BoardElement[];
  appState(): ReturnType<ExcalidrawImperativeAPI["getAppState"]>;
  rev(): number;
};

type Props = { api: BoardApi; onReady?: (handle: BoardHandle) => void };

function useBoardTheme(): Scheme {
  const [theme, setTheme] = useState<Scheme>(() => readScheme(document.documentElement, matchMedia(DARK_QUERY).matches));
  useEffect(() => watchScheme(document.documentElement, setTheme), []);
  return theme;
}

export function BoardPage({ api, onReady }: Props) {
  const [excalidraw, setExcalidraw] = useState<ExcalidrawImperativeAPI | null>(null);
  const [conflicts, setConflicts] = useState<ShownConflict[]>([]);
  const [saved, setSaved] = useState(true);
  const [gone, setGone] = useState(false);
  const [title, setTitle] = useState<string | null>(null);
  useDocumentTitle(title, gone);
  const syncRef = useRef<BoardSync | null>(null);
  const scheduleRef = useRef<(() => void) | null>(null);
  const theme = useBoardTheme();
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
      showGone: () => setGone(true),
    };

    async function start() {
      const board = await api.board();
      if (disposed) {
        return;
      }
      setTitle(board.title.trim() === "" ? UNTITLED_DRAWING : board.title);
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

    start().catch((error: unknown) => {
      if (error instanceof BoardGoneError) {
        setGone(true);
        return;
      }
      console.error("board did not load", error);
    });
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
        viewModeEnabled={gone}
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
        {imageRefused ? <p className="board-status">Images are not supported yet.</p> : null}
        {gone ? <p className="board-status" role="status">This drawing was deleted.</p> : null}
        {saved || gone ? null : <p className="board-status board-status-retry">Not saved, retrying</p>}
      </div>
    </div>
  );
}

// Restores the previous title on unmount, so a page that replaces this one keeps its own name.
function useDocumentTitle(title: string | null, deleted: boolean): void {
  useEffect(() => {
    if (title === null) {
      return;
    }
    const previous = document.title;
    document.title = deleted ? `${title} (deleted)` : title;
    return () => {
      document.title = previous;
    };
  }, [title, deleted]);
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
    const message = JSON.parse(event.data) as { rev?: number; gone?: boolean };
    if (message.gone === true) {
      source.close();
      sync.markGone();
      return;
    }
    if (typeof message.rev === "number") {
      sync.announce(message.rev);
    }
  };
  return source;
}
