# mbp-354 measurement spike: project view renderer

Branch `spike/project-renderer` from local main `e51114e67`. Throwaway code only,
not committed. Measurements ran on macOS arm64, Electron 38.8.6, one app window.

## What was measured

All numbers are working set (RSS) from `app.getAppMetrics()` in the Electron main
process, sampled through the trial harness. `process.getProcessMemoryInfo()` was
read for the main process and `ps -o rss=` was compared for the main renderer;
they matched `workingSetSize` on this platform, so renderer working set is RSS.
`privateBytes` is not populated on macOS.

Each trial used a fresh temporary `VERA_HOME`, the faux provider, and
`experimental: {"projects": true}`. The project fixture was created through the
same desktop bridge the UI uses, then 40 synthetic thread entries and 120 files
were written into the project record so the Threads and Context panels render
full lists.

Per sample: 250 ms settle after the action, then a second sample 2 s later where
noted. Baseline runs do not call GC. A project cycle means: click the project row
(coordinator chat in the center, Threads in the right pane), switch to Context and
open the files page, return to Threads, then click a non-project chat row to
leave (which closes the project tabs). Unless stated, the close is from Threads.

Commands (from the worktree root):

```
unset VERA_HOME; export VERA_HOME=$(mktemp -d /tmp/vera-test-home.XXXXXX)
bun clients/desktop/build.ts
node spike/q1-baseline.e2e.mjs 8
node spike/q2-webcontentsview.e2e.mjs 8
node spike/cheap-alternative.e2e.mjs 8
node spike/variant.e2e.mjs baseline        # also cv-auto, few-rows, no-scroll, context-close
```

Each script starts and stops its own trial in `finally`. Raw JSON and logs are in
`spike/out/`. `spike/lib/measure.mjs` holds the sampler and fixture helpers.

## Q1. Current main baseline

Main renderer working set, one process, 40 threads. Deltas are against the
pre-cycle state, which already has the plain chat and the started coordinator.
Total is the sum over Browser, GPU, Network Service and Tab processes.

```
state                     renderer   delta   total    delta   gpu
launch, no session          156.3       -     422.7      -     81.0
pre-cycle (chat+coord)      174.9    +18.6    452.6    +18.6   87.4
c1 open Threads             182.5     +7.6    464.2    +11.6   88.9
c1 Context                  183.8     +8.9    465.9    +13.3   89.2
c1 Context files            185.0    +10.1    467.4    +14.8   89.4
c1 closed (2 s)             187.8    +12.9    471.0    +18.4   89.5
c2 closed (2 s)             196.3    +21.4    478.3    +25.7   85.3
c3 closed (2 s)             200.2    +25.3    483.3    +30.7   85.4
c4 closed (2 s)             201.9    +27.0    488.4    +35.8   85.5
c5 closed (2 s)             199.5    +24.6    482.3    +29.7   85.5
c6 closed (2 s)             199.3    +24.4    485.1    +32.5   85.6
c7 closed (2 s)             206.8    +31.9    489.7    +37.1   85.6
c8 closed (2 s)             208.7    +33.8    488.4    +35.8   85.6
```

Per-process at launch and after eight cycles:

```
process            pid      launch   pre    c8 closed
Browser (main)     53964    149.1    154.0   157.9
GPU                53975     81.0     87.4    85.6
Network Service    53976     36.3     36.3    36.4
Tab (main UI)      53977    156.3    174.9   208.7
```

Reading:

- Over a fresh launch, the first project close is +31.5 MiB on the UI tab. Of
  that, +18.6 MiB is creating the plain chat and starting the coordinator, which
  the fixture does before the first cycle. Over the state immediately before the
  project opens, the first close is +12.9 MiB.
- Eight cycles end at +33.8 MiB on the UI tab and +35.8 MiB total over the
  pre-cycle state. The earlier +28 MiB after one and +37 MiB after eight is
  reproduced in shape; this build ends higher over launch because the panel now
  carries the threads and context content.
