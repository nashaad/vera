---
title: "Edit configuration files"
description: "Open the right home or repo configuration in your editor."
---

# Edit configuration files

Use `/configure` when you need to edit configuration directly. For a setting
with a dedicated control, use `/settings` or its feature screen so Vera can
validate your choice.

## Open a file

1. Run `/configure`.
2. Use Up/Down to choose the configuration.
3. Press Enter to open it in your editor, or Escape to cancel.

The picker always offers Home config. Optional files appear only when they
already exist; choosing configuration does not create them.

## Choose the scope

| File | What it controls |
| --- | --- |
| Home config | Provider, model, permission, extension, and hook defaults for this home. |
| TUI preferences | Theme, layout, animation, live reasoning rows, and the `keybindings` block in `tui.json`. |
| Repo config | Configuration in the attached workspace's `.vera/config.json`. |

## Edit in the desktop app

The desktop app's command palette (Cmd+K) has Edit config.json,
which opens the file from the selected Vera home in a sheet over the window. Cmd+S
saves and Cmd+F finds inside the file. Escape closes the sheet; with unsaved changes
it asks first. An Examples panel beside the editor has a Copy button for each example, which copies its snippet to the clipboard and never inserts it into the file.

A save of config.json is refused when the text is not a JSON object, or when the same
check the config loader runs refuses it (for example an unknown `approval_mode`). The
sheet shows the reason. A refused
save leaves the file on disk as it was. When the file changed on disk after the
sheet opened, the save is refused and the sheet offers Reload from disk, which
discards the unsaved text. A missing file cannot be created this way; create it with
`/configure` in a terminal.
Restart the host or the app for a saved change to take effect.

`/settings` remains a separate menu of settings controls. For a map of other
saved data, see [Vera's files and settings](config-reference.md).

## Host processes

Home config controls how the host runs conversations. To use a single-process
host, add this to the top level of Home config:

```json
{
    "host": { "workers": 0 }
}
```

Omit `host.workers` to run conversations in one session process behind the
host. A positive integer sets the number of session processes. Other values are configuration
errors. The host reads this setting when it starts; choose Reconnect host from
Ctrl+P after saving a change.

## Tool availability

Set a group or a single tool to `always`, `on_demand` or `off` with `tool_loading` in Home
config. The Notes tools `note_find`, `note_create` and `note_patch` ship off, so
this switches one on:

```json
{
    "tool_loading": {
        "tools": { "note_find": "always", "note_create": "always" }
    }
}
```

A tool's own entry wins over its group's, and a permission deny always wins.
Desktop Settings > Tools writes the same key.
An MCP server's group key is `mcp:<server>`, for example `"mcp:linear": "off"`.
`on_demand` lists a group's tools only when the session loads them; see [Tool
availability](config-reference.md#tool-availability).
`enabled_tools` is replaced by this setting; a list already in the file still
works. The Notes tool `note_read` is on by default. To turn `note_read` off,
add a whole-tool deny to `permission_rules`:

```json
"permission_rules": [
    { "when": { "tool": "note_read" }, "then": "deny" }
]
```

A project config, skill or agent definition cannot switch one on.
A new session reads the list when it starts. An already-open session keeps the
tools it started with, even after the host reloads config. A permission rule
that denies a whole tool also removes it from new sessions, while an open
session blocks its calls immediately. Removing that rule reaches new sessions;
an open session keeps the tool unavailable until it ends. A deny from a
permission mode, including readonly, blocks calls without removing the tool
from the offer; only a whole-tool deny rule changes the offer. `resume` reads
the current config and resolves the offered list again. A child session
inherits the parent's unavailable tools, even when the config changed after
the parent started.

## Assistant message dots

Set `assistant_marker` at the top level of the home's `tui.json`:

```json
{
    "assistant_marker": "●"
}
```

Use `"●"` for large dots (the default), `"•"` for small dots, or `""` to hide
them. Hiding the dot keeps the text aligned. This affects only assistant
messages, not list bullets or status indicators. There is no Settings control.
Restart the TUI after editing the file.
