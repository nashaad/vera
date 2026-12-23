---
title: "Arc"
description: "Manage tasks, todos, projects and epics with Vera."
---

# Arc

Arc keeps tasks, todos, projects and epics in the current Vera home's store. Arc tasks
are user tasks, separate from a session's scratch checklist.

The bundled `/arc` skill helps Vera find, file and work tasks, keeping task
bodies and comments current as work changes. Ask Vera to work with Arc or invoke
`/arc` directly. See [Use and write skills](skills.md).

Projects group tasks. An epic is a body of work expected to finish within one
project. A task belongs to a project and can also belong to one epic. A sub-task
is a task under another task, one level deep; it inherits its parent's project
and epic. A todo is a one-line item outside projects.

Every store has a General project. Tasks created without a project go there;
General cannot be renamed, completed or archived. When the store is migrated,
projectless top-level tasks move to General and every sub-task moves to its
parent's project. Stores made before General had a built-in project named
Personal; migration renames it to General with its tasks. If the store already
has a project named General, that project is adopted instead, restored if
archived and moved to in progress if completed, and Personal stays as an
ordinary project with its tasks.
Importing an export from an older store applies the same rename.

## Sessions

Resident-host sessions can find and read Arc user tasks and their comments,
create and update tasks, change their state, add comments and record work on a
task. They can filter tasks by epic, assign or clear an epic on a top-level
task, and move a task to `needs_breakdown` or publish it
again. Assigning an epic moves a task to that epic's project; a sub-task
inherits its parent's epic. These tools use the current home's store, not the
session's scratch checklist. An agent's tool restrictions still apply. `vera -p`
and in-process `Vera.create()` do not provide these tools.

Task lists return the most recently updated tasks first. A new top-level task
without an explicit project or epic belongs to General; new tasks start as
`draft` and `publish` makes them `ready`. Priority 1 is highest, 5 is lowest,
and 0 means no priority. Tool replies are JSON with snake_case fields, such as
`short_id`, `project_name` and `body_version`. If a body version is stale,
read the current `body_version` before retrying the update. With session tools,
`base_version` accompanies only a replacement body, and `expected_priority` (an integer from 0 to 5) makes an update fail with `conflict` when the priority has changed or the task is finished. Comments cannot be empty,
and due timestamps require a time zone. Set `topic` to `null` in a session tool
update to clear it. A task list's parent reference must identify a task, not a
todo. Pass an epic number as a number, not a numeric name string.

Resident sessions can use `arc_queue_list`, `arc_queue_add`, `arc_queue_remove`
and `arc_queue_move` to manage the same queue as the desktop and CLI. List
returns up to 20 tasks by default, or up to 25 when `limit` is set; continue
with `next_cursor` and the same project. Omit `project` to list all projects or
move in the whole queue. Pass a project name as a string or its key as a number.
A move takes `direction: "up"` or `"down"`; a filtered move leaves other
projects' positions unchanged. Adding an existing member preserves its position.
Check the queue before retrying a write with an unknown outcome. If a session
or CLI changes a task's membership while its desktop task page is already open,
close and reopen that page to refresh its queue button.

An asynchronous subagent uses its own session ID as author, linked session and
creator, never its parent's. A synchronous subagent uses the host-known resident
parent's session ID. If a session is not active or assigned to its worker, the
call is refused; a subagent can return the refusal to its parent. A call from an
external worker can wait briefly for its session to open and be assigned; if it
cannot be verified, the call is refused without writing.

The included `vera.arc` extension is on by default. Use `/extension disable
vera.arc` or the toggle in `/extensions` to turn it off for the home; use
`/extension enable vera.arc` to turn it back on. Restart the host to apply the
change. When disabled, its tools are not offered to sessions.

Listing tasks or the queue, reading a task and reading its comments run without
asking in ask, auto and readonly. The other Arc tools, including publishing a task and
recording a session, run without classifier review in auto, ask in ask and are
refused in readonly by default. Approving one tool for the chat or always does
not approve the others. A home deny or ask rule can still stop or ask about a
call in auto. A successful write is linked to its session as described above. If
the write succeeds but its session link fails, the result says so; check the
task before retrying the write.

## Desktop

The desktop's Arc page shows the connected host's Arc store. Select Arc in the sidebar to open it.
A row across the top of the page holds the tabs Home, Tasks, Projects, Queue and Todos, the
switch "Open tasks in right pane" and one button: New task on Home, Tasks and Queue, New
project on Projects, and New todo on Todos. When the page is narrow, the switch moves into a More
menu, the button shows as a plus, and tabs that do not fit move into More. Changing tabs stays in the
same window tab, Back and Forward move between them, and each Arc tab keeps its filters and scroll
position and reads its lists again when it is shown. The window tab is named for the tab shown: Arc on
Home and Queue on Queue.
Saved searches are listed under Arc in the sidebar, and the arrow beside Arc hides or shows them.

