# Vera Excalidraw Whiteboard

A Vera extension. It adds a page where a person and an agent edit the same drawing at the same time. The editor is Excalidraw 0.18.1, unmodified, and drawings are standard `.excalidraw` data.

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
- The list of drawings shows titles only, so two drawings with one title look the same.
- The page is one 8.4 MiB file. An installed extension is limited to 4 MiB per file, so it runs only from a checkout.
