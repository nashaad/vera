---
title: "Project records"
description: "Store a project's title, ask, description, sessions and values, and read or change them through host requests."
---

# Project records

A project record holds one project's title, ask, folder list, description,
coordinator and thread sessions, and named values. It is not a conversation and not a repo. The
included `vera.projects` extension owns the records in the selected home and
serves them through host requests, so the terminal, the desktop, scripts and
other programs read and change the same data. The extension also registers the
`coordinator` and `thread` agents.

## Turn Projects off

Projects is on by default. To turn it off, add `"vera.projects"` to `disabled_included_extensions` in Home config. The change takes effect at the next host start. The desktop reads the setting when it starts, so after changing it, restart both the host and the desktop:

```json
"disabled_included_extensions": ["vera.projects"]
```

## Where records live

Records are files under the selected home:

```text
<home>/extension-data/vera.projects/projects/
    index.token
    <project id>/
        project.json
        plan.md
        description.md
        files/
        threads/<session id>/plan.md
```

`project.json` is the authoritative record. A write goes to a temporary file in
the same folder and is renamed over `project.json`. Files are readable only by
the account that runs Vera (0600), and folders are 0700.

Every record write rewrites `index.token` with a random value. `for-session`
reads the token and the projects folder's stamp to decide whether it can reuse
a cached non-membership, and a refresh reads the token before it scans the
folder. The token is not a record: `list`, `get` and the scan ignore it.

`create` makes the project folder, `files/`, `plan.md`, `description.md`, then
`project.json` last. If the record write fails, the folder is removed. `files/`
is where the project works when it lists no folders, and where its own files
live. It is also a file root in the desktop: each listed folder is a root, and
`files/` is one only while it holds something. `plan.md`
starts with a `# Plan` heading and an `## Open questions` section, and the store
never rewrites a plan that already exists. `description.md` starts with
`## Goals`, `## Scope`, `## Budget` and `## Decisions`, in that order, with no
other text. `add-session` with role `thread` makes
`threads/<session id>/plan.md` from the same template before writing the
record. Removing a session keeps its thread folder and plan.

## The record

```json
{
    "schema_version": 1,
    "id": "proj_01J...",
    "title": "Chart the crow's route",
    "ask": "Find where the shiny buttons went.",
    "folders": ["/Users/me/Projects/crow", "/Users/me/Projects/maps"],
    "created_at": 1765000000000,
    "updated_at": 1765000000000,
    "sessions": [
        { "id": "<session id>", "role": "coordinator", "values": {}, "added_at": 1765000000000 }
    ],
    "values": {
        "status": { "value": "reviewing", "by": "my-script", "at": 1765000000000 }
    }
}
```

`id` is `proj_` plus a 26-character Crockford ULID. A project keeps its ID when
its title changes. Times are epoch milliseconds. `folders` is a list of zero to
32 absolute folder paths, canonicalized to their real paths and in the order
the user chose them. A path that names the same folder as an existing entry,
including a symlink to it, is not added again. `create` and `add-folder`
refuse a path that does not exist or is not a directory. A stored folder that
later disappears stays on the record and reads back normally, so the user can
still remove it. A record written before the list existed holds one `folder`
string instead; the store reads it as `[folder]` and writes `folders` on the
next save. The folder list is where the project's sessions run, not the
project's storage: the record's own files stay under
`<home>/extension-data/vera.projects/projects/`. `sessions` is a list. A role
is `coordinator` or `thread`, and a project can have several coordinators,
zero sessions or zero coordinators. A session also stores `added_at`, the store
clock when it joined; records written before that field may omit it.

A thread session also stores its latest report: `status`, `summary` and
`reported_at`; plus `read_at` and `resolved`. `status` is `working`,
`needs_you`, `ready_for_review` or `done`. `summary` is one line of at most 200
characters. The three report fields are written together by `report-thread` and
read as a unit: a record with only some of them, or any of them on a
coordinator, is refused as malformed. `read_at` is written by its own request.
`resolved` is written by `set-thread-resolved`, set by a `done` report, and
cleared when the thread's next turn starts. Records written before these fields
simply omit them.

`description_version` is not stored. The description's version is the hash of
its current text, computed on demand, so a hand edit changes it. A record
written by an earlier build may still contain a `description_version` field;
the store ignores it.

Values sit on the project and on each session. A value is
`{ value, by, at }`: the value is any JSON value except `null`, `by` is the
caller's label, and `at` is the store's clock. Setting a key overwrites it in
place and setting it to `null` removes it. No history is kept.

## The description

`description.md` holds the project's markdown description. It sits beside
`plan.md` in the project folder and is capped at 65,536 bytes of UTF-8. The
store reads it on demand and never caches it, so a hand edit is visible to the
next `get-description`.

The description's `version` is the SHA-256 of the bytes in the file, as 64
lowercase hex characters. The bytes are decoded as UTF-8 for `text`, so a file
that is not valid UTF-8 shows replacement characters while its version still
covers the stored bytes. A missing file reads as the template, so its version
is the template's hash. The version is not stored in `project.json`: a hand
edit changes the hash, while a counter would keep reporting the old version.