### Home

The health card shows the last saved report: its age and one sentence. "Assessment out of date"
means that Arc has recorded changes since it was made. Inside the card, the priority bar shows the
open tasks by priority, P1 to P5 and Not rated. Each part opens the task list with that priority,
and Not rated lists the open tasks without a priority. Beside the bar's legend is Triage with the
count of untriaged tasks, or "All triaged". The card shows a line only when
something was left out of the assessment, for example "10 open tasks left out." Assess runs a new
assessment with the default model, in a separate process that starts for the request and stops
with its answer. Cancel stops it, and the last report stays. Without a default model the button is
off. Configure, beside Assess, chooses up to 20 notes that an assessment reads, in the order
chosen, with a search and a preview. Notes are only read, and saving the selection does not start
an assessment. The dialog's introduction gives the last assessment: how many open tasks and which
notes it read, and with which model, for example "Last assessment: read 34 open tasks and 2 notes
(Launch plan, Pricing), with gpt-5.6-luna.", followed by what was left out, if anything.

Before the first assessment, Home lists only Priorities. After it, the sections below the card are
Things to do, Dependencies, Suggested next and Priorities. A section opens and closes from its
title and moves by its grip, with the pointer or the up and down arrow keys. The order and the open
sections are remembered on this machine. Reset order appears when the order has changed.

- Things to do lists one card for each finding in the report, in report order. A card shows its
  title, its reasons and the tasks it names, with "and N more tasks" when it names many. "Inferred,
  not recorded in Arc" marks a finding that rests on the assessment's reading of the tasks. A chain
  card shows the first tasks of the chain in work order, and "+N more" for the rest. "Open task"
  opens the task the finding leads with. "Draft a task" appears on a card that names no task and
  opens New task with the title filled in. "Later" opens the dialog Hide until later, where the card
  stays hidden until tomorrow, for a week, for 30 days, until a chosen day, or until it is restored.
  "Hide" confirms. A card for a set-aside task shows "Restore" instead. The first six cards show,
  and "Show N more" adds the rest, 20 at a time.
- A card whose task is finished becomes a row with a tick and the task's title. The section head
  shows the number of things to do, and once a task is finished it reads "N of M done". A new
  assessment replaces the list, and the count starts again from its findings.
- Dependencies lists the largest chains first, from the dependencies recorded in Arc. A chain's
  size is every open task waiting behind its first task. Each chain expands to its steps, and
  "Show N more" lists the rest of a long list.
  It also lists possible dependencies that the report suggests, with "Review link", which opens
  the task that may be waiting. Home never adds a link from here.
- Suggested next shows one suggestion at a time, and Suggest next goes to the following one. Not now
  opens the dialog Hide until later. Draft a task opens New task with the title filled in, for a
  suggestion that is not a task yet. Home has no queue button; a task is added to the queue from its
  own page.
- Priorities lists P1 to P5 with a count each, and each opens the task list with that priority.
  "N untriaged" opens the Triage dialog.

Triage lists the open tasks without a priority: every task the report proposes one for, then the
newest 100 others. Proposed P3 to P5 tasks start checked. Change a priority or a check, then Apply
selected. P1 and P2 need a second confirmation. A task whose priority changed in the meantime is
left alone. Triage changes only priorities, and also works before the first assessment.

A line at the bottom of Home, such as "2 hidden", counts the cards and suggestions hidden from Home.
It shows only while something is hidden. Select it to open the list in place: each row shows the
title, a card's reason, when it returns and a Restore button. An item comes back when its time passes.
A hidden task that holds up open work gets a card in Things to do, so the work waiting on it stays
visible. Hiding changes only Home: the queue, priorities, links and the other tabs stay as they are.

The switch "Open tasks in right pane" shows when the Arc page is in the center. It starts on,
remembered on this machine and shared by every open Arc tab. When it is on, a task selected on any Arc
tab in the center opens in a temporary tab in the right pane, and the list stays in place. The next
task replaces it. The task on screen stays until the next one has loaded, for at most 200 ms. A task
that is already open in its own right-pane tab is selected instead, and that tab stays open. Closing
the task, moving it to the center or turning the switch off restores the right pane's tabs, selection,
width and visibility. When the switch is off, tasks open in the center.

### Tasks, projects and todos

