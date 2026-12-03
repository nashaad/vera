---
title: "Keyboard shortcuts"
description: "Use the common controls and remap supported actions."
---

# Keyboard shortcuts

Vera's command palette and dialog footers show the controls available in the
current screen. A picker may use a shortcut differently from the composer.

## Common controls

| Key | Action |
| --- | --- |
| Ctrl+P | Open the command palette. |
| Ctrl+X, then M | Open Switch model. Release Ctrl before M. |
| Ctrl+X, then H | Show or hide a card of the common keys. The composer keeps typing. On a short screen the card shows the keys that fit, and `/help` lists every key. |
| Ctrl+X, then B | Show or hide the sidebar of running conversations. |
| Ctrl+X, then D | Exit the TUI and leave this conversation running, including a turn in progress. |
| Shift+Tab | Open the quick controls for agent and access. |
| Ctrl+E | Open the conversation list. |
| Ctrl+F | Search the conversation on screen. |
| Ctrl+Shift+F | Search across conversations. |
| Ctrl+X, then F | Open the right-pane picker for chats and files. |
| Ctrl+X, then O | Change focus between the conversation and right pane. |
| Ctrl+X, then N / P | Select the next / previous right-pane tab. |
| Ctrl+X, then W | Close the selected right-pane tab. |
| Ctrl+X, then R | Retry the selected unavailable tab. |
| Ctrl+\ | Cycle split and single-pane layouts. |
| Escape | Stop work and keep the draft, clear an idle draft, or cancel a first Ctrl+C. |
| Ctrl+C | Stop work, clear an idle draft, or quit after confirming what happens to attached conversations with background commands. |
| Ctrl+U, Ctrl+D | Scroll the transcript half a page up or down. Escape or Ctrl+C clears an idle draft. |

With an empty composer, the first Ctrl+C asks for a second press. The second
press can come any time later, and Escape cancels the first. If any conversation
the TUI would release has background commands, Vera asks whether to stop those
conversations and quit or keep them running and quit; Escape cancels the quit.
This includes distinct attached conversations, not only the one on screen.
Ctrl+C on that prompt stops them and quits, the same as `1. Stop them and quit`.
The count includes background commands in a side pane such as `/btw`'s sidekick.
With no affected background commands, the second press exits directly. When Vera
cannot check for background commands and knows of none, quitting keeps the
conversation running, the same as `2. Keep running`. Ctrl+C also
quits when a stop is in progress, with the same warning when needed. Other
conversations can remain running after the TUI exits. See [Saved conversations](sessions.md).

## Remap an action

`tui.json` maps supported action IDs to key combinations. It does not define
new actions or macros. For example:

```json
{
    "keybindings": {
        "open_model_picker": ["shift+tab"],
        "dials.open": ["ctrl+d"]
    }
}
```

An empty list unbinds an action:

```json
{ "keybindings": { "open_model_picker": [] } }
```

The help pane lists action IDs and shows the effective shortcuts after
remapping.

### What can be remapped

Supported remaps cover the Ctrl+X choices, the journey and shortlist
actions, the dial controls, and document inspection. Core controls such as
interrupt, Enter, Escape, text editing, and scrolling remain fixed.

### Key names

Use lowercase names with modifiers first, such as `ctrl+shift+tab`.
Supported modifiers are `ctrl` and `shift`. `alt`, `meta`, and `option` are
rejected because reporting differs between terminals.

Keys include `tab`, `backtab`, `enter`, `esc`, `space`, arrows, `home`, `end`,
`pageup`, `pagedown`, `delete`, `backspace`, `insert`, `f1` through `f12`, and
single printable characters.

Ctrl+Shift+letter combinations require a terminal that supports the kitty
keyboard protocol. Vera accepts them and shows a startup notice.

## Fix a rejected binding

Invalid entries are ignored and named at startup. They do not prevent the
TUI from starting. For example:

```text
keybinding ignored: dials.opne: unknown binding id
keybinding ignored: interrupt: this binding cannot be moved
```

If two actions use the same chord in the same scope, both remaps are ignored
and their defaults return. Correct the named entries rather than relying on
one to take precedence.