Reading a project whose `description.md` is missing returns the template text
with the template's hash. A read never writes the file.

`description.md` must be a regular file. A directory, symlink or FIFO in its
place is refused with 409 and
`project description is not a regular file <path>`, without opening it. A
directory is a hand repair: remove it and let a write create the file;
`set-description` cannot replace it.

`set-description` replaces the whole text. `base_version` is a 64-character
lowercase hex string. It must equal the hash of the current file, or the
template's hash when the file is missing. A stale value is refused with status
409, code `stale_description_version`, and the message
`stale description version: current description version is <hash>; read the description again and retry`.
The host socket carries only the message, so a socket caller recognizes a stale
write by the `stale description version` prefix; the code is carried for
in-process callers such as the coordinator tools. A `base_version` that is
neither a 64-character lowercase hex string nor `oversized` is refused with
400. Text whose UTF-8 bytes hash to the current version writes nothing and
returns the current version and `updated_at`.

A hand edit that is later reverted restores the earlier hash, so a caller
holding that hash can write again.

When `description.md` is larger than 65,536 bytes, a hand edit made it so.
`get-description` refuses with 409 and
`project description is larger than 65536 bytes` without reading the file.
The store checks the lstat size, opens the file, checks the descriptor and
reads at most 65,537 bytes, so a file that grows during the read is still
refused. `set-description` does the same before hashing the current file. To
replace such a file, send `base_version: "oversized"`; the string is refused
with 400 when the file is within the cap, and any 64-character `base_version`
is refused with 409 while the file is oversized. The replacement text must
still be at most 65,536 bytes.

A change writes `description.md` first and `project.json` second, and moves
`updated_at` so the project sorts to the top of `list`. If the text write
fails, the old text and the old version stay in place. If the record write
fails after the text is written, the store restores the old text, so a retry
with the old `base_version` works. An oversized file is held by a hard link
during the replacement and put back on failure. A crash during that
replacement can leave a `description.md.<pid>.<token>.old` hard link beside
the file; it is harmless and left in place.

`list` and `get` never read `description.md`. A list row does not carry the
version, and `get` has no description field.

## Requests

Every request is available over the selected home's direct host socket to any
process run by the same user, including the desktop, the terminal, the CLI and
scripts. Other extensions cannot call these handlers.

| Request | Payload | Reply |
|---|---|---|
| `list` | `{ query?, cursor?, limit?, sessions? }` | `{ projects, next_cursor, total }` |
| `get` | `{ id }` | the project record |
| `create` | `{ title, ask?, folders? }` | `{ id }` |
| `update` | `{ id, title?, ask? }` | `{ id, title, ask, updated_at }` |
| `delete` | `{ id }` | `{ deleted: true, sessions }`, where `sessions` lists every session id in the project. The project folder moves to `.trash/`. |
| `add-folder` | `{ project_id, folder }` | `{ folders, updated_at }` |
| `remove-folder` | `{ project_id, folder }` | `{ folders, updated_at }` |
| `add-session` | `{ project_id, session_id, role }` | `{ session, updated_at }` |
| `remove-session` | `{ project_id, session_id }` | `{ removed: true, updated_at }` |
| `set-values` | `{ project_id, session_id?, set }` | `{ values, updated_at }` |
| `report-thread` | `{ project_id, session_id, status, summary }` | `{ report: { status, summary, reported_at }, updated_at }` |
| `mark-thread-read` | `{ project_id, session_id }` | `{ read_at, updated_at }` |
| `set-thread-resolved` | `{ project_id, session_id, resolved }` | `{ resolved, updated_at }` |
| `get-description` | `{ project_id }` | `{ text, version, updated_at }` |
| `set-description` | `{ project_id, text, base_version }` | `{ version, updated_at }` |
| `for-session` | `{ session_id }` | `{ project: { id, title, role, folder, files, folders, plan_path } }` or `{ project: null }` |
| `for-project` | `{ project_id }` | `{ project: { id, title, folder, files, folders, plan_path } }` or `{ project: null }` |
| `list-roots` | `{ project_id }` | `{ roots: [{ name, path, kind }] }` |
| `list-files` | `{ project_id, folder?, cursor?, limit? }` | `{ folder, root, files, total, next_cursor, truncated }` |
| `owned-sessions` | `{ session_ids, within? }` | `{ owned, coordinators }` |

`list` orders by `updated_at` descending, then `id` descending. The cursor is
`{ updated_at, id }` and means "after this project". `query` is a
case-insensitive substring of the title or the ask. `total` counts every match,
not just the page. A list row holds `{ id, title, created_at, updated_at,
session_count, coordinator_count }`, without the ask or the values. With
`sessions: true`, each row also carries `sessions: [{ id, role }]` in record
order, so one page names a project's sessions without a `get` per project.
A non-boolean `sessions` is refused with 400.

`update` changes only the fields you send and rejects a call that sends
neither. It changes `updated_at` only when a value changed. The folder list is
not part of `update`; `add-folder` and `remove-folder` change it one folder at
a time. `add-folder` refuses a relative path, a path that does not exist, one
that is not a directory, a duplicate (it returns the current list without a
write) and a 33rd folder. A duplicate is judged by canonical path, so a
symlink to a listed folder adds nothing. `remove-folder` refuses a folder that
is not listed and removes exactly that entry; a listed folder that has since
disappeared can still be removed. Both accept only an absolute path of at most
4 KiB. Removing a folder revokes every `start_thread` write grant for it
on every session in the project, including a grant the person approved
directly, immediately.