Create tasks and projects from their pages. The Tasks tab
has a row of All tasks, Saved searches and Recent.
Choosing a saved search opens it in the same window tab, and deleting the open one keeps
its filter in the list. Opening one that was deleted elsewhere shows all tasks and says
the saved search was not found. In the menu, Up and Down move between searches, Right
moves to the × that deletes a search, and Left moves back. The menu opens on the chosen
search when it is on the first page of searches. Saving a search opens it with the menu closed.
A task created from Queue is not added to the queue. New task
focuses the title field; New project focuses the name field. Tasks and projects
can be viewed as a list or board, with Back and Next controls for
list pages. On the Projects tab, drag the line under the project list to
divide the height between projects and Epics, or focus it and use the up and
down arrow keys. Double-click it to restore the default. The height is
remembered. Filter tasks by epic, comment kind or for tasks created by the user;
the task board can also group by epic. Task rows and cards show the epic name,
and a top-level task's page can assign or clear its epic. Sub-tasks show their
inherited epic. Expand Epics under a project to create, rename, complete, reopen,
archive or unarchive its epics and see their task progress. Show archived includes
archived epics in the paged list; it starts off and is not saved. An archived
epic shows its progress and offers Unarchive. Changing Show archived
starts at the first page. Rename and confirmation controls appear beneath their
epic; Cancel returns focus to the control that opened them. After an archive,
if Show archived is off, focus moves to the next epic, or the previous epic if
there is no next one, or New epic if none remain. With Show archived on, focus
returns to the archived row if it remains on the current page, otherwise to
New epic. After an unarchive, focus moves to the epic's first
control. General has no project rename, complete or archive controls. Task
board cards show the title above their metadata. Task list rows and board cards
outside a status group show the status as text beside
its marker. Back and Next are hidden when a task list or board column has only
one page. Priority 0 means no priority and has no badge. Task filters, task-page fields and comment kinds, the New task form's
Project and Priority fields, Stored on for Todos and Projects, and Display choices
open menus. Use the arrow keys, Home and End to move through menu items, and
Enter or Space to choose. Escape closes the menu and returns focus to its button;
Tab closes it and continues to the next control. When paging through epic
choices, focus moves to All epics in a filter or No epic on a task. When paging
through projects in New task, focus moves to None. Board column headings take
keyboard focus and bring the whole column into view when it fits. Tab enters its
cards after they load; Shift-Tab waits for the preceding column's cards when
needed. If a focused column disappears, focus moves to the next heading or, if
there is none, the previous heading. Search and
quick-add show the current theme's focus ring. The Session and Stale filters are
unavailable. Search and Topic update after typing pauses. Search matches task
titles, bodies and comment text, as well as topic, assignee, project, identifiers
and comment kind. The task title remains a visually hidden heading while it is
edited. Escape closes the task title form and returns focus to the title. If a task body has
unsaved changes, archiving asks whether to discard the draft.

The title bar shows the task title, or its short ID while the task loads. Task
history and Activity show relative times; hover a time to see its full local
date and time.
A loaded list with only one page does not show Back and Next buttons.

On a task page, use Session to start a session on This Mac, or choose Another
folder from its menu. This Mac uses the folder of the task's most recently
recorded session, or the most recent session recorded on a task in its current
project when it has none. Archived tasks count. If there is no candidate, or
if the selected session or its folder is missing, choose a folder in the picker.
Another folder opens the picker directly. Canceling the picker leaves the task
page unchanged. A lookup error is shown and no session is started.

If a comment, todo or epic creation has an unknown outcome, the desktop keeps
the draft and requires a successful refresh before another add. Check the
refreshed list before retrying. Todo quick-add clears a title when its save
starts. Enter during a save requests one further submission; pressing it again
while that submission is pending has no additional effect. After success, the
field's current text is submitted if it is not empty. If a save fails or has an
unknown outcome, the pending submission is dropped. Text in the field stays there;
if the field is empty, the failed title returns to it. Otherwise the message
names the title whose save failed. After a focused todo checkbox is toggled,
success moves focus to the next checkbox, then the previous one, then Add a todo.
A failed toggle returns focus to the same checkbox. Neither takes focus back if
it moved during the request. If an epic rename, completion, reopening, archive
or unarchive has an unknown outcome, refresh the epic before retrying. A failed
refresh keeps the outcome unresolved. If a task or project creation outcome is
unknown, its form keeps the draft and offers Refresh, with progress and the number found
in the loaded page or groups. A duplicate project or epic name is identified in
the form. Copy ID shows confirmation; adding an existing visible dependency says
it is already present. After removing a dependency, focus goes to the next Remove
button, then the previous one, then the dependency ID field. A failed removal
returns focus to its button unless focus moved during the request. Arc projects
and todos reload after the host reconnects.
An open epic draft remains in the project list or board across a disconnect and
reconnect while that project remains loaded. If a focused epic editor or
confirmation disappears because its epic or project was archived elsewhere,
the Arc projects heading takes focus and identifies the archived record unless focus
moved during the check. A Complete confirmation also closes with a notice if the
epic was completed elsewhere. Project target dates are calendar dates and do not shift
with the time zone.

