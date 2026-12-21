import { mountBoard } from "./mount";

export { mountBoard };

const root = document.getElementById("board-root");
if (root) {
  mountBoard(root, {
    api: root.dataset.api ?? "/api",
    boardId: root.dataset.boardId ?? "",
    author: root.dataset.author ?? "person",
    onReady: (handle) => {
      Object.assign(window, { board: handle });
    },
  });
}
