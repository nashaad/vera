import excalidrawCss from "@excalidraw/excalidraw/index.css" with { type: "text" };

const LAYOUT_CSS = `
.board-frame { position: relative; height: 100%; width: 100%; }
.board-notices {
  position: absolute; left: 50%; bottom: 16px; transform: translateX(-50%);
  display: flex; flex-direction: column; gap: 8px; align-items: center;
  z-index: 10; pointer-events: none;
}
.board-notice {
  pointer-events: auto; display: flex; gap: 12px; align-items: center;
  max-width: 620px; padding: 10px 14px; border-radius: 8px; border: 1px solid #c9c9c9;
  background: #ffffff; color: #1e1e1e; font: 14px/1.4 system-ui, sans-serif;
  box-shadow: 0 2px 8px rgba(0, 0, 0, 0.12);
}
.board-notice button {
  font: inherit; padding: 4px 10px; border-radius: 6px; border: 1px solid #8a8a8a;
  background: #f4f4f4; color: #1e1e1e; cursor: pointer; white-space: nowrap;
}
.board-status {
  position: absolute; left: 12px; bottom: 12px; margin: 0; z-index: 10;
  font: 13px system-ui, sans-serif; color: #6b6b6b;
}
[data-board-scheme="dark"] body { background: #121212; }
[data-board-scheme="dark"] .board-notice { background: #232323; color: #e6e6e6; border-color: #3d3d3d; }
[data-board-scheme="dark"] .board-notice button { background: #2e2e2e; color: #e6e6e6; border-color: #5a5a5a; }
[data-board-scheme="dark"] .board-status { color: #9a9a9a; }
`;

export const BOARD_CSS = `${excalidrawCss}\n${LAYOUT_CSS}`;