If the task body has unsaved changes, the desktop warns before creating the
session, after the folder picker when one is needed. The warning keeps Tab
inside it; Escape or Keep editing returns to the task body when available. A new
session opens with
an editable draft, `Work on Arc task <full ID>: <title>.`, and sends no message
automatically. If the title ends in `.`, `?` or `!`, no extra period is added.
The session is linked to the task before it opens. If linking fails, the task
page shows the error with Retry link and Open session; Retry link uses the same
session. If the creation response is lost, the outcome is unknown and the
desktop does not automatically create another session.

### Description editor

On the desktop, a task's description and a project's or epic's Summary are edited in
the same live preview Markdown editor as Notes: headings, lists, checklists, code and
links show formatted as you type. The Formatted | Markdown switch at the right end of
the toolbar shows the field as Markdown source and back, and Mod-Alt-s does the same.
The field opens on Formatted. A field with an Expand control keeps the chosen side
when you expand it to fill the window or restore it. The Heading, Bold, Italic, Bullet
list, Checklist, Code and Link buttons above the field format the selection or the
current lines. Typing or pasting past the length limit changes nothing and shows "The
description is full."; the next edit clears the message. The field stays read only
while a save is in progress. Outside edit mode, the description shows as formatted
text, and clicking it starts editing.

While you edit, a + button appears beside the empty line that holds the cursor. It opens an insert menu of headings, lists, a checklist, a table, a link and a code block, and choosing an item replaces the empty line, with a blank line between it and any text above or below it. Table opens a grid of up to 8 columns by 8 rows; choosing a size inserts a Markdown table with a header row and that many rows below it, and the caret goes to the first header cell. Typing while the menu is open closes it. Typing `/` at the start of an empty line outside a code block opens the same menu, and text typed after the `/` filters it; Escape closes it and leaves the `/`, and the menu stays closed while you keep typing on that line. The + button is not shown when the field is read only. In Formatted view a Markdown table shows as a table, and clicking a cell edits it. A bar above the table adds and deletes rows and columns, sets the column's alignment with left, center and right icons, and switches the table to Markdown source. Outside edit mode, a description or brief shows its tables the way Notes does, with a bold header, thin rules between rows and wrapped cell text.

### Images

Paste an image into a task, project, or epic description, or drop an image file anywhere
on the field, including the empty space under the text. Where clicking a description
starts editing, dropping an image on it does too, and adds the image at the end; save as
usual. The desktop resizes it to at most 2000 pixels on its longest side, stores
it in the `arc-images` folder beside `arc.db` in the Vera home, and inserts
`![](arc-image:NAME)` at the cursor, where NAME is the SHA-256 hash of the stored
bytes with its extension. Accepted types are PNG, JPEG, WebP and GIF; SVG is refused.
A stored image is at most 1 MiB, and a GIF at most 500 KB. Identical images share one
file. An image that no current text references is kept for 30 days after its last
reference is removed, then deleted. Re-inserting the image before then keeps it. Only the
current text of a task body, project brief or epic brief counts; History may still show
an image whose file has been deleted. The editor shows a stored image at the width of the
field. The image's `![](arc-image:NAME)` text appears while the cursor is on its line.
The editor shows no picture for a reference written inside code.

A reference goes on its own line. A cursor inside a word moves to the end of the word.
An image pasted or dropped inside inline code or a link goes after it. Inside a code block
or HTML block it goes below the block, or above a code block that was never closed.
An image dropped on a table goes below the table.

`vera arc task show` and the `get_task` tool list each image the body references
under `images`, with the absolute path of its file.

### Queue

Open the Queue tab to see the single queue across all projects,
including General. Add a task from its task page. In Queue, open a task, remove
it, move it up or down, or drag it by its six-dot grip and drop it on the upper
or lower half of another row. The whole row follows the pointer as the drag
image. The grip is not a keyboard stop; use the move buttons from the keyboard.
A line on the target row's edge shows where it will land. A
drop that would leave the order unchanged, on the task itself or the adjacent
slot that already gives the same order, shows no line and does nothing. A grip
does not start a drag while a queue write or refresh is in flight; a drag already
under way continues. Dropping on the lower half of the last row on a page places
the task after that row, which is not necessarily the end of the queue. Choose a
project to show only its queued tasks. A filtered up or down move swaps the
adjacent tasks in that project and leaves other projects' positions unchanged.
A filtered placement requires both the
moved task and the target in that project and leaves other projects' positions
unchanged. One placement touches at most 25 queued tasks; a larger span is
refused with nothing changed. The page cannot reach that limit, and the CLI and
sessions do not expose placement. The project picker and queue have Back and Next
controls when there are more results.

