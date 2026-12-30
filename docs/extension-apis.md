---
title: "Extension APIs"
description: "Read the transcript, call models, observe turns, message sessions, add a page to an extension, and ship skills from an extension."
---

# Extension APIs

An extension is a directory with a `vera.extension.json` manifest and one
entrypoint. The entrypoint can export two functions:

- `activate(vera)` runs in the host. It keeps running whatever client is
  attached, or with none attached.
- `activateClient(vera)` runs in each client that loads the extension, such as
  the TUI.

Every API on this page needs a capability named in the manifest. Without it,
a call throws, or rejects if it returns a promise. This is the manifest of the
included `vera.budget` extension:

```json
{
    "id": "vera.budget",
    "version": "1.0.0",
    "sdk": "1",
    "entrypoint": "./extension.ts",
    "capabilities": [
        "commands.register",
        "hooks.model_middleware",
        "client.ui.sidebar_summary",
        "sessions.state"
    ]
}
```

A tool that declares `extension.storage.read` or `extension.storage.write`
must also be named in an `unreviewed_tools` list in the manifest. See
[Permission rules](permission-rules.md).

A tool can list agent names in `agents`. The tool then reaches the model, and
runs, only while one of those agents is selected. Without `agents`, every
agent can use it.

Install the directory with `/extension install <path>`, or load it from a
development checkout with `VERA_EXTENSIONS`. See
[Manage extensions](extensions.md). After a change, the client half reloads on
its own; the host half needs the resident host restarted, which Reconnect
host does while the client is still connected.

## Client APIs

