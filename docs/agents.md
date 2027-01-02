---
title: "Agents and delegated work"
description: "Choose reusable instructions and tools, and control which models can handle delegated tasks."
---

# Agents and delegated work

An agent definition describes a role: its instructions and the tools it may
use. Select a definition with `/agent` for your own conversation, or ask Vera
to delegate a task to it in a separate conversation.

A delegated child starts without the parent conversation. Put the goal, why
it matters, what you already know, paths, and what to return in the spawn
description.

Vera's delegation guidance defaults to direct work, including small changes
that span several files. When delegation is justified, it prefers `subagent`,
which waits for the result. Independent calls can run in parallel.
`async_subagent` returns a child ID immediately. When the child finishes, its
summary joins the parent's next model request after the current tool step, or
starts a new turn if the parent is idle. It does not interrupt a running model
request or tool. The guidance reserves it for substantial independent work the
parent can continue without the child's answer. Both tools take an `agent`
name. The child then runs on that definition, and its tools and skills are
limited to those the parent's own agent allows. An unknown name is refused and
no child starts. To send more work to your
child, use `message_subagent`; `agent_send` is for peer conversations. When a
child starts a monitored command, its exit notice belongs to that child's
conversation and can wake it while detached; the parent does not receive that
notice as its own.

The included `default`, `explorer`, `chat`, and `help` definitions load from
`src/agents/bundled/<name>.md` with system scope. The desktop labels them
`Built in`. They use the same Markdown parser as other definitions. Vera loads
extension, plugin, home, and repo definitions after them, in that order;
later definitions with the same name take precedence. If no default definition
loads, Vera uses its default constant as a fallback.

An extension can register an agent with `hidden: true` when only that extension
starts it. The host leaves a hidden agent out of every agent list, so `/agent`,
the Choose Agent sheet and the command palette do not show it, and a model's
`subagent` and `async_subagent` calls cannot name it. Selecting it by name answers
`No agent named <name>`, except in a session of the matching project role, and a
client that asks for it when creating a session gets `Agent "<name>" was not found.` `hidden` is
not a Markdown frontmatter key; an agent file that sets it fails to load with an
unknown-key notice.

Definitions can restrict the conversation's permissions. They cannot grant
access beyond what the conversation allows.

A definition's `posture` applies when it is narrower than the conversation's
current permission mode. Selecting the definition with `/agent`, or delegating
to it, then runs in the posture. A posture equal to or wider than the current
mode changes nothing. If the definition forbids the current mode with
`forbidden_access`, it uses its posture when that is narrower and allowed, or
the narrowest mode it allows. Neither path ever picks a mode wider than the
current one. If no allowed mode fits, a selection with `/agent` is refused with
a message and nothing changes, and a delegated launch is refused. If the
narrower mode is saved but the selection itself cannot be saved, the selection
is refused with the error, the conversation keeps its previous agent, and the
narrower mode stays in force. If the selection is saved but the agent's
default model cannot be saved, the agent is selected and a notice says the
session kept its previous model. Resuming a session whose definition now
forbids its mode narrows it the same way and saves the new mode; if no allowed
mode fits, the session switches to the default agent and keeps its mode. Only
the four built-in modes can be compared, so a custom mode never counts as
narrower and a custom posture never applies.

## Check on delegated work

A session can list its background subagents, read one of them, stop its
current turn, and answer a question it asked. `list_subagents` returns
children with their status and a cursor for the next page. `read_subagent`
returns one child's status, current tool, any question or approval it is
waiting on, and its recent activity, newest first; `request_id` reads one
waiting approval in full. `interrupt_subagent` stops the child's current turn
and leaves its session open, so `message_subagent` can send it more work. A
blocking subagent returns its result in the same turn, so it has none of these
tools.

An agent definition with its own tools list offers only the tools it names. A
background explorer therefore has no `ask_parent`, because explorer's list is
`read`, `grep` and `list`. A custom definition that starts subagents must list
`subagent` or `async_subagent` and each control tool it should have, such as
`list_subagents` and `read_subagent`.

A background subagent asks one question at a time with `ask_parent` and waits
up to five minutes for the answer. Its parent receives the question and
answers it with `answer_subagent`. If no answer arrives within five minutes,
the subagent is told so and continues on a stated assumption or finishes and
reports the open question. Its parent can still answer later with
`message_subagent`.

When a background subagent's tool approval expires after 60 seconds without
an answer, the call is refused and the subagent continues without it. The
parent gets one notice naming the subagent and the tool.

## Use the explorer

Explorer is an included role for investigating questions. It reads, searches,
and lists material, then returns findings with references. It cannot edit
files, run shell commands, or invoke skills.

1. Open `/models`, choose Defaults, and add a model under **Subagents**.
2. Ask Vera to use explorer for a question and name the material to inspect.
3. Read the returned findings. The result also identifies the definition,
   model, and reasoning effort used.