`add-session` records membership; the session itself may not exist yet. The
store keeps a session in one project for every write it makes. A hand-edited
or unreadable record can break that, and the store does not repair it. While a
record is unreadable, its sessions are not reserved. Adding one that belongs
to another project is refused, and the error names the owning project.

`set-values` writes one owner per call: the project when `session_id` is
omitted, or one session when it is present. `set` is
`{ key: { value, by } }`. Existing keys are overwritten, unknown keys are
added, and `value: null` removes a key. An unchanged write does not change
`updated_at`.

`report-thread` writes a thread's status, one-line summary and `reported_at`,
and moves the project's `updated_at`. Only a thread session has a report; a
coordinator id is refused with 400. The status must be one of the four values.
The summary is trimmed and every run of whitespace becomes one space, and it
must be 1 to 200 characters after that. A report replaces the previous one. A
`done` report also sets `resolved` to true. `mark-thread-read` sets `read_at`
and leaves the project's `updated_at` alone. `set-thread-resolved` sets
`resolved` and moves `updated_at` only when the value changed. Both accept only
thread sessions. Any new turn in a thread clears `resolved`, whether the person
sends the message or the coordinator calls `message_thread`; the extension does
this from a pre-turn hook as the turn starts.

`owned-sessions` tells the desktop which of up to 100 session ids a project
lists, so the sessions list can leave them out. `owned` holds those of
`session_ids` that are a project's thread or its first coordinator, in request
order and without repeats. A later coordinator is not in `owned`. `within`,
from 1 to 1000, keeps only sessions of the `within` most recently updated
projects in `owned`. `coordinators` holds those of `session_ids` that are any
coordinator of any project, whatever `within` says. More than 100 ids, a non-string id or an invalid `within` is refused with 400.

`for-session` is how a session finds its folders. A coordinator's `plan_path` is
the project's `plan.md`. A thread's is its own
`threads/<session id>/plan.md`. `folder` is the project's storage folder,
`files` is its `files/` directory, and `folders` is the user's folder list. An
unknown session returns `{ project: null }`.
`for-project` is the project half: `{ project_id }` returns the project's id,
title, folder, `files`, `folders` and `plan_path`, or `{ project: null }`.

`list-roots` lists each listed folder in the order it is stored, named by its
basename, with `kind: "folder"`, then the project's own `files/` directory as
`kind: "files"` only when that directory holds at least one entry other than
`.DS_Store`. The check reads at most 20,000 entries and stops there, so a
directory past that reads as empty. The Context table sorts the roots by name
after the artifacts, because a root has no edited time. `path` is absolute and
canonical. Two folders with the same basename appear as two roots with the same
name and different paths.

