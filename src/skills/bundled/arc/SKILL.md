---
name: arc
description: "Find, file, update and work Arc tasks, todos, projects and epics. Use when the user asks to manage or work on records in Arc."
---

# Arc

Arc tasks are user tasks in the current Vera home's store, separate from the
session's scratch checklist. Each home has its own store; do not switch homes
without the user's direction.

## Where to act

In a resident-host session, prefer `arc_task_list`, `arc_task_get`,
`arc_task_create`, `arc_task_update`, `arc_task_transition`, `arc_task_comment`,
`arc_task_comments` and `arc_task_record_session` for task work. Use `vera arc`
for projects, epics, todos and dependencies, or when the session tools are not
available. Run `vera arc --help` for the manual path and read it for CLI usage.

For queue work in a resident session, use `arc_queue_list`, `arc_queue_add`,
`arc_queue_remove` and `arc_queue_move`. A list covers all projects unless a
project is selected; follow `next_cursor` with the same project. A filtered move
reorders only the selected project's tasks. Change queue membership or order
only when asked. If a queue write has an unknown outcome, list the queue and
check before retrying.

## File a task

1. Search for an existing task first with `arc_task_list` and its `query` field,
   or `vera arc task list --q TEXT`. Follow page cursors with the same filters.
2. Write the task for whoever picks it up, using the template below. Omit empty
   sections except `## Impact`, which is never omitted, and `## Open items`,
   which always ends the body. If the impact is not known, write `Not known:`
   and what would settle it. Use `None.` under Open items when nothing is open.
   Create it with `arc_task_create` or
   `vera arc task new TITLE --body TEXT`.
3. When one task must precede another, add a dependency edge rather than relying
   only on text: `vera arc task dependency add REF DEP` makes REF wait on DEP.
   Check both what the task waits on and what it unblocks.
4. New tasks stay `draft`. Publish, set a priority, or create a project or epic
   only when the user asks. A task with no chosen project or epic goes to
   General. Priority 1 is highest, 5 lowest and 0 means none.
5. Report the task's short ID.

### Body template

```markdown
## Goal
What should be true when this is done.

## Impact
High, Medium or Low: who notices, how often, and what happens if this is never done.

## Current behavior
What happens now, with repro steps and evidence for a bug.

## Expected behavior
What should happen instead, including requested UX states and controls.

## Scope
What is in and out of this task.

## Context
Relevant files, related tasks, notes and what has not been checked.

## Open items
- [ ] One line per undone or undecided item.
```

## Work a task

- A task body's `![](arc-image:NAME)` references are files: `arc_task_get` and
  `vera arc task show` list them under `images` with absolute paths. Open a file
  with your file tools only when the picture matters to the work.
- Before resuming after a break or compaction, reread the task and its comments
  with `arc_task_get` and `arc_task_comments`, or `vera arc task show REF` and
  `vera arc task comment list REF`. Continue a tool's task body with its
  returned `next_body_offset` and `body_version`; continue comments with
  `next_cursor` and, when returned, `next_body_offset`. Follow CLI comment
  page cursors too.
- With session tools, call `arc_task_record_session` when starting work without
  another change. Writes normally link the session. If a write succeeds but its
  link fails, retry the link, not the already committed write.
- Record new instructions, corrections and extra work as comments when given,
  especially during UX work. Use `decided` for a change of direction or design
  choice, `status` for added work, and `sent_back` for rejected output. Use
  `arc_task_comment` or `vera arc task comment add REF TEXT --kind KIND`.
- Keep `## Open items` current: add new items and remove finished or dropped
  ones. Update the rest of the body when the goal changes. For `arc_task_update`,
  supply the latest `body_version` as `base_version` with the replacement `body`.
  For the CLI, use `vera arc task edit REF --body TEXT --base-version N` with
  the current version. On conflict, reread first.
- Add dependency edges when new work must wait on or unblock another task.
  Use `arc_task_transition` or the corresponding `vera arc task` lifecycle
  command. Starting a task with unfinished dependencies is refused.
