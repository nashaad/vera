---
title: "Find a command"
description: "Search available actions or read the command-line reference."
---

# Find a command

Vera has a command palette for actions and help pages for learning the controls.
Use Ctrl+P or `/palette` to find and run an action, or `/help` to read guidance
without running anything.

## From the terminal

```sh
vera --help
vera <command> --help
```

`vera --help` lists commands and flags. `vera <command> --help` shows one
command's usage and names the page of this manual that covers it. `-h` is the
same flag. `vera help` points you at these two. Help works without a running
host, provider, or network request.

## In the TUI

<div data-widget="screen-steps" data-steps="command-palette"></div>

`/palette` opens the same command palette as Ctrl+P. In `/help`, choose a
page with Up/Down and Enter. Escape returns to the menu.

The help pages are General, Keys, Slash commands, and Extensions. General is
text; the other pages are searchable lists. Tab moves between Search and the
list. Typing from the list starts a search.

### Conversation commands

Enter these in the composer. A command that opens a picker uses Up/Down to
choose, Enter to open, and Escape to return. Commands act on the focused
conversation unless they open a broader browser.

| Command | What it does |
| --- | --- |
| `/resume` | Choose a saved conversation to resume. Same picker as Ctrl+E. |
| `/search` | Search past work. |
| `/work` | Show conversations that need you or are running. |
| `/sidebar` | Show or hide the sidebar of running conversations. Same as Ctrl+X, then B. |
| `/rename [name]` | Name the conversation, or remove its name when omitted. On the start screen it names the conversation your first message starts. A conversation with no name gets one from its session's model after its first finished turn; a rename always wins. |
| `/clone` | Duplicate the conversation. |
| `/fork` | Choose an earlier prompt to fork from. |
| `/rewind` | Choose a point to rewind the active conversation. |
| `/compact` | Summarize earlier messages to free context. |
| `/clear [stop or keep]` | Start a new conversation; choose close or keep running, or name the choice to skip asking. `/new` is the same command. |
| `/close` | Stop this conversation and retain its saved file. |
| `/subagents` | List this conversation's asynchronous children. |
| `/parent` | Return to the parent conversation. |
| `/back` | Return to the previously viewed conversation. |

See [Switching conversations](session-switching.md) for what keeps running
when you move between them, and [Context settings](context-levers.md) for
compaction controls.

### Settings and inspection

| Command | What it does |
| --- | --- |
| `/model` | Open Switch model. |
| `/models` | Browse every model, with favorites, defaults, and providers. |
| `/effort [level]` | Set the next request's reasoning effort, including inside a running turn; supported levels depend on the model. Every level but `max` also becomes the default for new conversations. |
| `/agent [name]` | Choose a definition, or switch to the named one. |
| `/settings` | Open settings controls. |
| `/configure` | Choose a configuration file to open in your editor. |
| `/themes` | Choose a terminal theme. |
| `/nudges` | Manage standing preferences. |
| `/extensions` | Inspect included and plugin-owned extensions, and switch included extensions on or off. |
| `/extension` | Install a folder as a plugin or change an included extension. |
| `/plugin` | Install, show, enable, disable, remove, or migrate plugins. |
| `/diagnostics` | Inspect the current session or resident host. |
| `/usage` | Open recorded usage and cost. |
| `/update` | Install the latest Vera and restart into it. Progress shows above the composer, and Escape cancels until the switch starts. |
| `/feedback` | Save a bug report or feature request on this computer. Present only when `experimental.feedback` is true in Home config. |
| `/failure-report` | Write a report of recorded model failures. |

Skills from enabled plugins and installed extensions contribute commands too. Their availability
depends on the active definition and enabled extensions. Use `/help` for the
commands currently loaded, or read [Included extensions](included-extensions.md).
On the TUI Home screen and desktop New Chat, the slash list includes the
host's available extension commands. The TUI command palette includes them on
Home too. Running one starts a conversation and shows its result there. A
client extension command needs an open conversation, except `/plugins`, which
starts one. `/rewind` and `/fork` also need an open conversation and show a
notice saying so. An unknown slash command does not start a conversation; Home
hints suggest only commands available there.

## For another tool

This manual ships with Vera as plain Markdown in the `docs/` directory of the
install, so another program can read it directly. `vera --help` prints the
path.