`list-files` reads one root. Without `folder` it reads the project's own
`files/` directory. With `folder`, it reads that directory when it is inside a
listed folder or inside `files/`; any other path is refused with 400, and a
missing path with 409. `root` in the reply is the project root that contains
the listed folder, so a caller can pass it to a file read for containment.
Each row holds `{ name, kind, size, modified_at }`, where `kind` is `file` or
`folder`. The store reads the directory in the order it returns entries and
keeps the first 20,000 listable entries. It stops there, sorts those by
`modified_at` descending and then name ascending, and pages from that list. The
order is newest first among the entries read: an entry the scan never reached
is not listed, so a directory above the cap can hide a newer entry that the
directory returned later. `limit` is 50 by default and clamped to 100.
`truncated` is true when more listable entries remained after the stop; `total`
then counts the 20,000 entries read. The scan still reads the rest of the
directory to set `truncated`, but entries past the stop are never listed. `next_cursor` is `{ modified_at, name }` for the next page or
null. `.DS_Store` and entries that are neither a regular file nor a directory
are left out. An entry whose real path leaves the root is skipped: a symlink to
a file or folder outside the root is not listed, while a symlink whose target
stays inside the root is listed normally. A listed folder that is itself a
symlink to an outside directory is refused with 400. A missing `files/`
directory reads as empty; one the host cannot read is 409. An unknown project
is 404. A cursor whose name is `.`, `..`, contains `/`, `\` or NUL, or whose
timestamp is in the future is refused with 400.

`get-description` returns the description text, its content hash as `version`,
and the project's `updated_at`. `set-description` returns the new hash and the
project's `updated_at`.

## Coordinators and threads

`start_project_coordinator` is a host request, not an extension request:
`{ project_id }`. It creates a full session with the
`coordinator` agent, titled after the project, and runs it in the project's
first listed folder. A project with no folders runs its coordinator in the
project's `files/` directory, which the host creates if needed. The workspace is
chosen when the session starts: adding or removing a folder later does not move
an existing coordinator, and no migration moves one. A second
coordinator on the same project is titled `<title> 2`, a third `<title> 3`. The session is added to the
record with role `coordinator`, and the coordinator's session gets a permission
grant for each listed folder, so `start_thread` needs no approval for a listed
folder or for its default folder. Removing a folder revokes every
`start_thread` write grant naming it on every session in the project, including
a grant the person approved directly, at once and while the coordinator is
running. A running thread holds no `start_thread` grant for the folder; its
session grant covers its plan only. Removal neither stops a thread running in
that folder nor changes its access.

The coordinator's own context window comes from
`projects.coordinator_context_limit` in `config.json` (default `400000`), capped
by the model's known window, instead of the global `context_limit`. Only the
coordinator session itself gets that ceiling. Threads, the subagents a
coordinator spawns and every other session keep the global `context_limit`.
A new session records the role when it is created, so a resume keeps the
ceiling without asking the projects extension. In a coordinator session, the
Settings > Context row reads and writes `projects.coordinator_context_limit`;
in every other session it reads and writes the global `context_limit`.
Manual: [Context limits and compaction](context-levers.md).

A coordinator works over a long horizon and does as much as it can through
threads. It has fourteen tools: `start_thread`, `message_thread`,
`read_thread`, `thread_status`, `close_thread`, `read_description`,
`write_description`, `read`, `list`, `grep`, `artifact_write`, `artifact_edit`,
`artifact_read` and `artifact_comments`. It has no skills.

The `thread` agent also has the `report` tool. It takes `status`, one of the
four values above, and `summary` and writes the thread's report to the project
record. It is offered only to a thread, not to a coordinator, and it does not
move the thread's turn or close it.

The coordinator's `read_description` and `write_description` act on the caller's
project and take no project id. `read_description` returns the description text
and its version. `write_description` takes the whole new text and the
`base_version` it was read at and returns the new version. Both call the same
in-process requests as a socket caller, before the socket would drop the code,
so they map a stale version to `The description changed since you read it. Call
read_description and apply your change to the current text.`, a text over the
cap to `The description is over 65536 bytes. Shorten it.`, and an oversized file
to `The description file is over 65536 bytes, so it was not read. Write a shorter
replacement with base_version "oversized".` A read never writes.

A thread is a full session with the `thread` agent, not a subagent.
`start_thread` adds a thread to the project and creates its session in the
project's first listed folder. Its `folder` argument names another listed
folder, relative to the coordinator's workspace or absolute, and a folder
outside the list goes through the usual session approval, answered by the
coordinator; project-owned permissions are not involved. With no `folder`, a
thread runs in the coordinator's workspace, the project's first listed folder
or its `files/` directory, and needs no approval. With no listed folders, a
thread runs in the project's `files/` directory. The thread gets a session
permission grant to edit and write its `plan.md`. The host attaches the
person's message from the coordinator's current turn ahead of the brief in the
same turn. `message_thread` sends to a live thread, or resumes a parked or closed
one first, clears its `closed` value and sends. `read_thread` returns recent
user and assistant text, or one message in 32 KiB pages. `thread_status`
reports each thread's title, status, live flag, last update and its latest
report when it has one. `close_thread`
closes the thread's live tree, keeps its transcript and record entry, and sets
`closed`.

The person's message is the first person message of the turn the call runs in,
attached byte for byte with its image attachments. The coordinator cannot alter
or omit it, and it never writes the person's words itself. A turn with no person
message, such as one that reacts to a thread report, forwards nothing. A thread
receives each person message once per turn, including the message that started
it. Clients show the exact label `Forwarded from project chat` in the person's
own message style. The message that starts a thread is its transcript's first
bubble; a message forwarded by `message_thread` appears where it is sent.

A thread title is 1 to 200 bytes and a brief is 1 to 32 KiB. `read_thread`
returns 20 messages by default, at most 50,
each at most 4 KiB and 16 KiB in total; one message page is 32 KiB.

`start_thread` appends `Project description: <path>` as the last line of the
thread's first message, with the absolute path to the project's
`description.md`. The thread reads it with its normal `read` tool and gets no
description tool and no write right. A project made before this version may not
have the file: the path is still sent, and the thread's read returns its normal
missing-file error.

The same message is stored with a `brief` marker that holds that path as
`descriptionPath`, and the transcript sends it on the thread's `user` history
entry and `user_prompt` update. Only the opening message has it: a
`message_thread` message carries `sourceAgentId` alone. The marker is not part
of the prompt text. A thread with no forwarded person message shows
the marked message as a card headed `Brief from coordinator`, with the brief
text and the path as a `Project description` chip that opens the file with the
system's default application. In a thread whose transcript opens with the
forwarded person message, the brief sits under that bubble as the same heading
alone, collapsed, and expands on click. A thread started before this version
shows its opening message as an ordinary one.

Thread plans are internal. `plan.md` stays at the project's `plan_path` and no
prompt mentions it.

## Thread wakes

A coordinator is told when a thread it started or messaged finishes a turn. The
host decides this from the project record and the thread's turn start: a turn
that began with the coordinator's prompt ends with a wake in the coordinator's
session, and a restart between the send and the turn's end changes nothing. A
failed send records nothing.

A turn that ends with text records a wake in the coordinator's session and
starts a turn for it, so the coordinator tells the person what the thread did.
The wake text is:

```text
Thread "<title>" finished its turn.
Reply:
<the thread's reply, cut in the middle at 8 KiB>

