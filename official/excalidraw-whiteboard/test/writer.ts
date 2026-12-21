import { openBoardStore } from "../store";

const [path, boardId, author] = Bun.argv.slice(2);
const store = openBoardStore(path);
for (let count = 0; count < 200; count += 1) {
  const rev = store.read(boardId).rev;
  store.patch(boardId, { baseRev: rev, author, ops: [{ op: "add", element: { type: "box", x: count * 10, y: 0 } }] });
}
store.close();