- The first open adds 7.6 MiB, but after that opening adds about 0 to 3 MiB
  because the retained cache is reused. Most of the growth is booked at close:
  +2.5, +8.2, +3.9, +1.7, +0.7, -0.1, +7.5, +2.0 MiB per cycle.
- The main process also grows about +3.9 MiB over the run; the GPU process is
  +3.1 MiB at the 250 ms reading and drops about 4.5 MiB after 2 s idle.
- No DOM is retained. The project panel unmounts on leave (the scripts wait for
  `.project-panel` to disappear), consistent with the 365-node observation.

## Q2. A destroyed WebContentsView returns its memory

Spike: a 380x680 `WebContentsView` in the window's right pane, loading a page
built from the real project panel classes and the built `main.css` (40 thread
rows and 50 file rows). The view uses a named in-memory session, because the
app's default-session request gate blocks every second top-level web contents
(the panel page returned `ERR_BLOCKED_BY_CLIENT` on the default session). This is
the same pattern the browser pane uses with `session.fromPartition`.

Total app working set, base 425.3 MiB (main UI 156.9, GPU 81.9, 4 processes):

```
phase                 total    delta   view rss   procs   time
empty view            497.1   +71.8     69.6        5     57 ms
c1 loaded Threads     516.6   +91.3     85.2        5     27 ms load
c1 loaded Context     519.5   +94.2     87.9        5
c1 destroyed (250ms)  431.2    +5.9      gone        4
c1 destroyed (2s)     429.0    +3.7      gone        4
c2 destroyed (2s)     429.7    +4.4      gone        4
c3 destroyed (2s)     431.2    +5.9      gone        4
c4 destroyed (2s)     431.5    +6.2      gone        4
c5 destroyed (2s)     431.9    +6.6      gone        4
c6 destroyed (2s)     432.2    +6.9      gone        4
c7 destroyed (2s)     426.3    +1.0      gone        4
c8 destroyed (2s)     427.1    +1.8      gone        4
```

The view renderer pid is gone after every destroy; `app.getAppMetrics()` is back
to the four original processes and one web contents. The main UI renderer stays
within +/-3.5 MiB of its launch value and ends at -2.1 MiB. There is no
cycle-to-cycle accumulation: the eight-cycle end is +1.8 MiB total.

Full UI bundle as an upper bound for a real panel entry: 145.9 MiB view
renderer, 114 ms to load, first paint at 41 ms, total app +155.7 MiB while open;
destroyed back to 4 processes and +9.5 MiB total immediately (no 2 s sample).

## Q3. Cost of the second renderer

- Empty renderer: 69.6 MiB, 57 ms from `new WebContentsView` through
  `about:blank`.
- Panel page (40 thread rows, 50 file rows, real CSS): 84.7 to 85.7 MiB,
  25 to 29 ms to `loadFile`, 31 to 45 ms to first paint from creation.
- Context panel state adds about 2.7 MiB.
- App total while the panel is open: +91 to +100 MiB, roughly +21 to +23 percent.
- The React entry would add its own bundle and data. The full app bundle measured
  145.9 MiB and 114 ms to load, so budget 100 to 130 MiB and 100 to 150 ms for a
  real panel entry. This is transient and returns on destroy.

## Cheap alternative: release inside the same renderer

After each project close, `HeapProfiler.collectGarbage` through a CDP session:

```
state                  renderer   delta   total    delta
pre-cycle                175.9       -     455.0      -
c1 closed                187.3    +11.4    471.5    +16.6
c1 closed + GC           179.4     +3.5    463.6     +8.6
c2 closed + GC           180.8     +4.9    469.6    +14.6
c3 closed + GC           181.7     +5.8    469.5    +14.5
c4 closed + GC           182.3     +6.4    473.4    +18.4
c5 closed + GC           183.2     +7.3    471.3    +16.3
c6 closed + GC           183.9     +8.0    475.8    +20.9
c7 closed + GC           183.9     +8.0    472.7    +17.8
c8 closed + GC           184.1     +8.2    478.3    +23.3
idle 10 s after c8       180.8     +4.9    470.6    +15.6
```