Queue membership is explicit and persists when Vera restarts. It is separate
from task priority and status, and includes queued archived tasks. Adding a task
already in the queue leaves its position unchanged; removing and adding it
again puts it at the end. A queue change does not claim or schedule work. If a
write reports an unknown outcome, check the queue before trying it again.

## Commands

Use the singular noun `task`, `todo`, `project` or `epic` with `vera arc`. Each offers
`list`, `show`, `new`, `edit`, `done` and `archive`. An epic also offers `unarchive`:

```text
vera arc project new "Crow's voyage"
vera arc epic new "Find the treasure" --project "Crow's voyage"
vera arc task new "Chart the route" --epic "Find the treasure" --priority 2
vera arc task list --project "Crow's voyage"
vera arc task show mbp-1
vera arc task edit mbp-1 --body "Check the tides" --due-at 2026-12-01
vera arc task publish mbp-1
vera arc task start mbp-1
vera arc task done mbp-1
vera arc task archive mbp-1
```

A project is addressed by its name, including a name made only of digits.
Task `done` is a lifecycle transition. Todo `done` sets it to `done`, and
project or epic `done` sets it to `completed`. Task, todo, project and epic
lists exclude archived items unless `--include-archived` is supplied. Use
`vera arc epic unarchive REF` to unarchive an epic without changing its status,
and `vera arc epic edit REF --status in_progress` to reopen a completed epic.
An epic reference is its numeric key or exact name. If a name matches more than
one epic, use a key from the reported matches. Epic names are unique within a
project, and an epic has a brief, status and optional target date. Use `epic
list --project NAME`, `epic show REF`, `epic edit REF` and `epic progress REF...`
to inspect and manage epics. Setting a task's `--epic` also sets its project;
changing its project away from that epic removes the task from the epic.
Use `--clear-epic` to remove its epic. A sub-task's project and epic cannot be
set directly. Giving a task a parent moves it to the parent's project and
removes its own epic. To move a sub-task to another project, move its parent
or first make the sub-task top-level. Moving a parent moves its sub-tasks in
the same transaction.

Lists return one page. `--limit` selects the page size and `--cursor` resumes
from a previous page. The default is 50 items and the maximum is 200. Use
`--json` for machine-readable output. `--include-archived`, `--status` and
`--order` filter or order a list. Orders are `recently_updated`, `newest` and
`oldest`; task and todo lists also accept `priority` and `due`.

Task lists also accept `--project`, `--clear-project`, `--epic` and
`--clear-epic` to filter by project or epic. Todos are outside projects and
epics, so those filters do not apply to todo lists or counts. Task and todo
lists also accept `--parent`, `--kind`, `--q`, `--topic`, `--assignee`,
`--comment-kind`, `--max-priority` and `--stale-after-ms`. Search with `--q`
matches title, body and comment text, as well as topic, assignee, project,
identifiers and comment kind. Use `--clear-parent`
or `--clear-assignee` to filter for an empty value. When editing a nullable
field, use its `--clear-` flag to clear it; leaving the flag out preserves the
value. Do not combine a field flag with its matching `--clear-` flag. Field flags
use hyphens, for example `--created-session` and `--target-date`.

Pass a flag value as `--body TEXT` or `--body=TEXT`. Use the equals form for a
value beginning with two dashes, for example `--body=--draft`. The values `-h`
and `--help` also need the equals form, such as `--body=-h` or `--body=--help`;
otherwise they show help. Use `--` before positional text beginning with
dashes, and place any flags before `--`, for example
`vera arc task new --json -- --draft`. Repeated flags name the flag; flags
that take no value reject an equals sign and value.

Plain output escapes control characters and Unicode characters U+2028 to
U+202E and U+2066 to U+2069 in fields, and keeps each list item on one line.
Zero-width characters are preserved, and backslashes are left as-is after any
JSON serialization. Task and todo bodies, project and epic briefs, and comment
text retain newlines and tabs in detail output; other controls are escaped.
Nested values in detail output are serialized as compact JSON before escaping.
`--json` retains the original values.