Delegated explorer tasks pick their model the way any subagent does, from the
Subagents list. If none of its models is available, fix the list and retry.

Selecting explorer with `/agent` instead changes the current conversation's
instructions and tools. It leaves the conversation model unchanged.

## Use the chat agent

Chat is an included role for conversations that are not about a repo. It
has no instructions of its own. Its tools are `web_search`, `web_fetch`,
`read`, `list`, `write`, `edit`, `builtin_browser`, `builtin_browser_eval`, and
`file_feedback`. It can look things up on the web, keep files in the
conversation's own folder, use the built-in browser when its tools are on, and
save a feedback report when `experimental.feedback` is true in Home config.

A conversation started without a repo folder is a chat. The host creates
its folder beside the session file, as `<session-id>.jsonl.files`, works in
it, and starts the conversation on the default agent with all of its tools.
`/agent chat` switches a chat to the chat agent, and `/agent default` switches
it back. A `chat` agent in your own or a repo's agents folder replaces the
included one.

The model is told that a chat's folder is the chat's own.

## Choose the agent of a new chat

On the desktop's New Chat page the row below the composer has an agent pill
beside the model. It shows the agent the new session starts on, which is `default`
until you pick another. Click it, or type `/agent` with no name, to open Choose
Agent. It lists the agents a session started there would offer: the included
ones, agents from enabled plugins, your own, and, when a folder is picked, that
folder's repo agents. With no folder picked it lists what a chat offers,
which has no repo agents.
`/agent crow` picks the agent `crow` directly, and says `No agent named crow`
when the list does not offer it. The host reads the list without starting a
session.

Picking a different folder reads the list again. If the agent you picked is not
offered in the new folder, the pill goes back to `default` and a line under the
composer says `The crow agent is not offered here. This chat starts on default.`

When you send, the window creates the session as usual, switches it to the
agent you picked, and sends your first message only after the session confirms
the switch. If the host refuses the switch, the message is not sent: your text,
images and files go back into that session's composer with the host's reason,
such as `No agent named crow`. If the session does not answer within ten
seconds, they come back with `The session did not answer in time`. Sending with
the default picked starts the session on the default agent and switches nothing.

The pill and the list need a host that has this request. After updating Vera,
restart the host. A host that has not been restarted shows no agent pill on New
Chat, and Choose Agent there says to open a session.

## Notes, artifacts and scratch files

Every session's system prompt has a short section that tells the model where
material belongs. Notes, opened from the Notes pane, holds material you come
back to; it is versioned and holds markdown pages. An artifact is a page an
agent creates for you, often to show something that does not fit in chat text,
such as a diagram, a table or an interactive view, and it can also be plain
text. The session's plan file, `todo.md` in its scratch directory, holds the
plan for the current work: the model tracks its progress there, the transcript
shows it, and you can refer to it in the Plan view. Other files in the scratch
directory are working files only that session needs. The section is the same
in every session, so it does not change the start of the prompt. Requests sent
with `--prompt-only` leave it out.

## Suggest keeping notes

Every session the desktop window creates while Settings > Agents > Suggest
keeping notes is on, chats and folder sessions alike, carries a short
instruction in its system prompt. The switch is on by default. The instruction tells the model that
you may want to keep notes from the conversation, and to offer once, in one
sentence, when documents were shared, a decision was settled or a topic keeps
coming back, and to ask where you keep notes, such as a notes app you already
use or a folder. If you decline or ignore the offer, the model does not offer
again. If you agree, it keeps the notes where you say, one page per topic, and
keeps the pages current; if its tools cannot write there, it says so. If you
have nowhere in mind, it uses a `notes/` folder in the working directory with
an `index.md` that links the pages.

The choice is made when the session is created and does not change for that
session, so the start of its system prompt stays the same. Turning the switch
off affects new sessions only. The window keeps the switch in the desktop's
browser storage. Branches and clones keep the choice of the session they came
from; subagents do not get the instruction. Sessions started from the terminal,
`vera -p` or the web client never have it.

Moving a chat to the trash moves its folder with it. Resuming a chat
recreates its folder when it is missing. Branching or forking a chat copies the
folder, so the branch and its source change files independently; a branch that
is temporary keeps working in the source's folder. Delegated children of a chat
work in the same folder and are not chats themselves.

In the desktop, a chat's folder chip has `Move to folder…`, which moves the
conversation and its files into a folder you pick. The conversation then works
in that folder and is no longer a chat. The host refuses the move when a file
in that folder has the same name as one of the chat's files, or while the
conversation is still working.

## Use the help agent

Help is an included role that answers questions about using Vera. It reads
Vera's product guide a section at a time and answers from it. It can list
which model providers are connected and which extensions failed to load, and
it can open a screen to show where something is. It cannot change a setting,
answer a dialog, read your files or run commands, and the other agents do not
have its tools.