- GC recovers 6 to 13 MiB after every close. It removes most of the retained
  renderer memory, but not all: about +8.2 MiB after eight cycles, +4.9 MiB
  after a further 10 s idle. Without GC the same run was +20.2 MiB at close and
  the eight-cycle run was +33.8 MiB.
- After the first GC, `window.gc()` with `--js-flags=--expose-gc` added nothing,
  so one full collection is enough.
- `session.clearCache()`, `session.clearCodeCaches({})`, `Page.setWebLifecycleState`
  frozen/active, and waiting 10 s changed nothing further.
- Reloading the window is not a fix: after reload the renderer read 206.8 MiB,
  higher than before reload, because the app rebuilds its startup state.

CSS-level fixes do not change the outcome. One fresh launch per variant, one
project cycle, close from Threads except `context-close`:

```
variant          pre     closed 2s   delta renderer
baseline         176.4      184.6        +8.2
content-visibility 175.7    185.7       +10.0
8 rendered rows  176.2      183.9        +7.7
no scroll box    175.8      182.5        +6.7
close from Context 175.2    186.3       +11.1
```

Row count and the scroll container are not the driver; keeping the list in the
DOM, hiding rows, and removing the scroller all retain roughly the same amount.
The earlier observation that closing from Context was cheap did not reproduce.

## Q4. Shared state and crossing a renderer boundary

The panel is mounted by `ContentPane` when `projectPanelFits(...)` is true
(`clients/ui/src/workbench/ContentPane.tsx:36-95`). It shares these stores and
actions with the rest of the app:

- Layout and tabs: `useWorkbench()` in `ContentPane`, plus `openProject`,
  `openProjectThread`, `leaveProject` (`clients/ui/src/projects/open.ts`). Opening
  a project closes all other center tabs and moves the coordinator chat there;
  opening a thread opens or moves a chat tab into the right pane; leaving moves
  that chat to the center and drops the fixed tabs.
- Chat tabs: `chatTabs` (`clients/ui/src/chat/store.ts`) and the composer live in
  the tab, not in the panel. The panel only opens and moves tabs.
- Project selection: `projectView`, `panelState`, `followedThread`,
  `knownThreadIds` in `clients/ui/src/projects/selection.ts`.
- Project list and pins: `clients/ui/src/projects/store.ts`, `usePins.ts`.
- Read state: `threadSeen.ts`, backed by `localStorage` with a 1,000-entry cap.
- Work rows: `useWorkDetails` from `useViewEnvironment()` over the host
  connection, for names, status, live turns, last tool and context use.
- Context data and actions: `folders.ts` (bridge), artifacts listing, `openFileInFiles`,
  `openAnnexPath`, `usePageLinks`, `Markdown`.
- Row menus: `sessionRowMenu` through `useWorkbench().openMenu`.

Options to cross the boundary:

1. Panel stays presentational, snapshot down and commands up (recommended).
   Main renderer owns all stores and layout. It pushes `{project summary, panel,
   thread rows, pins, seen revision, folders, artifacts, files, theme}` to the
   panel and receives `{selectPanel, openThread, threadMenu, addFolder,
   removeFolder, openFile, openArtifact, openPage}`. This is the same split the
   browser pane already uses for its native surface. Effort M.
2. Panel owns its own bridge and host connection, duplicating the stores.
   Faster to port, but two sources of truth for project state, seen state and
   work rows. Effort M, higher risk.
3. Cross-origin iframe with postMessage. The panel page would need its own
   origin (for example an annex URL) and the process-isolation behaviour is not
   guaranteed. Not measured: this checkout has no built annex page
   (`readAnnexPages` returns ok:false) and the app's request gate blocked the
   iframe. Effort M plus gate work, outcome unknown.
4. Whole project view, including the coordinator chat, in a second renderer.
   The chat is tied to chat tabs, composer and host connection; this is L/XL and
   not recommended.