Tell the person in a sentence or two what this thread did
and what comes next, if anything.
```

When the thread filed a report with its `report` tool during that turn, a
`Report: <status>, <summary>` line follows the first line. A report filed in an
earlier turn is not repeated.

A turn that ends without a text reply wakes nothing. A turn that ends with an
error wakes with `Thread "<title>" stopped with an error: <message>` and asks
the coordinator to say whether it will retry. A turn the person stops wakes with
`Thread "<title>" was stopped before it finished.` and tells the coordinator not
to restart it unless asked. A person's own turn in the thread wakes nothing:
only a turn containing the coordinator's prompt produces a wake. `message_thread`
sent during a wake turn therefore keeps the loop going only as far as the hop
limit allows.

Threads whose turns finish within 250 ms of each other produce one wake, with one
entry per thread in the order they finished. Wakes are delivered at the start
of the coordinator's next turn. A working coordinator, or one waiting on an
approval, is not interrupted: the wake waits for the turn after. A parked or
closed coordinator is reopened, and the wake runs as a turn at once. A stored
wake is delivered the next time the coordinator's session opens. A wake is
stored when its turn ends, before the 250 ms delay, so a restart inside the
window does not lose it.

A wake carries the lowest hop among its waiting thread turns. A
`message_thread` call during a wake turn starts the
next hop, and a wake above the third hop is stored without starting a turn. A
coordinator gets at most six wakes in any 60 seconds, the same limit as peer
messages. A wake held back by either limit is delivered with the coordinator's
next turn.

The desktop shows a wake as a card headed
`Thread "<title>" has something for you`.

The hidden catch-up context below is separate: a wake turn may also carry the
same thread turn as hidden context. A report carried by a wake is not repeated
in that context, though it can show twice when recording that a wake carried it
fails.

## Thread context for coordinators

Every coordinator in a project receives the completed turns of the project's
thread sessions as hidden user context before its next turn. The host adds this
context; an extension, a tool call or a coordinator request cannot. A
coordinator never sees thread tool calls, tool results, files or reasoning.

A completed turn becomes one hidden user message:

```text
Person in thread "<title>":
<what the person typed>

