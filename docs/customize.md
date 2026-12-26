---
title: "Plugins page"
description: "Browse the instructions, definitions, skills, and extensions available to Vera."
---

# Plugins page

The desktop Plugins page lists plugins, desktop extensions and skills. The
terminal's `/plugins` browser also lists agents, instruction files and memory
files.

## The desktop page

Open Plugins from the sidebar, the Go menu, or the command palette. The page
reads what a session in the selected folder loads. It has two tabs, Plugins and
Skills.

The title row holds a search field, an icon-only Reload button, and Add. Search
covers every item in the open tab. Reload reads the lists again.

Add offers Install a plugin… and Create a skill on both tabs. On macOS, Install a
plugin… opens one picker that accepts a plugin folder or a desktop extension
package (`.tgz` or `.gz`). On Windows and Linux, Add has two install items, one
for a folder and one for a file. Create a skill opens a new chat with
`/create-skill` in the composer without sending it.

Installing a plugin shows a preview of the package first. The preview shows its
name, version, skills, agents, and MCP servers. Each server shows its transport
and URL, and for a server that needs sign-in, its sign-in hosts and scopes. The
preview also shows extension parts, ignored parts, and warnings. Choose Install
or Cancel. If the manager refuses the preview, the sheet shows the reason and
only offers Close. Install reports the result, then refreshes the list so the
plugin and its items appear. When the plugin's host parts need a restart, Vera
reconnects once running chats finish. If the package includes a desktop
extension, the report says to reload desktop extensions or restart the app. When
a server needs a sign-in, the report says to sign in from the plugin's row;
turning on a plugin that is not signed in says the same. Preview and install run
in a separate task process, not the desktop main process.

### Plugins tab

The Plugins tab lists the plugins and desktop extensions you installed, together,
and the extension folders named in `config.json`. When this build offers plugins
to add, they appear under Add to Vera, and your own appear under Yours. With nothing to offer, neither heading shows. Extensions
included with Vera are not listed.

Each row shows the item's icon, its name and its description. A plugin's
description is the one in its `plugin.json`. A plugin without one shows a count
of what it holds, except a plugin made from an installed extension, which shows
that extension's description. A plugin that is off says Off. Remove asks first.

A turned-on plugin with no usable saved sign-in shows a Sign in button on its
row. This is read from the sign-ins saved on this computer; no server is contacted.
Access that the service has cancelled shows only when you open the plugin.

### Skills tab

The Skills tab has up to three sections. Yours lists the skills in your home.
In folder <name> lists the skills in the selected folder, and it appears only
when a folder is selected. Its heading has a folder picker, and the picker's menu
has Open skills folder. A folder that has been deleted is not offered there.
Included with Vera lists the skills that come with the
app and from extensions included with Vera.

When the selected folder has been deleted, its section says: `This folder no
longer exists. Choose another one to see its skills.`

Plugin skill rows are read-only.

### Sections and rows

Each section shows six rows. When a section holds more, an arrow in its heading
opens the rest of that section. While you search, every matching item shows.

Every plugin, skill and extension has a colour icon. An item without its own
icon gets a built-in one, which is the same for the same name every time.

A row's three-dot menu offers Show in Finder (Open folder away from macOS). A
skill also has Try in a new chat, and a plugin or extension you installed also
has Turn on or Turn off and Remove.

A row's menu stays open until you click, press Escape or scroll.

Selecting an ordinary row opens a sheet. The Overview tab shows the file
rendered as Markdown beside Location, Scope, Loads in, Command, and Files. The
Files tab, shown only when a file was read, has a toggle between the rendered
file and its numbered source. Left and Right switch between the two tabs. The
rendered views leave out the frontmatter. The three-dot menu offers Open in
editor, Show in Finder (Open folder away from macOS), Copy Markdown, and Copy path. Try in a
new chat appears for skills: it opens a new chat with the skill's command in the
composer and does not send it. An unsent draft that is only a slash command is
replaced.

A plugin's sheet lists its skills and agents, with Location and Includes beside
them. Includes counts what the plugin holds. The sheet has Turn on or Turn off,
and Remove, which asks first. Its three-dot menu offers Show in Finder and Copy
path. After a change, Vera reconnects once running chats finish. If it cannot
reconnect, it stays connected and says why. The page keeps showing its list
while that reconnect is under way.

A plugin's sheet shows a sign-in for each of its servers that needs one, with
Sign in and Sign out. While the browser sign-in is open it reads
`Finish signing in to <name> in your browser.` with Cancel. The sign-in
continues when the sheet is closed, and the result still appears. Turning off or
removing the plugin cancels it first. See [Plugins](plugins.md) for package
details.

### Themes to install

Themes to install are in Settings, Appearance, under More themes. Click one to
try it before installing. Install keeps the theme and switches to it. Cancel puts
back the theme the window had.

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