For task and todo creation or editing, `--due-at` accepts a local date
(`2026-12-01`), a local date and time (`"2026-12-01 14:30"`), an ISO date-time,
or a relative value such as `tomorrow`, `monday`, `next week` or `"in 2 hours"`.
A date-time with an offset uses that offset. Dates and date-times without an
offset use the machine's time zone; a date without a time is due at 23:59:59.
Relative days, weeks and years keep the local clock time; hours and minutes
measure elapsed time. If a local time is skipped when clocks move forward, it
moves forward by the same amount; a repeated local time uses its first occurrence.
A due instant must fall within years 0000 through 9999 in UTC; an earlier or
later instant reports the corresponding limit. Existing records with earlier
stored due instants remain readable and editable. A year with five or more
digits cannot start with zero. Use `--clear-due-at`, an empty value, `none` or
`clear` to remove a due date.
Project `--target-date` is unchanged.

Titles, project names and epic names are limited to 500 Unicode characters.
Topics, assignees and created sessions are limited to 200 Unicode characters. A task
or todo body is limited to 256 KiB of UTF-8, and a project brief to 64 KiB.

On macOS and Linux, an installed release answers some commands without starting
the full CLI when a host of the same build is already running: `task show`,
`task ready`, task and todo `list`, task and todo `new`, `edit` and `archive`,
todo `done`, the task lifecycle commands and `task comment add`. Output, error
messages and exit codes are the same as the full CLI's. Help, a `--due-at`
value, other commands, and any command when no such host is running use the
full CLI, which starts the host when needed.

Run `vera arc --help` or help after a command for its usage and manual page.
`-h` is an alias for `--help`.

## Queue commands

```text
vera arc queue add mbp-1
vera arc queue list --project "Crow's voyage" --limit 20
vera arc queue move mbp-1 up --project "Crow's voyage"
vera arc queue remove mbp-1
```

Omit `--project` to list or move within the whole queue. A filtered move uses
adjacent tasks in the named project. `queue list` accepts `--limit`, `--cursor`
and `--json`, and returns one page. If a queue change reports an unknown
outcome, list the queue and check it before retrying.

## Health command

`vera arc health` reads every open task and every task finished in the last 90 days, then prints a plain report. It makes no model call and writes nothing. Pass `--json` to print one object with `assessedAt` and `facts`; `facts` holds the counts, findings, chains, impact, possible links, project totals, title-only tasks and open prerequisites outside the report that the text report is built from.

The text report has these parts, in this order. A part with nothing to show is omitted.

- A line of open tasks by priority, with tasks that have no priority counted apart, and a line of in-progress, blocked and queued tasks.
- Warnings, one line for each finding: a prerequisite that holds up two or more P1 tasks, a less urgent prerequisite of P1 or P2 tasks, a task waiting on a prerequisite that failed or is archived, a queued task whose prerequisite is queued later or not queued, and a cycle of links. A prerequisite that is in progress or in review needs no place in the queue.
- Waiting on work outside this report, for tasks whose open prerequisite is a todo or a task in another place. Those prerequisites are not part of the warnings.
- Dependencies, the longest recorded chain that leads to each final task, when it has three or more open tasks, written in work order.
- Possible dependencies, not recorded, where the text of a task names another open task.
- Projects, with open tasks and tasks finished in the last 30 days, and tasks closed in bulk: ten or more finished within one minute.

Each list shows at most 20 lines, and each line names at most 20 tasks; both then say how many more were left out. When the recorded links have no warnings, the report says `No warnings in the recorded links.` An empty store prints `No open tasks.`

`vera arc health assess [--notes ID,ID...] [--json]` sends the text of the open tasks and the chosen notes to the default model in one call. Text past the size limit is shortened or left out, and the report counts what was. It writes only the report it saves; it never changes a task. Proposed priorities and possible dependencies are shown as proposals and are never applied. `--notes` takes up to 20 note ids, separated by commas; each note is read before the call, and a note that cannot be read stops the assessment before the model is called. Only one assessment runs at a time. While the call runs, the command writes `Assessing with PROVIDER/MODEL. This can take a few minutes.` to the error stream. If the call fails, or its answer cannot be read, the last saved report stays in place and the command prints the reason. An install with no default model prints `No default model is set. Choose one in Settings, then assess again.`, and a store with no open tasks prints `There are no open tasks to assess.`

`vera arc health report [--json]` prints the last saved report, with the time it was made, the model that answered and its status. When Arc has recorded events after the tasks were read, it adds `Arc has changed since this assessment.` With no saved report it prints `No assessment yet. Run "vera arc health assess" to make one.` `--json` prints `{ report, marks, later, unrated, titles, available }`, with `report` null when there is none. `later` lists the open tasks set aside on Home and `unrated` the open tasks without a priority: every one the report proposes a priority for, then the newest 100 others. `titles` gives today's title of each task the report names, and `available` lists the suggested tasks that are open, not queued, and neither in progress nor in review.