Thread "<title>" replied:
<the thread's reply>
```

The title is the thread session's title on one line, cut to 80 characters; an
untitled thread uses its session ID. A delivery-derived user message is not
person text: only what the person typed is copied. A user-role prompt carrying
`sourceAgentId` is also not person text: another session sent it, not the
person. If it also carries forwarded words, the whole prompt is skipped; the
reply is still copied without a person block. Words forwarded from project
chat contribute no person text because the coordinator already has them.
Replies from turns that began with a delivery are copied without a person
block. In a turn that reaches a final answer, only that final assistant
message is copied; text before a tool call is not. A turn that ends at a tool
call or without a final assistant message is copied once a later user prompt
follows it, with its person text and last text reply, or no reply. A turn with
no later prompt waits. A hook continuation replaces the earlier assistant
message, and an empty assistant message does not replace it. A message that
stops for length is continued only by the next assistant message with text; a
tool call or a hidden assistant message in between discards the cut text, and
the final answer replaces it. Several text parts in one message and length
continuations join with nothing between them.

A thread's report is delivered on the same path as its turns, as one more
hidden user message after the copied turns:

```text
Thread "<title>" reported <status>:
<summary>
```

A report is delivered when its `reported_at` is newer than the last one kept
with the coordinator's cursor. The latest report is also delivered when a
coordinator first sees a project, whatever its age: a report is current state,
so an older one still says where the thread stands. A report whose text is
already in the coordinator's session is not appended again, so a catch-up whose
cursor cannot be saved does not duplicate it on the next pass, and a repeated
report with the same status and summary adds nothing.

After the messages the host appends one soft harness line:
`Caught up with 1 new turn from thread "<title>".` or `... 2 new turns ...`.
When a report was delivered too, it says
`Caught up with 1 new report from thread "<title>".` or
`Caught up with 2 new turns and 1 new report from thread "<title>".` The turn
count is the number of completed turns from which anything was copied.

On a coordinator's first catch-up in a project, each thread's cursor starts at
its current completed head, so earlier history is not replayed. A thread with
no completed head, or one that is working or parked at first sight, gets a
time-only cursor and starts from its next completed turn. A thread added later
starts from its `added_at` time, so only turns that began after it joined are
copied; an older entry without `added_at` starts at the moment it is first seen.
If a cursor's message is no longer on the thread's active branch, its saved time
restarts the read at the first turn after it. A turn with no later prompt and
no final assistant message is left for a later pass. A coordinator that is working
or unavailable is left alone; no cursor advances, and a later pass retries. A
deleted project leaves the retry set, and a malformed project reply keeps it.

A catch-up copies at most the newest turns whose wrapped text totals 32 KiB, so
at least one turn always fits. When older copyable turns are left out, a hidden
note before the copied turns says
`[Left out <K> earlier turns from thread "<title>". Read them with read_thread.]`.
The cursor moves to the last completed turn read. If a page cannot be read,
nothing is applied and a later pass retries.

A single message over 8 KiB keeps its first 4 KiB and last 4 KiB on UTF-8 code
point boundaries, with `[Cut <n> bytes from the middle. The full message is in
thread "<title>".]` between them.

Cursors are per coordinator at
`<home>/runtime/project-context/<coordinator session id>.json`. A thread entry
holds the last message, its time and the last delivered report time. The file is
written atomically, holds at most 200 thread entries and 32 KiB, and is deleted
when the coordinator is trashed. If it is missing or corrupt, the next pass
treats the project as a first sight, logs one warning and delivers each thread's
latest report. If it cannot be read for another reason, that coordinator is
skipped and the project stays due for a later pass.

## Desktop

Unless `vera.projects` is disabled, the window loads the first 50 projects,
with their session IDs and roles, and the Sessions sidebar shows them as a
Projects group above its session groups. Hiding the sidebar keeps the loaded
list and an open project view. `Show more` adds
50 at a time up to the 200 project cap. Projects past the 200 most recently
updated are not listed; the group then ends with `Showing the 200 most recently
updated of N projects`, where N is the total number of projects. The line is
plain text, takes no focus and does nothing when clicked. A project returns
to the list when it is updated. A project's coordinator and threads, and their
subagents, appear under the project and not in the sessions list, as long as
the project's row is drawn: while the Projects group is open (a project past
the loaded pages is reached with `Show more`, up to the 200 project cap) or
while the project is pinned. With the group closed, an unpinned project's
threads appear in the sessions list, as do the threads of projects past the 200
cap. A coordinator, with its subagents, does not appear in the sessions list,
whether the group is open or closed. A project's second or later coordinator
has no row of its own in the sidebar. The desktop asks about the first 1000
rows of the sessions list, so a coordinator below them, of a project outside
the loaded pages, is listed. Until the project list has loaded, coordinators
are listed as sessions. A session pinned on its own stays under Pinned with its
subagents and also shows under its project; only the sessions list leaves it
out. A pinned project sits under Pinned
before the pinned sessions and leaves the Projects group. A pinned project
outside the loaded pages is read by id and still shows under Pinned; one the
host no longer has is hidden and its pin stays. The group and its `Show more`
stay while more pages exist, even when every loaded project is pinned. The
loaded pages reload when the window gains focus (at most once every 30 seconds)
and when the session list gains a session newer than any seen before (at most
once a second). A host event naming a project that gained a thread reloads
them at once, so the new thread's Chat opens without waiting for either. A
reload reads the pages already open into a local list and
swaps it in once, so the visible rows do not shrink while it reads and a
failed reload keeps them. A reload requested during another runs once after
it. Collapsing the Projects group drops it to the first 50 projects; the
pinned rows stay, and a reload cancelled by the collapse runs when the group
opens again. The
first time, the most recently updated project starts expanded. An expanded
project shows up to 25 thread rows, and `Show more` adds 25. Project pins,
expanded projects and whether the Projects group is closed persist; the thread
page size lasts for the window run.

A project row shows the project icon at the left edge, then the title, status,
time, an expand caret and a Pin or Unpin button. The time sits in the same
column as a session row's time, and the caret sits right of it. Thread rows sit
one step in, under the title, with their status and time in the project's
columns, and never list subagents. Selecting the Projects header's title or its
caret collapses or expands the group; the caret shows on hover, or while the
group is closed. A project without a chosen icon shows a generated glyph from
its project id, as a subagent does. Hovering the row reveals its `…` button over
the time column; its menu holds Rename… and Change icon…. Rename opens a small
dialog holding the project name; an empty name or one over 200 bytes is refused
before any request, and Rename sends the `update` request and reloads the project
list, so the row and the Context title show the new name. Change icon… opens
the same picker as a session row. The
chosen emoji or glyph color is kept in the desktop session tags file under
the project id. Project icons are display state for this desktop only and are
not part of the project record or any request. Its status is Waiting on you
when any session waits, otherwise Working when any works, otherwise Idle.
Thread rows show the session title, status and time, or the first eight
characters of the session ID when no live row exists.
Only an expanded project reads the coordinator and thread names for its
sessions outside the loaded session rows. It reads each visible id once when
the project expands, asks for newly shown ids when the thread page grows, and
retries unresolved ids when the list changes (Show more projects, a pin change
or a reload). An id the host cannot resolve is not asked for again until the
project collapses and expands, or the list changes. Names stay cached only
while their project is expanded and on screen; collapsing the project or
closing the Projects group releases them, except for a pinned project that
stays visible under Pinned. A project has at most 100 sessions, with or
without a coordinator, which bounds its expanded thread list. There is no
polling and no count-based eviction.

The Projects group header has a `+` button that opens New project, including
when the group lists no projects. The dialog has a Name, an optional Goal that
becomes the coordinator's first instructions, and an optional Folders list. A
folder is added with Add folder, which opens the folder picker, or by dropping
folders on the dialog; each row has an x button that removes it. The list holds
up to 32 folders. Create needs only a name, and sends the list with the create
request. A title is at most 200 bytes, a goal at most 2 KiB and a folder path at
most 4 KiB.

Create makes the project first with `vera.projects` `create`, then starts its
coordinator with `start_project_coordinator` and the project id alone. The host
runs the coordinator in the first folder, or in the project's `files/`
directory when the list is empty. A double
click makes one project because Create is disabled while the request runs. The
new project joins the Projects group when the coordinator start returns, and a
successful start opens the project view: the coordinator's Chat in the center
and the project's Threads panel in the right pane. Escape and a click outside
the dialog close it without creating anything.

A failed request keeps everything typed and shows one message. An empty title,
a title over 200 bytes, a goal over 2 KiB, a relative folder path and more than
32 folders are refused before any create request. A listed folder that does not
exist is also refused before any create request. If the folder check itself
fails, the
dialog says `Vera could not check the folders. Try again.` and sends no
request. A folder check that does not answer in 10 seconds does the same. At
the 1,000 project limit the create request is refused and the dialog says
`You have reached the 1000 project limit.` A create that times out
shows `The host did not answer in time.`; any other create failure shows the
host's message. When create succeeds but the coordinator does not start, the
project is kept, the Projects group reloads, and the dialog says `The project
was created, but its coordinator did not start: <host message>.` If the start
request times out after 20 seconds, the dialog says `The host did not answer
in time.` With no running host, a start says `The host is not running. Restart
Vera and try again.` A host whose connection fails, or whose reply is too
large, says `The host did not answer the project request.`; the raw error goes
to the log only. Once the project exists the name, goal and folder list are
disabled, and the primary button becomes `Start coordinator`; it retries the
start with the same project id and never changes the stored folders or creates
a second project.

Clicking a project opens its first coordinator in the center and shows the
project's Threads panel in the right pane. Opening that coordinator from the
session list, search, recents or a restored tab does the same. The center holds
only that coordinator's chat: a coordinator chat already open in the right pane
moves to the center, other center tabs close, and any other pane opened for the
project goes to the right pane. If you close the right pane on the project's
page, it stays closed as the project updates, and the coordinator starting a new
thread opens it again. Opening one of the project's threads from those
places opens the project with that thread selected beside the coordinator.
Opening a project closes the right pane's Chat tabs for other projects'
sessions, including tabs restored at startup; chats that belong to no project,
such as Help, stay. Opening a session that belongs to no project leaves the
project: the chat takes the center under the normal tab limit and the fixed
project tabs go away. Hiding the sidebar does not leave the project: the
project view, its fixed tabs and its center limit stay.
Return to the project from the sidebar. A project with no coordinator opens
nothing.

The right pane has two fixed tabs, Threads, with a list icon, the project's
thread count in a badge and the accent fill on the open Threads badge, and
Context, with a layers icon, before the usual `+` launcher. While a project view
is open, the main header shows the project's icon in a rounded tile and its
name in place of the page title. Threads groups the project's
thread sessions as Working, Waiting on you, Ready for review and Idle, and a
group with no rows is left out. Each row shows a state icon, title,
one-line summary, age and an unread dot; a resolved thread also shows a small
check after its title; hovering a row shows its actions. The summary is the
thread's state. Clicking a row opens that thread's Chat as a right pane tab,
and a one-line `Threads > <thread title>` breadcrumb sits above the chat.
Clicking `Threads` returns to the list. The title is cut with an ellipsis and
reads in full on hover. An unresolved thread's breadcrumb ends with `Resolve`,
which sets the thread resolved. A resolved thread's chat shows a banner above
the composer, `This thread is resolved. Send a message to reopen it.`, with a
`Reopen` button that clears the flag. Sending a message, or the coordinator
messaging the thread, reopens it. The breadcrumb shows only for a Chat that
is a thread of the open project, in the right pane. A Chat tab already showing
that thread is focused instead of duplicated. When the
coordinator starts a thread, that thread's Chat opens as the active right pane
tab as soon as the host reports the new session, named by the title in that
report; threads started together each get a tab, with the newest active. `+` opens
the pane picker, and those panes follow the selected thread, or the coordinator
when no thread is selected; a `Following: <title>` line says which.

Context shows the project title with a Rename action, then the project
description as an Instructions card, then Folders. Edit on the card swaps the
text for a textarea with Save and Cancel. Save sends `set-description` with the
version read with the text, and the card shows the new text; a refusal shows
its message under the editor and keeps the draft. A stale version re-reads the
description, keeps the draft and asks for Save again. Cancel closes the editor
and keeps the stored text. Each folder row shows the path shortened with the home
folder as `~` and the
full path on hover; clicking the path reveals the folder in Finder. Remove asks
for confirmation and says that the project's permission to start threads there
is revoked now, running threads are not stopped, and new threads there need
approval. Add folder opens the folder picker and adds the result. With no
folders, the section says the project works in its own files folder and offers
Add folder. A failed add or remove shows the message in the section. The list
holds up to 32 folders.

Below a Pinned area marked `Drop files to pin`, which does not accept files
yet, the table lists the project's artifacts and then one row per file root:
each listed folder, named by its basename with the full path on hover, and the
project's own `files/` folder only when it holds something. Clicking a root
reads that folder one level at a time; a folder row inside it goes one level
deeper, and Back returns one level, then to the root list. The table holds one
page of up to 50 entries at a time; Next page and Previous page replace it and
read that page again. Rows are newest first among the entries read. A directory
with more than 20,000 entries ends its last page with `The list is partial: this
folder has more than 20,000 entries. Only the first 20,000 read are listed,
newest first among them.` and a link that reveals the folder in Finder. A missing
folder reads as empty, and an unreadable one shows a message in the table.
Clicking an artifact opens its page in the right pane. Clicking a file opens it
in the Files pane.

A coordinator message that starts a thread or successfully messages one
carries a chip for each such thread under it. A chip shows the thread's title
and its state: a spinner while it works, `!` when it needs the person, `✓` when
it is ready for review, a check when it is done, and no mark when it is idle
with no report. The state follows the thread's latest report and its running
session. Clicking a chip opens that thread in the right pane, except a chip for
a start that has not returned a thread id, which is not clickable. The bold
thread name in `The new thread is ready: **X**.` also opens that thread. A chip
for a messaged thread the project does not list shows its title only: it is not
clickable and shows no state. A project with no thread yet shows a greeting, `Make a
plan`, `Add a folder` and `Pick up recent work` starters. The first and third
fill the composer without sending. `Add a folder` opens the folder picker, adds
the folder to the project and leaves the composer alone; a failed add shows its
message under the starters. The right pane shows `No threads yet.` in Threads.

A session-only Artifacts page asks `session-tabs?newest=1`, replaces the URL
with the newest artifact's name and shows it. With no artifacts it shows
`No artifacts yet. An artifact appears here when an agent writes one with
artifact_write.`

## Limits

| Limit | Value | At the limit |
|---|---|---|
| projects | 1,000 | `create` refuses 409 and writes nothing; unreadable records count toward the cap |
| sessions per project | 100 | `add-session` refuses 409 and creates no folder |
| folders per project | 32 | `create` refuses 400, `add-folder` refuses 409; a duplicate add, including a symlink to a listed folder, is not a new folder |
| thread report status | `working`, `needs_you`, `ready_for_review` or `done` | 400 |
| thread report summary | 1 to 200 characters after trimming | 400 |
| value keys per owner | 64 | a new key refuses 409; overwrite and remove still work |
| one value | 16 KiB of serialized UTF-8 | 413 and nothing is written |
| key | 64 bytes, `[a-z0-9][a-z0-9_-]{0,63}` | 400 |
| `by` | 1 to 128 bytes | 400 |
| title | 1 to 200 bytes, trimmed | 400 |
| ask | 0 to 2 KiB | 400 or 413 |
| folder path | 1 to 4 KiB, absolute, and an existing directory on create and add | 400 |
| description | 65,536 bytes of UTF-8 | a larger new text is 400 and nothing is written; a larger file reads 409 until replaced |
| description `base_version` | 64 lowercase hex characters, or `oversized` for an oversized file | 400 when malformed or when `oversized` does not apply, 409 when stale or the file is oversized |
| whole record | 2 MiB serialized | 413 and the file is unchanged |
| list page | 50 by default, 100 maximum | a larger `limit` is clamped to 100 |
| file list page | 50 by default, 100 maximum | a larger `limit` is clamped to 100 |
| project files scan | 20,000 entries per directory | `truncated` is true when more remain; entries past the stop are never listed, and the sort is newest first among the first 20,000 read |
| file cursor name | 1 to 1,024 characters, no `/`, `\` or NUL | 400; a future timestamp is also 400 |
| query | 200 bytes | 400 |

Every limit is checked before the write, so a refused request changes nothing:
no partial values, no session and no folder. A direct socket call receives the
refusal message, not the status or code.

A missing or unknown project or session is 404. A malformed `project.json`
makes `get` fail with 409 and names the file; `list` skips that record.
The desktop list decoder leaves out a malformed row instead of rejecting the
page: its id must be 1 to 128 characters from letters, digits, `_` and `-`,
its title must be a string, its times and counts must be non-negative integers,
and its `sessions` must be a list of references with valid ids and roles. The
page's `total` and `next_cursor` are unchanged. The record decoder also drops a
malformed report, `read_at` or `resolved` field, and drops any of the three on a
coordinator, while keeping the session. Among the records the host
lists, a project with more than 100 sessions is the one reason a project is
left out; title, ask and `by` length are not checked. If the host lists 201
projects and the dropped one is past the loaded 200, the cap line still reads
`of 201`.
`list` also refuses a bad query, cursor or limit with 400, and `create`,
`update`, `add-folder`, `remove-folder`, `add-session`, `set-values`, `list-roots`, `list-files` and `set-description` refuse bad fields
with 400. A stale description `base_version` is 409 with the message
`stale description version: ...`; an in-process caller also gets the code
`stale_description_version`, while a socket caller sees only the message. An
oversized description is 409 with
`project description is larger than 65536 bytes`.

## Call from a program

Use `requestExtensionThroughHost` from
`src/host/extension-request-client.ts` with the home's host socket and the
extension ID `vera.projects`:

```ts
const project = await requestExtensionThroughHost(
    socketPath,
    "vera.projects",
    "get",
    { id },
    signal,
);
```

A refused request rejects the promise with its message.
