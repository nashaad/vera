---
title: "Plugins page"
description: "Browse the instructions, definitions, skills, and extensions available to Vera."
---

# Plugins page

The desktop Plugins page lists plugin packages, extensions and skills. The
terminal's `/plugins` browser also lists agents, instruction files and memory
files.

## The desktop page

Open Plugins from the sidebar, the Go menu, or the command palette. The page
reads what a session in the selected folder loads.

The toolbar holds a search field, a kind control, an icon-only Reload button,
and Add. The kind control lists Plugins, Extensions and Skills, and the search
field follows the selected kind. The page opens on Skills.

On Skills, Add offers Create with Vera, which opens a new chat with
`/create-skill` in the composer without sending it. It also opens the home's
skills folder or the selected folder's `.vera/skills` directory in the file
manager, creating the directory if needed. The selected folder's option appears
only when a folder is selected. Opening folders requires the desktop app.
On Plugins, Add offers Install from folder. On Extensions, it offers Install
from file.

The list stacks its scopes as sections. In this folder comes first, with its
count, a note naming the folder, and the folder menu on the right. The menu
chooses which folder to read, and Reload reads it again. Your home follows with
its count and a note that it loads in every folder. Built in sits last, starts
collapsed, and opens from its chevron; a kind with no items in that section has
no Built in section. Included extensions' skills appear there. The
Plugins kind has only Your home because plugins are installed in the home.

Each section shows its first six rows in one or two columns, then a line naming the
next items; the line opens the rest of that section only. An empty In this
folder says so and notes that items from your home load there too. An empty
Your home says so. The empty Plugins kind says that no plugins are installed
and points to Add. With no folder selected, the folder menu reads `No folder`
and the section says there are none there.

Search filters every section. A section with no match hides, Built in opens
while it has a match, and when nothing matches the page says so.

Each row shows the kind's icon, the name and a one-line description. A plugin
package also shows a summary of its parts. Items traced to an installed extension
or plugin appear under Your home. A check marks an item that is present, and the
three-dot button opens the row menu. A disabled desktop extension or plugin
shows Off and a dimmed tile.

Selecting an ordinary row opens a sheet. The Overview tab shows the file
rendered as Markdown beside Location, Scope, Loads in, Command, and Files. The
Files tab shows the one file that was read, with a toggle between the rendered
file and its numbered source. The three-dot menu offers Open in editor, Show in
Finder (Open folder away from macOS), Copy Markdown, and Copy path. Try now
appears for skills: it opens a new chat with the skill's command in the composer
and does not send it.

Plugin skill rows are read-only. A plugin package row's three-dot menu offers
Show in Finder and Copy path, and for an installed package also Turn on or Turn
off and Remove. Remove asks first. A plugin package sheet has the same Turn on
or Turn off and Remove actions, next to its name with "Plugin", its On or Off
state, its parts summary, and its skills and agents as lists. Location, State,
and Parts appear in its facts column. A plugin installed from Discover opens its
own page instead of a sheet. After a change, Vera reconnects once its running
turns end. If it cannot reconnect, it stays connected and says why.

On the Extensions kind, Add opens a menu with Install from file. The kind lists
the extension folders your `config.json` names and the desktop extensions
installed in the window. A configured folder's sheet is read-only. A desktop
extension's sheet has a switch that turns the extension on or off and an
Uninstall button. The extensions included with Vera are always on and are not
listed; a configured folder that reuses an included extension's id is listed as
your own. A configured extension's skills appear under Skills in Your home, and
an included extension's in Built in.

On the Plugins kind, Install from folder opens a folder chooser and then a
preview of the selected package. The preview shows its name, version, skills,
agents, and MCP servers. Each server shows its transport and URL, and for a
server that needs sign-in, its sign-in hosts and scopes. The preview also shows
extension parts, ignored parts, and warnings. Choose Install or Cancel. If the
manager refuses the preview, the sheet shows the reason and only offers Close.
Install reports the result, then refreshes the list so the plugin and its items
appear. When the plugin's host parts need a restart, Vera reconnects once its
running turns end. If the package includes a desktop extension, the report says
to reload desktop extensions or restart the app. When a server needs a sign-in,
the report says to open the plugin in Yours; turning on a plugin that is not
signed in says the same. Preview and install run in a separate task process, not
the desktop main process.

A plugin's sheet shows a sign-in for each of its servers that needs one, with
Sign in and Sign out. While the browser sign-in is open it reads
`Finish signing in to <name> in your browser.` with Cancel. The sign-in
continues when the sheet is closed, and the result still appears. Turning off or
removing the plugin cancels it first. See [Plugins](plugins.md) for package
details.

Discover lists the plugins the build carries, above the theme catalog. This
build carries none. Yours shows the list above.

## In the terminal

1. Run `/plugins` with no argument to open the browser. `/customize` and `/plugin` also work as aliases, with or without arguments; use `/plugins` for package operations described in [Plugins](plugins.md).
2. Choose Agents, Skills, Instructions, Memory, Plugins, or Extensions.
3. Type to search names, descriptions, scopes, and paths.
4. Press Enter on a result to preview its saved contents.

On Home, `/plugins` starts a conversation and opens the browser there.

Tab moves between Search and the list. Escape returns one level. The preview
shows where a source comes from and whether it belongs to the repo or home.
A skill turned off by `disabled_skills` stays in the Skills list, marked
disabled. See [Turn a skill off](skills.md#turn-a-skill-off).

Extensions lists the extension folders you added to `config.json`. The
extensions included with Vera are not listed; manage them with `/extensions`.
Their skills and agents still appear under Skills and Agents.

Plugins lists each installed plugin with a summary of its parts and whether it
is on or off. Its skills appear under Skills and its agents under Agents, with
the scope naming the plugin, such as `plugin sea-chest`. Plugin items are
read-only here. See [Plugins](plugins.md) for package operations.

A Markdown file opens rendered. Press `s` to see its source.

## Edit a source

In the terminal, press Ctrl+O in a writable file's preview to open it in your
editor. Vera uses the editor set in `VISUAL` or `EDITOR`, and falls back to `vi`
when neither is set.

Vera reloads the preview when the editor closes. A terminal editor such as
`vi` or `nano` stays open until you quit, so this works on its own. A
graphical editor such as VS Code hands the file to its window and returns at
once, so Vera reloads before you have made any changes. Add its wait flag,
as in `EDITOR="code --wait"`, and it returns only when you close the file's
tab.

Bundled skills, plugin items and extension-provided definitions are read-only
here. Close and reopen Plugins to refresh all catalogs after changes.

### If an edit is invalid

An invalid definition appears as a catalog notice and is unavailable for use.
Correct the file and reopen Plugins. If the editor cannot start, the
preview stays open and shows the error.

## See what was loaded

Available sources are not necessarily loaded into the conversation. Loading
labels describe the last measured request. Individual skill loading is not
measured.

With the Context extension enabled, `/context sources` opens the sources
from its usage report. See [Inspect context usage](context-usage.md).

Memory loading and writing are disabled. The Memory category can display
existing files, but Vera does not recall them into new requests.
