import { createRoot } from "react-dom/client";
import { BoardPage } from "./BoardPage";
import type { BoardHandle } from "./BoardPage";
import { createBoardApi } from "./api";
import { BOARD_CSS } from "./styles";

export type MountOptions = {
  api: string;
  boardId: string;
  author: string;
  onReady?: (handle: BoardHandle) => void;
};

let stylesInstalled = false;

function installStyles(): void {
  if (stylesInstalled) {
    return;
  }
  const style = document.createElement("style");
  style.textContent = BOARD_CSS;
  document.head.append(style);
  stylesInstalled = true;
}

export function mountBoard(root: HTMLElement, options: MountOptions): () => void {
  installStyles();
  const api = createBoardApi(options.api, options.boardId, options.author);
  const reactRoot = createRoot(root);
  reactRoot.render(<BoardPage api={api} onReady={options.onReady} />);
  return () => reactRoot.unmount();
}