Warnings in a saved report can be snoozed. `vera arc health snooze KEY [--until DATE]` hides the warning with that key until the date, read like an Arc due date, or until it is restored when no date is given. It prints `Snoozed until DATE.` or `Snoozed until you restore it.` `vera arc health restore KEY` shows the warning again and prints `Restored.` The store checks the key; a snooze does not need the key to appear in the last report. Snoozed warnings are left out of the text, and the report prints the count as `N snoozed.`

## Task work

Use `task publish`, `breakdown`, `start`, `review`, `done`, `fail`, `release`, `block` and
`unblock` followed by a task reference to move it through its lifecycle.
`start` refuses a task with unfinished dependencies. `fail`, `block` and
`unblock` accept `--reason TEXT`. `task ready` lists ready tasks without
unfinished dependencies. To correct a status without a transition, use
`task edit REF --status STATUS`. A task too large to start can move from
`draft`, `ready` or `in_progress` to `needs_breakdown` with `task breakdown REF`.
Use `task publish REF` to return it to `ready`. It is not returned as ready work,
and it can be archived.

`task comment add REF TEXT [--kind KIND]` adds a comment. Kinds are `decided`,
`accepted`, `sent_back`, `finding` and `status`. `--entry-kind close` records
a close entry without changing task status and cannot be combined with a comment
kind. `task comment list REF` reads entries; `--kind` filters comment kinds and
`--entry-kind` filters `comment`, `close`, `block`, `unblock` or `edit` entries.

`task dependency add REF DEP` makes REF depend on DEP; `remove` removes that
edge. `task dependency list REF` lists its dependencies, and `task dependent
list REF` lists tasks that depend on it. Both include archived tasks unless
`--exclude-archived` is supplied.

`task history list REF` lists body versions, and `task history show REF VERSION`
reads a version. `task history restore REF VERSION` writes that version as the
current body, refusing a concurrent body change. Saving an unchanged body does
not add a version or edit comment. `task edit REF --body TEXT --base-version
VERSION` likewise refuses to overwrite a different body version.
`task sessions REF` lists sessions linked to the task.

`task count --group-by status|project|epic|place|priority`, `todo count --group-by
status|place` and `project count --group-by status` count matching items. They
accept the corresponding list filters and return one page of groups. Project
counts exclude archived projects unless `--include-archived` is supplied.
`project progress NAME...` and `epic progress REF...` return computed progress.
Epic progress counts unarchived tasks and sub-tasks, including total, done, open
and blocked, and reports the percentage done. Failed tasks count in total but
not open; blocked tasks count as open.

## Events and saved filters

`event list` reads events in sequence order. It accepts `--task REF`, `--topic
TEXT` and a comma-separated `--kind KINDS`. Use either `--after-sequence N` or
`--cursor CURSOR`, not both, to continue a list.

`filter list` and `filter show ID` read saved task filters. A name is required
and is limited to 256 UTF-8 bytes. Create one with a name, criteria and view,
for example:

```text
vera arc filter new "Ready" --filter '{"status":"ready"}' --view '{"layout":"list","groupBy":null,"order":"recently_updated","properties":[]}'
vera arc filter run 1
```

On the desktop, a null grouping uses the Tasks default and `recently_updated`
uses the Updated order. Escape closes the Save filter form and returns to Save;
a successful save focuses the new filter in the sidebar if focus is still in the
form. More saved filters takes focus when opened, Escape closes it and returns
to More, and Tab closes it when focus moves outside and continues normally.
Selecting a filter deleted elsewhere removes its row and reports that it was not
found. Deleting the open saved filter returns to the Tasks list with its filter kept.

`filter edit ID --name NAME --filter JSON --view JSON` replaces the name,
criteria and view. A concurrent edit can overwrite another edit. `filter
delete ID` removes the saved filter. `filter run ID` lists matching tasks and
accepts `--limit` and `--cursor` to select a page.

## Wait for an event

`vera arc wait` returns the next matching event, not the completion of a task.
It accepts `--task REF`, `--topic TEXT`, comma-separated `--kind KINDS` and
`--exclude-session ID`. The last option excludes events whose recorded author
is that session; a task-session link alone does not identify an event's author.
Without `--since`, wait starts after the current event tail. It prints one JSON
line containing `event` and `cursor` and exits with status 0. Pass that cursor
as `--since CURSOR` to resume after the event.

`--timeout SECONDS` limits the wait after Vera selects a host; zero, the
default, waits indefinitely. On timeout after a cursor is established, wait
prints `event: null`, the current `cursor` and `timed_out: true` as JSON, and
exits with status 2. An invalid request, an initial connection or tail-pin
failure, or an operation error exits with status 1. Transient connection
failures after the cursor is established retry from that position.

