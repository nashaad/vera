# Open an item

`vera open <task, note or chat id | vera:// link>` brings the Vera desktop app forward on that task, note or chat. A link in another app does the same thing. Opening an item never sends a message, changes the item or runs anything.

## Ids and names

The command takes one of three forms:

- A bare id, such as `mbp-324` for a task, `note_01ARZ3NDEKTSV4RRFFQ69G5FAV` for a note, or `sable-delta-5e6dd43d8a1f4c2e` for a chat.
- A kind and an id, joined by a colon: `task:mbp-324`, `note:note_01ARZ3NDEKTSV4RRFFQ69G5FAV` or `chat:sable-delta-5e6dd43d8a1f4c2e`.
- A link: `vera://task/mbp-324`, `vera://note/note_01ARZ3NDEKTSV4RRFFQ69G5FAV` or `vera://chat/sable-delta-5e6dd43d8a1f4c2e`.

A chat can also be named. `vera open "my chat"` finds the chat with that name in the running host. When several chats match, the command lists them and opens nothing. A chat name is looked up only while a host is running. The first part of a chat id also opens the chat when no other chat id starts with it.

Capital letters and spaces around the text do not matter: `MBP-324` opens `mbp-324`, and `my chat` opens `My Chat`. A chat whose name matches exactly comes first.

A task id is shown on an Arc task page: the Copy ID button copies it.

## Links

A `vera://` link opens the item from any app that follows links, such as a notes app or a browser. The link holds only the kind and the id. Links are handled on macOS only.

Links need the desktop app from this version or later. An older `Vera.app` does not receive them. Installing or updating Vera replaces the app.

## Where the item opens

An item that is already open in a tab is shown in that tab, in the center area or the right pane. A hidden right pane is shown again when the tab is there. Any other item opens the way it does when you choose it in the window.

An open command palette, Keyboard Shortcuts sheet or chat sheet such as Rename closes when the item opens. The feedback form, the configuration file editor and prompts that wait for an answer stay open. When the item would replace a tab with unsaved task text, Vera asks before leaving that task.

When several links arrive close together, only the newest one opens.

If the desktop window is not open, `vera open` starts the installed app on macOS and opens the item in it. A Vera started with a different `VERA_HOME` does not start the installed app.

## Messages

| Message | Meaning | Exit code |
|---|---|---|
| `Usage: vera open <task, note or chat id \| vera:// link>` | The command got no argument, or more than one. | 1 |
| `Opened <id>.` | The item was found and the running window was told to show it. | 0 |
| `Starting Vera to open <id>.` | No window was open, so the installed app was started with the link. | 0 |
| `No Vera window is open.` | A host was running, but no window was open or it had not connected yet, and the installed app could not be started here. | 1 |
| `"<text>" is not an id, and a chat name can only be looked up while Vera is running.` | The text is not an id, and no host was running to look up a chat name. | 1 |
| `No task, note or chat is called "<text>".` | The text is not an id that Vera knows, and no chat has that name. A link that does not name a task, note or chat gets this message too. | 1 |
| `Ambiguous chat name <name>: <names>` | More than one chat matches the name. The matching names follow. | 1 |
| `There is no task <id>.` | No task has that id. | 1 |
| `There is no note with that id.` | No note has that id. | 1 |
| `Notes is not turned on.` | The Notes extension is off, so a note cannot be opened. | 1 |
| `Notes did not answer.` | Notes did not reply to the lookup in time. | 1 |
| `There is no chat with that id.` | No chat has that id. | 1 |
| `That chat cannot be reached right now.` | A worker that may hold the chat did not answer, so Vera could not check it. | 1 |
| `Vera could not look that up.` | The lookup failed for another reason. | 1 |
| `The Vera window did not answer.` | The window did not show the item in time. | 1 |
| `Vera is quitting.` | Vera quit before the item opened. | 1 |
| `The host is not running.` | No host was running and the installed app could not be started here, or the desktop window has no connection to a host. | 1 |
| `Vera did not answer in time.` | The window or the host did not reply in time. | 1 |
| `The running Vera is older than this command. Restart Vera and try again.` | The running Vera does not understand the request. | 1 |

The exit code is 0 when the window was told to show the item, or when the installed app is starting to open it. It is 1 in every other case.

A link that cannot be opened shows its message in the Vera window. A link that arrives while the host is stopped shows `The host is not running.`, and its item opens once the window has a host again. A link that Vera cannot read shows `This link does not name a task, note or chat.`