If `vera.help` is disabled or fails to load, the included help definition
still loads, but its missing tools are not offered. A direct call to a missing
tool fails with `Unknown tool: <name>`.

In the desktop, the Help button in the sidebar's footer starts a new chat on
the help agent each time you press it. The chat is an ordinary session and
appears in the session list. When the agent shows you something, the window
opens that dialog, Settings section or page. In the terminal, `/agent help`
selects the agent. It opens the terminal's own dialog for a screen that has
one, and says so when the terminal has none. If a dialog is already open in
the terminal, the agent's request is declined and the notice asks you to close
the dialog and ask again.

## Allow models for subagents

Open Defaults from `/models` and choose **Subagents**. Add the models delegated tasks may
use, in fallback order. Models can come from different connected providers. Type to
search the list, then press Enter to add the highlighted model, or to remove it if it
is already assigned. Favorites are listed first. Assigned subagent models
must be favorites, so assigning a model that is not a favorite, here or to
any other default, also adds it to favorites.

**Spawning session model** allows the parent conversation's model after the
assigned list. It is on by default and can be turned off.

A requested model must be in the list, or be the parent model with that
option enabled. An unassigned model is refused.

### If a model is unavailable

Vera tries the remaining assigned models in order, then the parent model if
that option is on. It reports a substitution with the requested model, the
model used, and the reason. It does not choose another unassigned model.

If no model is assigned and parent fallback is off, an interactive client
opens the Subagents settings. An unattended client returns a failure.
Once a child starts, request retries apply to its selected model; exhausting
retries does not restart the assignment search.

## Message another conversation

Two conversations in the same folder can message each other, including one
parked in the last 10 days. Ask one to send a note to the other by its title
or its identity, for example "tell lookout the crow's nest tests pass". Vera
finds the other conversation and stores the note. When the recipient starts a
turn for it, the whole note arrives in its transcript, marked as coming from
that conversation and not from you. A recipient that does not start a turn
reads the note when it next checks its inbox. The sender is not told when it
is read.

If you are watching the recipient, Vera asks once whether messages from
other conversations may start a turn. You can allow it once, for this
conversation, or always. Dismissing the question with Escape is not an
answer: the note stays unread, and Vera asks again when another message
arrives for this conversation or when you reattach. A note that starts a turn
while an earlier one is still waiting is marked read after the earlier one is
read, and the model is not shown it twice. If Vera cannot record the turn,
it tries again a few times, then shows a notice that the note is still held
in the inbox. A conversation running in the
background with auto or full access permissions can start a turn on its own,
including when it is parked. A parked conversation with ask permissions keeps
the message unread until you open it, when Vera asks about admission. A blocked
conversation keeps the note without waking. Wake limits can also leave a note
in the inbox for later.

## Create a definition

Use `/create-agent` to describe a recurring job and review a proposed
definition before saving it. See [Create an agent definition](skills.md#create-an-agent-definition).

### Plugin agents

An enabled plugin can bring agent definitions, from its `agents/` directory or
the `dev.vera/agents/` directory named in its `plugin.json`. Plugin agents load
after included and extension definitions and before your own. They are read-only:
their files cannot be edited from Vera or given a different default model. When a user or
repo agent has the same name, that agent wins and Vera reports a notice
naming the plugin whose definition it replaced. Install and switch plugins
with [Plugins](plugins.md).

### Definition reference

An omitted tool list allows all available tools. An empty list allows none. A
tool that ships off is available only after the user names it in
`tool_loading` (or the older `enabled_tools`); a definition cannot switch one
on. A delegated session never has a tool its open parent lacks, even when the
config changed after the parent started. It also lacks any tool the config has
turned off since then, although the open parent keeps that tool.

Frontmatter is the block of fields between two `---` lines, and it must open
the file. A file is refused, with an error naming the fields, if it lists
definition fields in a `---` block that does not start the file, whether or not
the block is closed, or if it opens with `---`, lists definition fields and
never closes the block. A block runs to the next `---` line or the end of the
file. Apart from the frontmatter itself, a `---` line whose block lists no
definition field, such as a horizontal rule, is ordinary text. Blank lines or a
byte order mark before the opening line, and spaces or tabs after either `---`
line, are allowed. Text after the closing `---` is never read as a second block.

A definition can bind delegated launches to one of the Defaults assignments
(`reviewer`, `compaction` or `subagents`) with `subagent_assignment` in Markdown frontmatter, or `subagentAssignment` in an
extension registration. That assignment replaces the ordinary Subagents list
and disables parent fallback. A `snappy`, `eco` or `extra` value is ignored.
Explicit model requests must remain inside the bound assignment.

The parent-model option is stored as
`model_assignments.subagents.allow_self`; an absent value means on.