A wait cursor belongs to the account and place that produced it. It is not an
`event list` page cursor or a cursor from the standalone Arc program. The CLI
does not save it for you.

## Place and identifiers

`vera arc status` shows the store status, including when the store
is unavailable, with the store's reason. If a previously created store file is
missing, Arc creates an empty store and records the time. The host logs the
replacement, `vera arc status` shows its time in plain output and JSON, and Arc
commands that receive a result print one warning to standard error for that
host run. The desktop Arc pages show a notice for the host run; dismissing it
hides it until the window reloads. Arc does not restore the missing store
automatically. If a connection is still using the old store, opening can fail;
Arc does not record or warn about a replacement until it opens. Other Arc
commands report that the store is unavailable without repeating that reason. If
the store is read-only, make it writable and restart the host. If a store file
was moved, replaced or deleted and an operation reports a disk I/O error,
restart the host; otherwise check the disk. `vera arc place` shows the account
and place. The account starts from the normalized operating system user name.
The place starts from the device model: MacBook Pro is `mbp`, MacBook Air is
`mba`, Mac mini is `mini`, Mac Studio is `studio`, and iMac is `imac`. For
another device, the first word of its name is normalized to form the place.

Before the store contains any task, todo, epic, project other than General, or alias, choose a different
place with `vera arc place set <name>`. A place name starts with a lowercase
letter and contains at most 16 lowercase letters or digits. Once any of those
records exists, the place cannot be changed.

A full identifier has the form `account/place/number`, for example
`crow/mbp/12`. Its short form is `mbp-12`. Old task identifiers imported from
an Arc database remain aliases.

## Import an Arc database

Run `vera arc import <file>` with the path to an existing Arc SQLite database.
A relative path is resolved from the current directory. Use a consistent
snapshot or stop writes to the source while the import starts. Vera stages a
copy of the database and any existing write-ahead log beside its destination
store, without writing to the source or creating source sidecars. If Vera detects
a change to the database or write-ahead log while copying, it refuses the import;
retry with a consistent snapshot. The staged files are removed after import.
Work issues become tasks and todo issues become todos. Projectless tasks go to
General; todos remain outside projects. A source project with the exact name
of an existing project, including General, uses that project. Old task IDs
remain aliases. Dependencies, supported board entries as comments, eligible
body history and mappable saved filters also import. Filters with unsupported
paths or criteria are skipped; mappable todo filters and issue filters without
a type can import. Old events are not copied; Vera creates an import-authored
create event when one is missing.

The result reports imported and skipped counts and skip reasons for projects,
tasks, todos, dependencies, comments, body versions, body-history tasks, saved
filters and events. Body-history counts are per task and body-version counts
are per source version. Synthetic current body versions are not included in the
body-version count. Event counts cover generated create events.

A destination binds to one source identity. Importing that source again does
not duplicate records or overwrite local task edits, and may add related records
that were missing before. An invalid or unreadable source or conflicting alias
refuses the import without partial changes. An unreadable source reports its
path. If the connection drops during an import, the outcome may be unknown;
check the store before retrying.

Each Vera home has its own Arc store. A trial home has a separate store and
does not copy the daily home's Arc database or its store record.

## Export and import an Arc store

Run `vera arc export <file>` to write the store to one JSON Lines file. A
relative path is resolved from the current directory. Vera writes a temporary
file beside the destination and renames it when the export is complete. Export
refuses to replace a file that is not an Arc export. The first line is a header
with the format version, the schema version, the account and the place. Each
later line is one row, as a JSON array of a table name and its columns.

Run `vera arc import <file>` with an export file to restore or add it. The file
type is read from its contents, not its name. Into an empty store, the import
restores the store's account, place and records, so exporting the result again
gives the same file. Into a store that has records, the import keeps the store's
own account and place and adds every record as new, with new numbers. Each added
task and todo gets a comment that names its source, such as
`Imported 2026-12-04, was mbp-12.` Projects and epics with the same name as an
existing one are joined. Saved filters and events that refer to a record missing
from the file are skipped, as is a saved filter with the same name, filter and
view as an existing one. The queue is restored with an empty store; into a
populated store, imported queued tasks are appended in their original order.
A broken line anywhere in the file, or a file that is cut off,
refuses the whole import with no partial changes.

Importing the same file twice adds the records twice. The added events get new
sequence numbers, so `vera arc wait` reports them as new events. IDs written
inside titles, bodies and comments are not rewritten; they still name the source
store's IDs.