5. Same renderer plus an explicit GC after close. One small slice, measured
   partial: +8.2 MiB after eight cycles, +4.9 after idle. Effort S.

Existing machinery to reuse:

- `clients/desktop/src/browser/pane.ts`: `WebContentsView` map, dedicated
  session, `addChildView`/`removeChildView`, `setBounds`, `setVisible`, close on
  tab close, cleanup on `destroyed`.
- `clients/ui/src/browser/useNativeSurface.ts`: reports the DOM element's rect to
  main, hides the native surface while an overlay, dialog or menu covers it.
- The browser bridge's `bounds` command (`clients/desktop/src/main.ts:1327`)
  already scales the rect by zoom and validates it.

## Recommendation

Run the project panel in its own `WebContentsView`, destroyed when the project
is left or its tabs close. Keep the coordinator chat, composer and right-pane
tabs in the main renderer. This is the only option measured to meet the literal
target: +1.8 MiB total after eight cycles, the renderer process exits, and there
is no accumulation.

Budget the open cost: about 70 MiB for an empty renderer, 85 MiB for the panel
page, and likely 100 to 130 MiB with a React entry. First paint is 31 to 45 ms
for the static page and about 114 ms for the full bundle. This is transient and
returns on destroy.

Buildable slices:

1. Native surface host in desktop main. A `ProjectPanelView` modeled on
   `BrowserPane`: dedicated session, panel page, bounds from the renderer,
   show/hide, destroy. Stub page only. Prove create, show, hide, destroy and
   process exit.
2. Panel entry. `clients/desktop/panel.html` plus a React root that renders the
   existing Threads and Context components from a snapshot. Small preload with
   one bridge object. No app stores inside the view.
3. Message protocol. Define the snapshot and command shapes, publish snapshots
   from the main renderer, handle commands by calling the existing
   `openProjectThread`, `sessionRowMenu`, folder, file and artifact actions. One
   source of truth stays in the main renderer.
4. Layout integration. A placeholder element in `ContentPane` reports bounds
   through `useNativeSurface`; the Threads/Context pill stays in the main
   renderer; the view hides when a chat tab or an overlay covers the panel and
   shows again on Back; theme, zoom and focus are forwarded.
5. Tests and memory proof. Port `q1`/`q2` into e2e for the branch, plus
   interaction tests for open thread, menus, folders, files and artifacts, and a
   check that the renderer pid is gone after destroy.
6. Optional follow-up for mbp-93. Reuse the same surface for Notes and run the
   same before/open/close measurement. Do not assume the 12 MiB is released
   without measuring it.

The GC lever is a useful stopgap, not the target fix. It is one slice and
recovers most of the first 12 to 20 MiB, but it leaves +8.2 MiB after eight
cycles and needs either a debugger attach or an exposed `gc` in the renderer.
It may also release part of the Notes retention and is worth measuring there.

## Risks

- Transient memory while open is +91 to +100 MiB in the spike, likely +100 to
  +130 MiB with React. Two windows or a future multi-window mode multiply it.
- A second top-level surface changes focus, keyboard routing, accessibility and
  drag/drop. The browser pane already forwards shortcuts through
  `before-input-event`; the panel needs the same treatment.
- Menus, dialogs and dropdowns that overlap the panel must hide the native view.
  `useNativeSurface` already handles the overlay list.
- A dedicated session bypasses the app's request gate. It needs a strict
  allow-list for the panel directory, no remote content and a CSP, or the gate
  must learn to allow the panel web contents explicitly.
- Resizing and fullscreen need the same rect reporting as the browser pane, or
  the view lags the DOM by a frame.
- The panel's scroll position, hover and selection reset on destroy. That is
  acceptable for a closed project but should be a conscious choice.
- A second HTML entry has to be built and packed, and the dev loop must serve it.
- Snapshot freshness: work rows, project reloads and seen state change while the
  panel is open. The panel must not open its own host connection.
- The GC stopgap can pause the renderer at close and may conflict with devtools
  or the test harness's CDP session; schedule it after the close transition, not
  during it.
