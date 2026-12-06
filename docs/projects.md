---
title: "Project records"
description: "Store a project's title, ask, sessions and values, and read or change them through host requests."
---

# Project records

A project record holds one project's title, ask, coordinator and thread
sessions, and named values. It is not a conversation and not a repo. The
included `vera.projects` extension owns the records in the selected home and
serves them through host requests, so the terminal, the desktop, scripts and
other programs read and change the same data. The extension registers no tools
and no prompt text.

## Where records live

Records are files under the selected home:

```text
<home>/extension-data/vera.projects/projects/<project id>/
    project.json
    plan.md
    threads/<session id>/plan.md
```

`project.json` is the authoritative record. A write goes to a temporary file in
the same folder and is renamed over `project.json`. Files are readable only by
the account that runs Vera (0600), and folders are 0700.

`create` makes the project folder, `plan.md`, then `project.json` last. If the
record write fails, the folder is removed. `plan.md` starts with a `# Plan`
heading and an `## Open questions` section, and the store never rewrites a plan
that already exists. `add-session` with role `thread` makes
`threads/<session id>/plan.md` from the same template before writing the
record. Removing a session keeps its thread folder and plan.

## The record

```json
{
    "schema_version": 1,
    "id": "proj_01J...",
    "title": "Chart the crow's route",
    "ask": "Find where the shiny buttons went.",
    "created_at": 1765000000000,
    "updated_at": 1765000000000,
    "sessions": [
        { "id": "<session id>", "role": "coordinator", "values": {} }
    ],
    "values": {
        "status": { "value": "reviewing", "by": "my-script", "at": 1765000000000 }
    }
}
```

`id` is `proj_` plus a 26-character Crockford ULID. A project keeps its ID when
its title changes. Times are epoch milliseconds. `sessions` is a list. A role is
`coordinator` or `thread`, and a project can have several coordinators, zero
sessions or zero coordinators.

Values sit on the project and on each session. A value is
`{ value, by, at }`: the value is any JSON value except `null`, `by` is the
caller's label, and `at` is the store's clock. Setting a key overwrites it in
place and setting it to `null` removes it. No history is kept.

## Requests

Every request is available over the selected home's direct host socket to any
process run by the same user, including the desktop, the terminal, the CLI and
scripts. Other extensions cannot call these handlers.

| Request | Payload | Reply |
|---|---|---|
| `list` | `{ query?, cursor?, limit? }` | `{ projects, next_cursor, total }` |
| `get` | `{ id }` | the project record |
| `create` | `{ title, ask? }` | `{ id }` |
| `update` | `{ id, title?, ask? }` | `{ id, title, ask, updated_at }` |
| `add-session` | `{ project_id, session_id, role }` | `{ session, updated_at }` |
| `remove-session` | `{ project_id, session_id }` | `{ removed: true, updated_at }` |
| `set-values` | `{ project_id, session_id?, set }` | `{ values, updated_at }` |
| `for-session` | `{ session_id }` | `{ project: { id, title, role, folder, plan_path } }` or `{ project: null }` |

`list` orders by `updated_at` descending, then `id` descending. The cursor is
`{ updated_at, id }` and means "after this project". `query` is a
case-insensitive substring of the title or the ask. `total` counts every match,
not just the page. A list row holds `{ id, title, created_at, updated_at,
session_count, coordinator_count }`, without the ask or the values.

`update` changes only the fields you send and rejects a call that sends
neither. It changes `updated_at` only when a value changed.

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

`for-session` is how a session finds its folder. A coordinator's `plan_path` is
the project's `plan.md`. A thread's is its own
`threads/<session id>/plan.md`. An unknown session returns `{ project: null }`.

## Limits

| Limit | Value | At the limit |
|---|---|---|
| projects | 1,000 | `create` refuses 409 and writes nothing; unreadable records count toward the cap |
| sessions per project | 100 | `add-session` refuses 409 and creates no folder |
| value keys per owner | 64 | a new key refuses 409; overwrite and remove still work |
| one value | 16 KiB of serialized UTF-8 | 413 and nothing is written |
| key | 64 bytes, `[a-z0-9][a-z0-9_-]{0,63}` | 400 |
| `by` | 1 to 128 bytes | 400 |
| title | 1 to 200 bytes, trimmed | 400 |
| ask | 0 to 2 KiB | 400 or 413 |
| whole record | 2 MiB serialized | 413 and the file is unchanged |
| list page | 50 by default, 100 maximum | a larger `limit` is clamped to 100 |
| query | 200 bytes | 400 |

Every limit is checked before the write, so a refused request changes nothing:
no partial values, no session and no folder. A direct socket call receives the
refusal message, not the status code.

A missing or unknown project or session is 404. A malformed `project.json`
makes `get` fail with 409 and names the file; `list` skips that record.
`list` also refuses a bad query, cursor or limit with 400, and `create`,
`update`, `add-session` and `set-values` refuse bad fields with 400.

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
