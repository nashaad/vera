# Vera Excalidraw Whiteboard

A Vera extension. It adds a page where a person and an agent edit the same drawing at the same time. The editor is Excalidraw 0.18.1, unmodified, and drawings are standard `.excalidraw` data.

The board follows Vera's light or dark theme, read from the page root's `data-color-scheme` attribute or inline `color-scheme`, and falls back to the system color scheme outside Vera.

In the desktop app the whiteboard sits in the Library, which lists drawings as cards with their previews and has a Drawing tile that starts a new one.

A new drawing is named `Untitled · <time>, <date>`, time first so a narrow tab still shows it. The board sets the page's document title to the drawing's name, so the desktop tab shows it, and adds ` (deleted)` once the drawing is deleted; the board then turns view-only and says the drawing was deleted. `extension/page.ts` is served transpiled but not bundled, so it imports nothing at run time.

Each drawing's card data (update time, star, whether it is blank, and its SVG preview) is stored in the `board_cards` table, apart from the drawing's JSON, so the Library list and the preview route never read a drawing. A drawing is blank when it has no drawable, non-deleted elements. The preview route answers `Cache-Control: private, max-age=31536000, immutable` only when its `rev` query equals the drawing's current revision, and `Cache-Control: private, no-cache` otherwise. Opening a store adds a card to every drawing that lacks one; a drawing whose JSON cannot be read gets the empty card and still reports its own error when opened.

## Run it in Vera

1. In this folder, run `bun install` and `bun build.ts`.
2. At the root of this repo, run `bun install` and `bun run pack:release`.
3. At the root of this repo, run `bun run dev:tui` once and quit it. Then run `bun run dev:tui --stop`.
4. `bun run dev:tui --status` prints the trial's home. In `config.json` there, set `extensions`:

   ```json
   "extensions": [{ "path": "<this folder>/extension", "enabled": true, "config": {} }]
   ```

5. Run `bun run dev:tui` and ask the agent to make a drawing. Its reply has a link to the page.

## Run it without Vera

```sh
bun install
bun demo.ts
bun standalone.ts --data out/demo.sqlite
```

`demo.ts` makes a sample drawing. `standalone.ts` prints the address to open.

## Folders

| Folder | Contents |
|---|---|
| `extension/` | The manifest, the agent tools and the page |
| `browser/` | Excalidraw on the page, and the code that sends and receives changes |
| `core/` | Merging, checking, and building shapes. No file or network access |
| `store.ts` | The SQLite store: drawings, revisions and conflicts |
| `share/` | A test of two computers using one store. Not part of the extension |
| `test/` | Tests |

## How a change is saved

1. The page or an agent tool sends the changed shapes and the revision it last saw. The page also sends its last known copy of each changed shape. The store uses it when that revision is older than the 500 it keeps.
2. The store compares them with the current drawing. Edits to different shapes, or to different parts of one shape, are both kept.
3. If both sides changed the same text, the stored text stays and the store records a conflict. The page asks which to keep.
4. Every open page gets the new revision.

There is no save button. Drawings are kept in `extension-data/excalidraw-whiteboard/whiteboards.sqlite` in the Vera home. Excalidraw's own menu on the page writes a copy: "Save to..." gives a `.excalidraw` file and "Export image" a PNG or SVG. Its "Open" and "Reset the canvas" change the stored drawing for everyone who has it open.

## Tests

```sh
bun run typecheck
bun test
bun run test:live
bun run test:vera
```

`test:live` drives the page in Google Chrome and expects it in `/Applications`. `test:vera` starts a private Vera, makes two short model calls through OpenRouter and needs `OPENROUTER_API_KEY`.

## Limits

- Pasted images are refused.
- Agents cannot change the style of a shape or put a label on an arrow.
- Undo restores a shape as it was before your last edit, even when someone else has changed it since. Redo brings their change back.
- The conflict notice does not say which shape it is about.
- Each card on the home shows its maker and when it last changed. The home shows at most 200 drawings in each of Saved and Recent.
- The page is one 8.4 MiB file. An installed extension is limited to 4 MiB per file, so it runs only from a checkout.
