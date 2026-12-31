---
title: "Dialog controls and appearance"
description: "Navigate pickers and reports, and choose title and search-field styles."
---

# Dialog controls and appearance

Most Vera dialogs use arrow keys to choose, Enter to open or confirm, and
Escape to return or close. The footer shows the action for the focused
control. Typing in a searchable picker moves into its search field.

A brief overlay can appear as a full-width band at the top of the screen,
including above an open dialog, for work such as a catalog refresh. The
message types on quickly, then a tick or a failure mark. Press Escape to close
it when no dialog is open.
While a dialog is open, Escape still belongs to the dialog and the overlay
clears after a few seconds. Clicking it also closes it. Another overlay
waits its turn. It does not change the dialog's size.

## Answer a question

Use Up and Down to highlight a choice and Enter to answer. When Other is
available, highlight it and press Enter to type an answer, then Enter again to
submit. Tab opens notes for a listed choice when notes are available; it does
nothing on Other.

A long question scrolls above its choices. Page Down and Page Up, or the mouse
wheel over the question, move through the text without changing the highlighted
choice. The footer shows `pgup/pgdn scroll` while there is more to scroll.

## Read conversation activity

Successful web searches show a count and a short query for each search in the
collapsed group. Failed extension tool calls show a Failed heading and an
error preview, including when a conversation is reopened. Ctrl+T shows or
hides the full tool calls and results.
Reads of one background process fold into one Waited row, named by the command
that started the process. Each read replaces the result under the row, and
Ctrl+T shows the newest result in full. An observed non-zero command exit shows
a neutral `exit N` on the row and its group heading.
Reasoning summary rows show the time spent on that phase while it is live.
On macOS, the working timer and reasoning durations exclude time spent asleep.
The working timer includes approval waits, unlike the finished turn's Worked for time.
When a conversation is reopened, its saved summaries return without a duration.
Ctrl+O shows or hides the readable reasoning text returned by the provider.

## Open common dialogs

| Task | Command |
| --- | --- |
| Find an action | Ctrl+P |
| Change settings | `/settings` |
| Choose a model | `/model` |
| Review an earlier conversation point | `/rewind` |
| Manage standing preferences | `/nudges` |
| Manage extensions | `/extensions` |

The rewind and fork pickers show prompt times in the terminal's local time zone.
On the TUI Home screen, `/rewind` and `/fork` show a notice that they need an
open conversation instead of opening a picker.
Rewind previews the change before confirmation. It changes conversation
history, not workspace files or external effects. Enter confirms; Escape
returns to the previous screen.

## Read an inspection report

`/diagnostics`, `/doctor`, and `/context` open reports. In `/diagnostics`,
choose Session for the conversation or Vera for the host. Escape from a
report returns to that menu.

Drag to copy a section, or press Enter to copy the complete Markdown report.
Escape closes a standalone report without adding it to the transcript.
Tab, Left/Right, and Space have no action inside these reports.

On a diagnostics report, V checks whether a library model can answer. It
makes no such check until you request it. See [Troubleshooting](troubleshooting.md).

## Change dialog appearance

Add appearance settings to the home's `config.json` and relaunch the TUI:

```json
{
    "tui": {
        "dialogs": {
            "header_style": "box",
            "search_style": "border"
        }
    }
}
```

### Title style

| Value | Appearance |
| --- | --- |
| `underline` | Default title with an underline. |
| `box` | Inset filled title box. |

### Search-field style

| Value | Appearance |
| --- | --- |
| `fill` | Default neutral background without a border. |
| `border` | Thin border with the dialog background inside. |
| `plain` | One text row without fill, border, or leading padding. |

Removing either setting restores its default. Search styles preserve normal
typing, selection, cursor movement, and paste behavior.

## Dialogs and background work

Global dialogs dim the screen, including the sidebar. A question or approval
from the current conversation leaves the sidebar visible for context.
A newly opened approval or question ignores Enter, digit keys and Escape for
400 ms; press the key again after that to answer or dismiss it.