| API | Capability | What it does |
| --- | --- | --- |
| `vera.thread.entries()` | `client.thread.read` | Returns the loaded part of the conversation as this client shows it, oldest first. See [Load earlier history](#load-earlier-history). |
| `vera.thread.hasEarlier` | `client.thread.read` | `true` while older entries exist that this client can load. |
| `vera.thread.loadEarlier(signal?)` | `client.thread.read` | Loads the next older part of the conversation. Resolves at once when none is left. |
| `vera.ui.reveal(target)` | `client.ui.reveal` | Loads earlier history as needed and scrolls to an entry, or to the end. Resolves to whether it landed. |
| `vera.ui.registerNoticeRenderer(render)` | `client.ui.notice` | Puts a notice your host half raised with facts into one line. See [Word a notice](#word-a-notice). |
| `vera.context.current(agent?)` | `client.context.read` | Reads a local context snapshot for the focused or a visible agent. See [Read a context snapshot](#read-a-context-snapshot). |

### Read a context snapshot

`context.current()` reads the focused conversation's latest local context
snapshot without a host request. Pass an agent reference to read a visible
agent instead, regardless of focus. `agents.visible()` requires the
`client.agents` capability.

`agents.attached()` returns the current conversation's sidebar attachments
owned by the calling extension, including tabs that are not selected.

```ts
const focused = vera.context.current();
const main = vera.agents.visible().find((agent) => agent.pane === "main");
const mainContext = main === undefined ? undefined : vera.context.current(main);
```

In the TUI, a reference to an agent that is not visible returns a snapshot
with `availability: "unavailable"`. The returned snapshot is a copy.

### Read the transcript

`thread.entries()` returns a snapshot. Each entry has a `kind`: `user`,
`assistant`, `tool_call`, `tool_result`, `edit`, `checklist`, or `failure`.
Notices and extension output are left out. Call it again to see later
changes.

Stored entries carry an `id` and an `at` time in epoch milliseconds, set when
the host wrote them. The turn still running has no `id`, and its `at` is when
this client saw it. The last entry of a finished turn also carries
`turnDurationMs`.

A compaction, a rewind, or a reconnect replaces what `entries()` returns, so
keep IDs only as long as you need them.

### Load earlier history

A long conversation loads in parts. The newest part loads first. Each call to
`loadEarlier` adds the next older part in front of the entries already loaded,
so `entries()` grows toward the start of the conversation. The client also loads
older parts as you scroll toward the top, so `entries()` can change between
calls.

`hasEarlier` is `true` while older entries exist that this client can load. It
is `false` once the whole conversation is loaded, and it is always `false` for a
client that cannot load older parts.

`loadEarlier(signal?)` loads the next older part and resolves when it is in. It
resolves at once when nothing is left to load, and for a client that cannot load
older parts. Calls made while a part is loading share that load. Pass an
`AbortSignal` to stop waiting on the call. A conversation change rejects every
waiting call with `AbortError`. A reconnect to the same conversation rejects
them with `History page request failed: unavailable`. Inside a command or
keybinding, once the user has left the conversation it started in, `hasEarlier`
throws `AbortError` and `loadEarlier` rejects with it.

When the host returns an error for a part, `loadEarlier` rejects with
`History page request failed: <reason>`, and the loaded entries stay as they
were. A part that adds no entries and does not move the cursor also rejects, in
the same format, so a loop cannot spin. To load everything, loop until
`hasEarlier` is `false`:

```ts
while (vera.thread.hasEarlier) {
    await vera.thread.loadEarlier(signal);
}
```

### Jump to an entry

Pass an entry's `id` to scroll the transcript to the row it drew, or `end` to
scroll to the bottom:

```ts
await vera.ui.reveal({ entryId: entry.id });
await vera.ui.reveal({ end: true });
```

`reveal` loads earlier parts as needed. It resolves `true` after scrolling, or
`false` when the entry does not exist, the conversation is left, or its client
detaches. A failed page request rejects, including one that makes no progress.
If another reveal starts first, the older call resolves `false` and the newer
call takes over.

An extension can load earlier parts with `loadEarlier` before reading
`entries()`, then jump to an entry with `reveal`.

### Word a notice

A model middleware can raise a notice as plain text, or as a key and a set
of facts for your client half to put into words in each client:

```ts
// host half, inside registerModelMiddleware
context.notice?.({
    key: "crows_spotted",
    facts: { crows: 3, island: "Skull Rock" },
});

// client half, in activateClient
vera.ui.registerNoticeRenderer((notice) =>
    notice.key === "crows_spotted"
        ? `${notice.facts.crows} crows circling ${notice.facts.island}.`
        : undefined,
);
```

Facts are a flat object of strings, finite numbers and booleans: at most 16
entries, keys of lowercase letters, digits and underscores that start with a
letter, and strings of at most 200 characters. Each client hands a notice with
facts only to the client half of the extension that raised it. The renderer
is called once per notice and returns one line of at most 240 characters, or
nothing to drop the notice. The notice is also dropped when the client half
has no renderer, the renderer throws, or it returns anything else. Register
it once, during activation.

## Update a tool's description

`vera.tools.setDescription(name, description)` replaces the description the
model sees for a tool the extension registered. It needs `tools.register`. The
change reaches a running conversation's next model request, and a host that
restarts later registers the tools again. It changes only the calling
extension's tools: another extension's tool or a name it did not register
throws. Passing the current text does nothing.

## Ship a tool off by default

Set `enabledByDefault: false` in a `vera.tools.register` spec to keep the tool
out of every session until the user sets it to `always` or `on_demand` in
`tool_loading` in Home config. The tool still registers and its manifest entry still applies. Only an
entry for the tool itself offers it to a new session; a group entry, including
one for its extension id, does not switch it on. An open session keeps
the tool list it started with. A project config, skill or agent definition cannot
switch it on, and a `permission_rules` deny that names only the tool also
removes it from new sessions. The Notes tools `note_find`, `note_create` and
`note_patch` ship this way.

## Command tools in included extensions

An included extension that declares `tools.register` can register a tool with
`commandInput` naming a required string field in its input schema. Vera checks
that field as a `bash` command, including permission rules, destructive-command
guards, and automatic review. Installed extensions cannot declare
`commandInput`, including through a link inside an included directory.

For a tool with `commandInput`, `run` receives `request.startProcess(description)`.
It uses the checked command, workspace, environment, and sandbox for that
invocation. The description must be non-blank and within the process
observation limit. The launch can be called once, while the handler is active;
it is revoked when the handler ends or is cancelled. It returns a `running`,
`exited`, `aborted`, or `rejected` result. A registry without process
observation callbacks returns `rejected`. The resident host supplies these
callbacks for supported conversation workers.

A command tool cannot also set `permissionOperation`, `permissionInputs`, or
`parallel: true`. The process registry waits for start registration before it
returns a successful launch. If the invocation is cancelled while registration
is pending, it stops the process and can return before registration finishes;
the settlement callback still follows a successful registration. If registration
fails after the host may have saved the start, the process is stopped and the
host reconciles that observation as interrupted.

An included extension declaring `processes.observe` can register one
`vera.tools.onProcessOutcome(handler)` during activation. The handler receives
the process ID, description, PID, start time, outcome, and available exit and
output facts, and returns readable text. The host chooses the
notification's source, kind and owning conversation; the formatter cannot choose
another recipient. The saved output is a tail of at most 20 lines and 8 KiB.
If the extension is unavailable or disabled when an outcome arrives, the host
keeps the bounded pending outcome for a later replay instead of sending it. If
formatting or admission fails, the live owner sees an error and any saved outcome
remains available for retry on host restart.

## Host services

| API | Capability | What it does |
| --- | --- | --- |
| `vera.hooks.registerPreTurn(hook)` | `hooks.pre_turn` | Runs a function before each prompt's work starts. See [Hooks](hooks.md). |
| `vera.hooks.registerTurnEnding(hook)` | `hooks.turn_ending` | Runs a function on a final reply, before the turn ends. See [Hooks](hooks.md). |
| `vera.hooks.registerTurnFinished(hook)` | `hooks.turn_finished` | Runs a function after each finished turn. |
| `vera.hooks.registerPreCompact(hook)` | `hooks.pre_compact` | Runs a function when a compaction starts. See [Hooks](hooks.md). |
| `vera.hooks.registerContextSizeTrigger(hook)` | `hooks.context_size_trigger` | Runs a function when a context size trigger's actions changed the request, or when the context grows past a configured `context_size_events` fraction. See [Hooks](hooks.md). |
| `vera.hooks.registerSessionUpdated(hook)` | `hooks.session_updated` | Runs a function when a session's status, title, context use or model changes. See [Hooks](hooks.md). |
| `vera.hooks.registerSessionEnd(hook)` | `hooks.session_end` | Runs a function when the host closes a session. See [Hooks](hooks.md). |
| `vera.hooks.registerSubagentFinished(hook)` | `hooks.subagent_finished` | Runs a function when a subagent hands its result back. See [Hooks](hooks.md). |
| `vera.sessions.setTitle(sessionId, title)` | `sessions.title` | Names a session that has never had a name. |
| `vera.sessions.ask(request)` | `sessions.ask` | Asks an open session's own model a side question. |
| `vera.sessions.send(sessionId, text, options?)` | `sessions.send` | Puts a message in an open session's inbox. |
| `vera.sessions.show(sessionId, target)` | `sessions.show` | Asks the windows and terminals attached to a session to open one of Vera's own screens. |
| `vera.sessions.registerIdentity(provider)` | `sessions.identity` | Names sessions. One provider is active; a second is disabled. See [Session identity](#session-identity). |
| `vera.agents.investigate(request)` | `agents.investigate` | Runs the explorer agent read-only under an open session and returns its answer. |
| `vera.requests.call(extensionId, name, payload?, signal?)` | `requests.call` | Calls a registered host handler in an extension. |

### Session identity

`vera.sessions.registerIdentity(provider)` decides how sessions are named and
addressed. The provider has three functions:

- `nickname()` returns the start of an id the host creates, such as
  `sable-delta`: lowercase words joined by hyphens, 40 characters at most. The
  host adds a hyphen and 16 random hex characters (`sable-delta-5e6dd43d8a1f4c2e`)
  and the result is both the session's id and its name. If `nickname` is
  missing or returns anything else, the host uses a UUID as the id and names the
  session with `mint`.
- `mint({ taken })` returns `{ name, key }` for a session whose id the caller
  supplied. `key` is what addresses the session and is never reused;
  `taken(key)` says whether one is already reserved.
- `keyOf(value)` returns the key for a value shaped like a name, or `null`.

Host services that use sessions work once the host has started its sessions.
Called earlier, or after the host has shut extensions down, they reject.

### Call another extension

A host extension declares `requests.call` to call a handler with
`vera.requests.call(extensionId, name, payload?, signal?)`. A page's server
module uses `page.host.call(extensionId, name, payload?, signal?)` and its
extension declares the same capability. The callee declares `requests.handle`
and registers the handler with `vera.requests.handle(name, handler)`.

To make a handler available to other extensions, the callee lists its name in
its manifest's optional `open_requests` array:

```json
"open_requests": ["read-map"]
```

Names use the existing lower-kebab validation. A caller can reach its own
registered handlers without listing them in `open_requests`; calls from another
extension can reach only listed names. For example:

```ts
const map = await vera.requests.call("acme.hoard", "read-map", { id: "treasure" });
const pageMap = await page.host.call("acme.hoard", "read-map", { id: "treasure" });
```

Calls use the existing request's 30-second timeout and result limits. A routing
failure has a `code`: `extension_not_found`, `extension_not_running`,
`request_not_open`, `request_not_registered`, or `credential_invalid`. In a
worker, including an in-process session worker, `vera.requests.call` rejects
with `host_process_only`: the call is available only to the host extension
instance in the host process. Host calls during extension activation reject as
not ready. Handler failures and cancellations reject separately. A missing
`requests.call` capability fails like other extension APIs. The host binds the
identity of a host-side caller. For a call from a page's server module, the host
issues one credential to the page server, the local web server the host starts
for these pages, through its environment, never its arguments. The page server
stamps the calling extension ID, which the host trusts only on a request with
that credential. Caller identity claims in the payload are ignored. A handler
receives that verified extension ID as `context.caller`; it is absent for direct
`page.host.request` and other `extension_request` calls. A same-extension `call`
also carries its own extension ID.

Every handler receives `context.origin`. Its `kind` is `host-extension` for a
host extension call, `page-module` for a page's server module calling
`page.host.call`,
`extension-page` for a page's `page.host.request`, or `host` for a direct host
request. The `extension-page` origin also contains the owning `extensionId` and
`pageId`. The host sets the origin from the request path, not from the payload.
A page's own request uses the page server credential and requires a host with
this
request path. Restart the host and reload the page after upgrading.

`open_requests` governs calls between extensions, not access by other processes
run by the same user, which can already access the local socket and stores.

### Run code after each turn

Register the hook inside `activate`. Registering later throws, and so does
registering without `hooks.turn_finished`.

The hook gets one plain object per finished turn:

| Field | Meaning |
| --- | --- |
| `sessionId`, `workspace` | Which conversation the turn belongs to. |
| `outcome` | `completed`, `error`, or `aborted`. |
| `turns` | User prompts on the conversation's current branch, this one included. |
| `spawned` | `true` when another agent started the conversation. |
| `prompt` | The user's prompt, plus any prompts queued into the turn. |
| `reply` | The assistant's visible text. |

Tool calls, thinking, and internal messages are not in `prompt` or `reply`.
Either can be empty. A turn that a message started, such as one an extension
sent with `sessions.send`, has an empty `prompt` and only that turn's reply.

The hook only observes. Nothing waits for it, and the next turn can start
while it runs. A hook that throws is logged and does not affect the
conversation or other hooks. Temporary helper sessions do not fire it, and
reopening a saved conversation does not replay old turns.

### Title a conversation

`setTitle` names a conversation only if it has never had a name. A name the
user set wins, and so does a name the user cleared. The title is trimmed and
whitespace runs, line breaks included, become one space.

It resolves to `set`, `named` when the conversation already had a name, or
`not_found` when it is not an open conversation. A new title shows in every
client, including the window title of one that has the conversation open.

### Ask a conversation a side question

`sessions.ask` takes a `sessionId`, a `question`, and optionally `maxTokens`
and a `signal`. It answers with `text`, `model`, and `provider`.

```ts
const { text } = await vera.sessions.ask({
    sessionId,
    question: "Which island did the crow hide the stolen buttons on?",
});
```

What you can rely on:

- It resends the conversation's last model request with your question added
  as one user message. The model, provider, system prompt, tools,
  messages, and reasoning effort are the same, so a provider cache can reuse
  most of the request.
- The question is not added to the transcript. Nothing the model sees in later
  turns changes.
- It never waits for a running turn and never blocks one. During a turn it
  uses the latest request that turn has sent. Between turns it uses the
  request saved when the last turn ended.
- Tools are offered to the model but never run. A reply that calls a tool
  rejects.
- It makes one attempt with that one model. An error rejects and names the
  provider and model.
- A conversation that has not sent a model request yet, or is not open,
  rejects.

When the provider reports usage, the call is billed to that conversation and
counted in [`/usage`](usage.md) with its spend and requests.

### Show a screen in a conversation

`sessions.show` asks the windows and terminals attached to a conversation to
open one of Vera's own screens, so an extension can point at where something
is. The `target` is an id from the fixed list Vera keeps, such as
`dialog.themes`, `settings.providers`, `settings.models` or `page.work`; an id
that is not on the list rejects with `Unknown screen`. The Models settings
screen is available in the window, but not the terminal.

```ts
const outcome = await vera.sessions.show(sessionId, "settings.providers");
```

It resolves `{ window, terminal, terminalCannot }`: how many windows were
told, how many terminals were told, and how many attached terminals have no
screen for that target. All three are zero when nothing is attached to the
conversation. The request opens a screen and changes nothing in it: it never
sets a value or answers a dialog. A window or terminal that attaches later is
not told.

### Send a conversation a message

`sessions.send` puts text in an open conversation's inbox, from your
extension. It resolves `queued` once the message is stored, or `not_found`
when the conversation is not open. The text must not be blank and is capped
at 16 KiB.

```ts
const outcome = await vera.sessions.send(
    sessionId,
    "The lookout spotted a crow carrying a shiny button toward Skull Rock.",
);
```

`queued` means the message is in the conversation's inbox. It starts a turn
without asking the user, because installing an extension that declares
`sessions.send` is the consent. If a turn is running, the new one starts after
it, and the transcript shows your text. A question about another message in
the same inbox that the user has not answered does not delay yours. Your
message is marked read once the messages before it have been read. If Vera
cannot record the turn, it tries again a few times, then shows a notice that
the message is still held in the inbox.

If the host restarts before the message is read, it waits in the inbox and
Vera asks whether to admit its source: the last part of your extension ID, so
`acme.lookout` is `lookout`.

The model reads your text inside an agent message that names your extension.
Vera adds no instructions, so say what you want done. An extension whose ID ends in a name Vera uses
for its own messages, such as `peer` or `schedule`, cannot send.

### Investigate a question

`agents.investigate` runs the explorer agent on a question, under an open
conversation, and returns its final answer. Use it to check a claim against
the workspace before you act on it.

```ts
const result = await vera.agents.investigate({
    sessionId,
    question: "Is the treasure map still in maps/skull-rock.md? Quote the line.",
});
if (result.outcome === "answered") {
    console.log(result.text);
}
```

It takes a `sessionId`, a `question`, and optionally `timeoutMs` and a
`signal`. The timeout defaults to 5 minutes and can be at most 15.

What you can rely on:

- The run is explorer, with its read, grep and list tools, on a model
  from the Subagents list (see [Assign defaults](models.md#assign-defaults)).
- It always runs `readonly`, whatever the conversation's approval mode, and
  it never stops to ask the user anything.
- It is saved as a subagent run of that conversation, named by
  `runSessionId` when the run finished. The conversation's own transcript
  does not change.
- It counts toward the conversation's limit on agents running at once.

The result's `outcome` is `answered` with the reply in `text`, `failed` with
an `error`, `cancelled` when your signal aborted, or `timed_out`. A
conversation that is not open, or a bad request, rejects instead.

## Run a sidecar

An extension can declare a process for the resident host to run and supervise.
Add `sidecars` under `contributes` in `vera.extension.json`:

```json
{
    "id": "acme.lookout",
    "version": "1.0.0",
    "sdk": "1",
    "entrypoint": "./extension.ts",
    "capabilities": [],
    "contributes": {
        "sidecars": [
            {
                "id": "lookout",
                "command": ["sh", "lookout.sh"],
                "env": { "LOOKOUT_INTERVAL": "60" },
                "restart": true
            }
        ]
    }
}
```

The extension still needs an entrypoint exporting `activate`, even if it is
empty. Each sidecar has a unique local `id` and a non-empty `command` array:
the executable followed by its arguments. Optional `cwd` selects its working
directory, resolved relative to the extension directory; without it, the
extension directory is used. Optional `env` adds string values to the host's
environment or overrides them. The host sets `VERA_SOCKET` to its socket,
overriding any value in `env`.

The host starts enabled extensions' sidecars at startup, independently of
client connections. It appends their standard output and standard error to
sidecar logs under the host log directory. `restart` defaults to `true`: the
host retries an exited sidecar with backoff and quarantines repeated failures.
Set it to `false` to prevent a restart during that host's lifetime. A sidecar
and its child processes stop when the host stops, including when the host exits
unexpectedly. A later host start starts the declared sidecar again. On Unix,
a sidecar terminated by a signal is reported with exit code 128 plus the
signal number.

Release packages include the sidecar guard. In a source checkout, install Go
and run `bun scripts/build-sidecar-guard.ts` from the checkout before starting
its host; `bun run worktree:setup` runs it too. If the guard is missing, the host does not start the sidecar.

## Watch a folder

An extension can ask the host to watch a folder and put a note in the inbox
when its files change. Declare the watch in the manifest. The watch itself
needs no code, but every extension still needs an entrypoint that exports
`activate`, even an empty one:

```json
{
    "id": "acme.hoard",
    "version": "1.0.0",
    "sdk": "1",
    "entrypoint": "./extension.ts",
    "capabilities": [],
    "contributes": {
        "watches": [
            {
                "id": "loot",
                "source_family": "filesystem",
                "config": { "path": "/Users/crow/hoard", "interval_ms": 5000 }
            }
        ]
    }
}
```

```ts
export function activate() {}
```

- `path` is the folder. `interval_ms` is how often it is checked, 1000 by
  default. Set `"recursive": true` to include files in subfolders.
- A link inside the folder is followed only when it points back inside it.
- The first check only notes what is there. Each later change adds one
  `filesystem.changed` entry naming the folder and how many files it holds,
  including changes made while the host was stopped.
- The first time one reaches a conversation, Vera asks whether to admit the
  `filesystem` source.
- Add `"address": "<conversation id>"` to send the entries to one
  conversation. Without it, every open conversation can read them.
- A user can change the config without editing the manifest, under
  `watches.<id>` in the extension's `config.json` entry.

A watch that keeps failing, for example because `path` is a file, stops until
the host restarts. Changing a watch also needs the host restarted: while
still connected, choose **Reconnect host** from Ctrl+P.

## Pages in an extension

An extension can add a page to Vera. Vera serves it from the same local web
server as `/usage`. Declare it in the manifest:

```json
{
    "id": "acme.hoard",
    "version": "1.0.0",
    "sdk": "1",
    "entrypoint": "./extension.ts",
    "capabilities": ["requests.handle"],
    "contributes": {
        "pages": [
            { "id": "loot", "label": "Loot", "server": "page-server.ts", "browser": "page.ts", "preferred_area": "center" }
        ]
    }
}
```

The page appears under its label in the ≡ menu in a browser and in the command
palette on the desktop, at `/x/acme.hoard/loot`. Your host code can link to it
with `vera.pageUrl("loot")`, which is `undefined` while that server is down. The
address stays the same across host restarts, so a link you send out keeps
working.

Add `"pane": true` to a page's entry to give it a tab kind of its own in the
desktop. The window lists it by its label as a sidebar entry and a content tab
kind, with up to three tabs across the window. A page without a pane opens in a
generic framed page tab, including when its address is typed in the Browser
address field. A person can move either kind of tab between the center and right
pane. Generic page tabs are temporary and are not restored from the saved
layout. Open in your browser opens the page in the system browser.

In the desktop, a page with `"pane": true` from an installed extension is listed
on the Library page and has no sidebar row until the user pins it. Only the user
can pin or unpin it: there is no manifest field or call for an extension to do
so. Pages of the extensions that ship with Vera have their rows without a pin.
Vera tells the two apart by the directory the extension is loaded from, so
nothing in a manifest changes it.

A page may declare `"place": "library"`. The desktop then lists it on the Library
page, which has its own sidebar row, and a page that ships with Vera gets no row
of its own. Any other value is rejected. Opening a page address (including its query
string) that is already open in either pane focuses that tab instead of opening
a second one.

A page may declare `"preferred_area": "center"` or `"rightPane"`, whether or
not it has its own pane. An invalid value is rejected. When the sidebar, a page
link or an `openPage` request opens a page, a matching open tab is focused where
it is. Otherwise, the desktop uses the person's last explicit cross-pane move
of that page kind, then the call's `preferredArea`, then the manifest's
`preferred_area`, then the right pane. The preference is for the extension and
page ID, not a query. If the chosen pane cannot accept a new tab, the other pane
is tried. If neither can accept it, the request fails. Reset Layout clears the
saved page preferences. The New tab launcher creates a new tab in the pane where it is used, except
for the tile of a page kind: it focuses the page's open tab in either pane when there is one, and otherwise opens the page in the pane the tile is in.

A page may set `"layout": "full"` to fill the whole pane instead of the centered
column. The only accepted value is `"full"`; any other value is rejected, and
omitting the key keeps the column. A full page has no outer padding or width
limit and fills the height below the page server header. In the desktop, where
the header is hidden, it fills the frame.

Pages can use the shell's `--vera-*` CSS variables to follow the desktop's
chosen or previewed theme and Appearance settings without a page API. Outside
that desktop, the shell uses light or dark values from the system color scheme.
A page can read the scheme in effect from its root element's `color-scheme` style (or `data-color-scheme`), and watch that element's attributes for changes.
The variables include:

- Surfaces: `--vera-surface` and its `-sidebar`, `-panel`, `-raised`, `-menu`,
  `-input`, `-hover`, `-selected` and `-code` variants; `--vera-titlebar`,
  `--vera-tab-active` and `--vera-tab-inactive`.
- Colors: `--vera-border`, `--vera-border-input`, `--vera-focus`, `--vera-text`
  and its `-muted`, `-dim` and `-disabled` variants, `--vera-link`,
  `--vera-accent`, `--vera-accent-text`, `--vera-badge`, `--vera-badge-text`,
  `--vera-danger`, `--vera-warning`, `--vera-success`, `--vera-diff-added`,
  `--vera-diff-removed`, `--vera-selection`, `--vera-scrollbar`,
  `--vera-menu-check` and the `--vera-slider-*` colors.
- Syntax: `--vera-syntax-comment`, `--vera-syntax-keyword`,
  `--vera-syntax-string`, `--vera-syntax-number`, `--vera-syntax-function`,
  `--vera-syntax-type`, `--vera-syntax-property` and `--vera-syntax-tag`.
- Library tiles: Vera sets the colors of the Library's "Make something new"
  tiles for each color scheme. Themes do not define them and need no entry for
  them.
- Values: `--vera-shadow`, `--vera-shadow-knob`, `--vera-font-ui`,
  `--vera-font-code`, `--vera-font-size` and its `-code`, `-label`, `-body`
  and `-chat` variants, `--vera-radius` and its `-sm`, `-lg` and `-xl`
  variants, `--vera-space`, `--vera-row-height`, `--vera-motion` and its
  `-slow`, `-long` and `-loop` variants.

The page's server module, named by `server` in the manifest, runs in the page
server and exports `activatePage(page)`:

```ts
export function activatePage(page) {
    page.route("hoard", () => Response.json({ buttons: 3 }));
    page.route("bury", async (request) => {
        const where = await request.json();
        return Response.json(await page.host.request("bury", where));
    });
}
```

- `page.route(path, handler)` serves `<page>/api/<path>`. A request other than
  GET or HEAD must come from the page itself.
- `page.storage` is the same storage your host code gets as `vera.storage`.
- `page.markdownBlocks(markdown)` splits markdown into blocks with safe HTML.
  An `![alt](https://…)` becomes an image, or an audio or video player for
  those file types.
- `page.host.request(name, payload)` calls a handler your host code
  registered with `vera.requests.handle`. Use it for anything only the host
  can do, such as `vera.sessions.send`.
- `page.host.call(extensionId, name, payload?, signal?)` calls a registered
  handler in your own or another extension. See [Call another extension](#call-another-extension).
- `page.editors.list({ offset, limit })` lists enabled pages that declare
  themselves editors for your extension. It returns `{ pages, nextOffset }`;
  each page has `extensionId`, `pageId`, and `title`. The offset starts at zero,
  the limit defaults to 50 and cannot exceed 100, and `nextOffset` is `null`
  after the last batch. Pages that failed to load are not listed.

To offer an editor to another extension, add `editor_for` to a contributed
page. Its value is the other extension's ID, whether or not that extension is
currently installed:

```json
{ "id": "editor", "label": "Crow editor", "server": "server.ts", "browser": "page.ts", "editor_for": "acme.hoard" }
```

The `browser` module runs in the page and exports `mount(root, context)`. It
cannot import other files. `context.api` is the prefix for your routes:

```ts
export function mount(root, context) {
    void fetch(`${context.api}hoard`).then(async (response) => {
        const { buttons } = await response.json();
        root.textContent = `The crow has hidden ${buttons} buttons.`;
    });
}
```

A page can offer context and draft text to the desktop composer through
`context.desktop` in `mount`:

```ts
export function mount(root, context) {
    context.desktop.setContextProvider(() => ({
        label: "Crow's hoard",
        text: "Three shiny buttons are buried on Skull Rock.",
    }));
    const button = document.createElement("button");
    button.textContent = "Check the hoard";
    const stop = context.desktop.subscribeDraftAvailability((available) => {
        button.hidden = !available;
    });
    button.addEventListener("click", () => {
        context.desktop.offerDraft("Check the hoard for more buttons.");
    });
    root.append(button);
    return () => {
        stop();
        context.desktop.setContextProvider(undefined);
        button.remove();
    };
}
```

The provider can return `{label, text}`, `undefined`, or a promise of either.
It runs when the user chooses `Add to context` for the active, visible page in
either content pane. The label and text together must fit 64 KiB. Returning
`undefined` adds nothing. A failed, invalid, oversized or late result is not
attached; the window can report the reason. Pass `undefined` to unregister the
provider. `offerDraft(text)` appends text to the conversation in the other pane,
or New Chat when there is no conversation there. It does not send a message.
Offers from pages that are not active and visible are ignored.

To save a file, call `context.desktop.saveFile(suggestedName, prepare)` directly
from a user click. The desktop opens a native save dialog first. If the user
cancels, it returns `"cancelled"` and does not call `prepare`. Otherwise,
`prepare` returns a URL under this page's `context.api`, and the desktop
streams that response to the chosen file, up to 128 MiB. The result is `"saved"`;
preparation and save errors reject the promise. The page never receives the
chosen path. Saving is unavailable outside the desktop.

```ts
button.addEventListener("click", () => {
    void context.desktop.saveFile("hoard.zip", async () => {
        const response = await fetch(`${context.api}prepare-export`, { method: "POST" });
        if (!response.ok) throw new Error("Could not prepare the hoard.");
        const { url } = await response.json();
        return url;
    });
});
```

`subscribeDraftAvailability(listener)` immediately reports whether the active
page has a conversation or New Chat composer available in the other content
pane. It reports changes as the page or composer becomes available or
unavailable, and returns an unsubscribe function. This read-only signal lets a
page hide draft controls when a draft cannot be added without opening New Chat.
It does not change `offerDraft` behavior; availability can change before an
offer is handled.

`await context.desktop.openPage({ extensionId, pageId, query, preferredArea })`
opens a listed extension page, or reuses an existing tab for that page in either
content pane. `preferredArea` is optional and accepts `"center"` or `"rightPane"`;
the placement order above applies. The optional query is a string-to-string object
with up to 32 entries, keys up to 128 UTF-8 bytes, values up to 4096 UTF-8
bytes, and 8192 encoded bytes in total. It returns `false` when the page is
unavailable, the query or area is invalid, neither pane has room, or the desktop
does not answer. It waits for the desktop connection if necessary, then returns
`true` when the page opens or an existing tab is reused with the new query. An
older desktop without this API does not answer; update and restart the desktop
to use it.
The discovery and Notes request handlers also require a host that has them.

For an item type registered with the desktop, a page can call
`context.desktop.startItemDrag(event, { type, id })` from the item's native
`dragstart` handler. It returns `false` when the drag cannot start. Call
`context.desktop.endItemDrag(event)` from the matching `dragend` handler. Dropping a
registered item opens or moves its tab in the target content pane.

`context.desktop.setCloseTabHandler(handler)` lets a page that keeps its own
tabs answer Close Tab (Cmd+W, or Ctrl+W on other platforms) while the page has
focus. The handler returns `true`, or a promise of it, when it closed one of the
page's tabs; `false` or a throw lets the desktop close its own tab as usual, and
no answer within 10 seconds closes nothing. Pass `undefined` to unregister.

`context.desktop.setOpenHandler(handler)` receives the query of an `openPage`
or a search result aimed at the page, and returns `true`, or a promise of it,
when it showed what was asked. Its second argument is `{ history }`: `true`
when Back or Forward returns to a place the page recorded, which the page
shows in its current view.

`context.desktop.recordVisit(query, { replace })` adds the place the page now
shows to the desktop's Back and Forward, named by the query its open handler
takes. The query has the same limits as `openPage`. Recording the place
already current adds nothing. `replace: true` updates the current entry
instead, as when the page restores where it was on start; a visit recorded
before the desktop connects always replaces.

In the desktop, a page's tab is labelled with the page's own `document.title`,
trimmed and cut to 200 characters, and falls back to the page's label while the
page sets none. The title Vera's page server sets before the page's code runs
counts as none. A page needs no other call, and the same `document.title` names
the tab when the page is opened in a browser.

A change to the browser module shows when you reload the page. A change to
the server module needs the host restarted.

The included Artifacts extension in `extensions/artifacts` is a full page:
markdown artifacts an agent writes, with comments you leave in the margin.

### Build a Notes editor

An editor can add a page with `"editor_for": "vera.notes"` and make its
extension request-capable with `"requests.call"`. A note ID must be validated
before use: `note_` followed by a 26-character uppercase Crockford ULID, whose
first character is `0` through `7`. The page's server module calls the Notes
host with `page.host.call`; a browser module reaches its page's server module
through routes it registers:

```ts
export function activatePage(page) {
    for (const name of ["read", "head", "changes", "save"]) {
        page.route(name, async (request) => {
            if (request.method !== "POST") return new Response("Use POST", { status: 405 });
            const payload = await request.json();
            return Response.json(await page.host.call("vera.notes", name, payload));
        });
    }
}
```

Programs you run can read, create and save notes through the host's local socket.
`create` takes `{ title, text }` and returns `{ id }`.
`read` takes `{ id }` and returns `{ rev, title, text }`, with the stored text.
`head` takes
`{ id }` and returns `{ rev, title, image_version, conflict_version }`, without
note text. The image version changes when active image path-to-item mappings
change, including when the text revision stays the same. The opaque conflict
version changes when the set of open conflicts changes, including without a text
revision. `changes` takes `{ id, from }`, where `from` is the revision
the editor holds. It returns the current `rev`, `revisions` with author and
revision, and `marks` with changed ranges, authors and revisions. It also
returns either `patch`, an array of UTF-16 text changes relative to `from`,
or `text` with the full current note when a patch is not available. `head`
and `changes` fail if the note does not exist.

`save` takes `{ id, base_rev, text, conflict_updates? }`, with the revision from
the last read or save and the complete editor text. It returns
`{ rev, merged, patch, conflicts, ids, rejected_conflict_updates, broken_links, broken_links_total }`. The store
merges an older base with the current text. `patch` is `null` when no change to
the submitted text is needed; otherwise its ordered `{ from, to, insert }`
changes use UTF-16 offsets in that submitted text. Apply the patch and keep the
returned revision as the next base. If the person edited while the save was
running, map the patch over those edits before applying it.

`conflicts` lists the kept, base and submitted text for overlapping changes,
with an optional suggested resolution. Each conflict includes its author,
`keptAuthor` for the head revision's author when known, `at` for its anchor in
the conflict revision, and `blockId` when the paragraph has an ID. The stored
side is kept for the conflicting part. `ids` lists aliases, deleted IDs,
stripped pasted IDs and existing duplicates.

An editor that maintains an open conflict draft submits the kept text in
`text` and can send its changed draft in `conflict_updates`, an array of
`{ id, mine, fold_ids?, defer_mine? }`. `fold_ids` joins other open conflicts
into that primary conflict. A save accepts at most 50 distinct primary and
folded IDs and 1 MiB of draft text in total. For a join that needs several
saves, set `defer_mine: true` on intermediate batches with `fold_ids`. The
store combines the previously saved drafts for those members. Send the joined
draft as `mine` on the final batch without `defer_mine`. If the combined
intermediate draft exceeds 1 MiB, the update is rejected.

If a conflict is no longer open or its anchor has changed, the store skips
that update without refusing the text save and returns its primary ID in
`rejected_conflict_updates`. Discard rejected drafts and refresh the note. The
array is empty when no updates are rejected.

A save that changes no stored text keeps the current revision. `broken_links`
lists up to 50 links broken by IDs deleted in this
save, and `broken_links_total` is the total number of those links. Each entry is
`{ fromDoc, fromId, toDoc, toId }`: source note ID, source block ID or `null`,
target note ID, and target block ID. The built-in Notes page can use
`broken-links` to page through links to deleted blocks.

The host attributes a save from the Notes page to `person`, and a direct host
request to `host`. A host extension call or a page's server module call is
attributed to
`editor:<extension id>`, using the host-verified caller, not a payload field.
A Note agent tool write records `agent:<session id>` and fails without a
stored session. Revision writes, renames and deletes require a valid
identified origin.
Conflicts carry the same attribution.
The store refuses note text over 1 MiB; calls also have the extension request
and transport limits.

An editor must preserve bytes the person did not edit, including whitespace
and Markdown syntax. It must keep existing `^id` markers, though it can hide
them, and it must not generate IDs itself. When a paragraph is copied while
the original remains in the note, strip the ID from the pasted copy. A cut
and move keeps the ID.

### Notes page link requests

The Notes page's server module exposes these handlers. The built-in editor does
not call
`resolve-link` or `backlinks`. These handlers are not in `vera.notes`'s
`open_requests` and cannot be called by other extensions. Paragraph numbers are
zero-based source line numbers.

- `resolve-link` takes `{ target }`, the wiki-link target text. A resolved result
  is `{ status: "resolved", id, title, rev, block_id, paragraph, text }`.
  For a note link, `block_id` and `paragraph` are `null`, and `text` is the
  first 200 UTF-16 code units of the note. For a block link, `block_id` is the
  resolved ID, `paragraph` is its starting line, and `text` is the block text.
  A deleted block returns `{ status: "deleted", id, title, block_id, rev }`,
  where `rev` is the deletion revision, or `null` for an imported deleted ID
  with no restorable revision. An unresolved target returns
  `{ status: "missing" }` or `{ status: "ambiguous" }`.
- `backlinks` takes `{ id, cursor?, limit? }` and returns
  `{ backlinks, next_cursor, total }`. `total` is the number of distinct notes
  that link to the target. It is set on the first page only and is `null` when
  `cursor` is given. Each backlink is
  `{ id, title, paragraph, block_id, rev, text, updated_at }` for the source
  note. `block_id` can be `null`; `text` is the source line, without its line
  ending, truncated to 200 UTF-16 code units. `rev` is the source revision.
  Pass `next_cursor`, shaped `{ updated_at, id, paragraph }`, as `cursor` for
  the next page; it is `null` at the end. The limit defaults to 50 and is
  capped at 50.
- `suggest-titles` takes `{ query }` and returns `{ notes: [{ id, title }] }`.
  It matches note titles that start with `query`, ignoring case, and skips
  deleted notes. It returns at most 20 notes. A query longer than 256 UTF-8
  bytes returns `{ notes: [] }`.
- `broken-links` takes `{ id, after?, limit? }` for a target note and returns
  `{ broken_links, next_cursor }`. Entries have the same shape as on `save`.
  Pass `next_cursor`, shaped `{ fromDoc, fromLine, ordinal }`, as `after` for
  the next page; it is `null` at the end. The positive integer limit defaults
  to 50 and is capped at 50.
- `block-id` takes `{ id, base_rev, paragraph }` and returns
  `{ block_id, rev, patch }`. It reuses an existing ID or adds one. The patch
  is `null` or an array of `{ from, to, insert }` changes with UTF-16 offsets
  relative to `base_rev`. If the block changed, the result is
  `{ error: "paragraph_changed", current_text }` instead.
- `restore-block` takes `{ id, block_id, base_rev? }` and returns
  `{ rev, patch }`. The patch has the same shape and is relative to `base_rev`,
  or to the current text before restoration when `base_rev` is omitted. It
  rejects if the block already exists, the deleted block cannot be found, or
  its imported deletion record has no restorable revision.

The link index builds in the background after an existing store is upgraded.
Backlinks and broken-link results can be incomplete until indexing finishes.
Revision-writing handlers use the host-verified origin for attribution.

The store request suite runs with
`bun test test/extensions/notes/editor-contract.test.ts`. Example Q exceeds the
note save limit and runs against core in
`test/extensions/notes/conformance.test.ts`.

### Use Notes core

The `@nashaad/vera/notes-core` package subpath exposes the Notes merge and ID
helpers. It can run in a page's browser bundle or server module:

```ts
import { merge3, normalizePastedIds } from "@nashaad/vera/notes-core";

const result = merge3(baseText, myText, headText);
const normalized = normalizePastedIds(headText, pastedText);
```

The runtime exports are `merge3`, `liftIds`, `restoreIds`,
`normalizePastedIds`, `escapeStrayCarets`, and `MissingIdProvenanceError`.
Their merge, ID, and reparse types are also exported. Build a self-contained
browser module before adding it as a page: the page server transpiles the
page module but does not resolve browser imports. ID allocation belongs to the
Notes host, not the editor.

### Link a tool run to a page

A tool can return a notice that the transcript shows under its run, even when
the run is collapsed. Give the notice a `link` and the desktop draws a card
with the page's icon and your title, which opens the page in a content pane
when you click it. The text of the notice is still what the
terminal shows. The `link` and the notice never reach the model.

```ts
return {
    output: "Buried 3 buttons.",
    presentation: {
        kind: "tool_notice",
        text: `Loot page: ${vera.pageUrl("loot")}?spot=north`,
        link: { title: "North spot", page: "loot", query: { spot: "north" } },
    },
};
```

- `title` is at most 120 characters and says what the card opens.
- `page` is the id of one of your own pages. The host rewrites it to the page's
  path, `/x/acme.hoard/loot`, and drops a `link` that names another page
  or has other keys than `title`, `page` and `query`.
- `query` holds up to 8 text values, each at most 200 characters. The window
  resolves the path against the page server it is connected to, so a card keeps
  working across host restarts.
- Leave `link` out while `vera.pageUrl` is `undefined`. The notice then
  shows as text.

A notice may also have `action: "open_browser"`. The desktop offers Open Browser
when the Browser is available; the action opens it without enabling its tools.
The action and a page link may appear together. Other action values are refused.

## Put items in the Library

A page whose manifest entry sets `"place": "library"` can list its items in the
desktop Library. Add a `library` object to that entry:

```json
{
    "id": "artifacts",
    "label": "Artifacts",
    "server": "page-server.ts",
    "browser": "page.ts",
    "pane": true,
    "place": "library",
    "library": { "items": "library-items", "new": { "label": "Drawing", "query": { "new": "1" } } }
}
```

`library` is refused unless `place` is `library`. `items` names a route on the
page server and follows the same rules as route names. `new` is optional: its
`label` is 1 to 40 characters once trimmed, and its `query` holds at most 8
string values. `delete` and `star` are optional route names with the same rules.
Any other field is refused.

The items route answers `GET api/<items>?limit=N`, where `N` is 1 to 200, with
the newest items first:

```json
{
    "items": [
        {
            "id": "s1/plan",
            "title": "Launch plan",
            "updatedAt": "2026-12-21T10:00:00.000Z",
            "query": { "session": "s1", "artifact": "plan" },
            "preview": "preview?id=s1-plan",
            "excerpt": "Ship the library view first."
        }
    ],
    "total": 1
}
```

Each item needs an `id` of 1 to 200 characters, a `title`, an `updatedAt` time
and a `query` of string values. `starred` is optional and must be a boolean. `preview` is optional and is a path relative to
the page's `api/` route: it must not start with `/`, contain `..` or `://`, and
may be at most 300 characters. The preview is an SVG file. The desktop draws
only basic shapes from it: `svg`, `g`, `path`, `rect`, `ellipse`, `circle`,
`line`, `polyline` and `polygon`, with their geometry and plain stroke and fill
attributes. Text, images, styling, links, scripts and any other element or
attribute are dropped. An SVG over 100000 characters is not drawn. `excerpt` is optional and may be at most 300
characters. Titles are cut to 200 characters, and an empty title shows as
`Untitled`. An item with any invalid field is dropped, and the rest of its page
still lists.

The Library asks each library page for at most 200 items. A page whose route
throws, takes longer than one second or answers in the wrong shape is skipped,
and the other pages still list.

A page that declares `star` also serves `api/<items>?limit=N&starred=1`, which
must answer with only its starred items. The Library sends `starred=1` when it
lists starred items, and reads only the pages that declare `star` for that.
Under Starred only items with `starred: true` are shown, even when a page
returns others.

A page that declares `delete` or `star` gets item actions. The Library posts
`{ "id": "<item id>" }` to the `delete` route to remove an item, and
`{ "id": "<item id>", "starred": true }` or `"starred": false` to the `star`
route to star or unstar it. The route answers with a 2xx status on success.
A route that answers with another status or throws leaves the item as it was.
A route that takes longer than one second answers 504; the route keeps running,
so the outcome is unknown and the item may already have changed.

## Contribute skills

An extension can ship [skills](skills.md). List directories inside the
extension under `contributes.skills`. Each one holds skill directories laid out
like `~/.vera/skills/`:

```json
{
    "id": "acme.charts",
    "version": "1.0.0",
    "sdk": "1",
    "entrypoint": "./extension.ts",
    "capabilities": [],
    "contributes": {
        "skills": ["./skills"]
    }
}
```

```text
acme.charts/
├── vera.extension.json
├── extension.ts
└── skills/
    └── read-map/
        └── SKILL.md
```

Skills need no capability, so `extension.ts` only needs an empty `activate`:

```ts
export function activate() {}
```

- Each entry is a relative path inside the extension. An absolute path, a `..`
  segment, or a duplicate entry stops the manifest from loading, and
  `/extension list` shows the extension as failed.
- A disabled extension contributes no skills.
- A home or repo skill with the same name replaces the extension's.
- Vera reads skills from the copy it loads: the installed copy, or the
  checkout named in `VERA_EXTENSIONS`. A change to a skill there shows after
  the next completed turn, without restarting the host. To pick up edits to
  the source of an installed extension, run `/extension remove <id>`, then
  install it again.
