---
title: "Desktop app"
description: "Run Vera in a native window that attaches to the resident host."
---

# Desktop app

The desktop app is a sibling client, like the terminal UI. It does not start
itself a separate Vera: it attaches to the resident host for a home and speaks
the same wire protocol over that host's socket.

## The window

The window follows the structure of a code editor: a sidebar, the main area
with its header and banner, a right pane and a bottom panel. There is no
full-width title bar and no status bar.

- On macOS the window controls sit in the sidebar's top row, beside a button
  that hides the sidebar. Back and forward sit at the right of that row. Other
  platforms keep the system title bar.
- The main area has its own header: the title of the current page on the left
  and, at the right, a button that opens and closes the right pane. Both are
  left out on a full page (see Full pages). When the
  sidebar is hidden, the header leaves room for the window controls and takes
  the button that shows the sidebar again, with back and forward beside it. The
  window is dragged from the sidebar's top row, the main header and the right
  pane's top row. While a project view is open, the project's icon in a rounded
  tile and its name replace the page title in the main header.
- The sidebar and the main area are separated by one soft line. The sidebar,
  main header and right pane are set apart from the center by surface shade.
- The sidebar's bottom row shows a small colored dot with the connection state
  and, when Host build is shown, the host build, at the right a button that
  toggles the panel when a view is placed there, and a gear that opens Settings. Hovering the state shows the host build, protocol version, host process id and
  home path. Feedback opens a report form from the footer or the command palette.
  Help, a button with an icon and the word Help, opens the right pane if it is
  closed and a new Chat tab on a new chat with the help agent each time it is
  pressed; the main area stays on its page, so Help works from New Chat too. The agent
  answers questions about Vera and can open a dialog, a Settings section or a
  page in the window to show where something is; see Chat tabs.
  The host build stays on screen after the connection drops; the live
  values do not. The theme is chosen from the View menu.
  When a newer Vera has been found, a chip under the connection state reads
  Update available, or Update ready when the update is already downloaded, and
  Updating while an update runs. It opens the update sheet; see Updates.
- A banner under the main header appears when there is no connection or the
  startup check has a question. A lost connection offers Reconnect. A host that
  did not start and a missing install offer Try again and Run doctor, which opens
  the health check described under Sheets. The banner shows the reason; long
  reasons scroll inside it.
- While Browser tools are on, a notice at the bottom of the window says Vera can
  open, read and act on pages in the Browser and offers Turn off. The notice
  stays in every view until the tools are turned off.
- When the host announces a restart for an update, the banner says `Vera is
  restarting`. The window reconnects by itself once the host closes and the new
  host answers, and the draft in the composer stays unless the window relaunches
  into a newer build, which does not keep it. The host sends the notice
  on an open conversation's connection, so a window with no conversation open
  sees the connection drop and offers Reconnect. When a host of another build
  is already answering, as after `vera rollback`, that window reconnects by
  itself within a few seconds.
- When the installed Vera is another build than the app, the app relaunches
  itself into the matching desktop package and reopens the conversation it
  showed. When it cannot, the banner says `Vera was updated` and shows the build
  of each. It offers no button: quit and reopen Vera.

While attached, the app asks the host for its identity and session count every
three seconds. A reply that does not arrive, or a host that closes the
connection, ends the attachment and shows the banner.

When you quit the desktop app with background commands in a conversation open
in the main pane, a chat tab or a subagent pane, a confirmation counts them and offers `Cancel`,
`Keep running`, and `Stop and quit`. Keep running quits as usual and leaves the
conversations running; the host parks them after ten idle minutes. Stop and quit
asks the host to close each counted conversation still open in a pane before
quitting, with a three-second deadline.
The confirmation opens with `Cancel` focused. Cancel or Escape leaves the app
open and returns focus to where it was. The warning appears for menu Quit, Cmd+Q,
and closing the last window when that closes the app.

## Screens

The center and right pane are tab containers. Each shows its active tab, except
that only one Browser page is visible across both panes. Settings opens only in
the center. The
pages are New Chat, Search, Work, Plugins, Settings, Devices, Tour, Coverage, a
workspace and a session. Search, Work, Plugins, Devices, Tour and Coverage are
parts of the window that Settings > Show can hide; see Showing parts of the
window.

- New Chat is the home page. It has a greeting, a composer that starts a new
  session, and under it a New note row and a row for the panel, which carries
  the shortcut that shows or hides the panel. The New note row opens Notes and
  starts a note; it is shown while Notes is available. The composer is described
  under Composer.
- Search finds sessions by what was said in them and by their titles. A search
  of the messages, tool commands and file edits of every session runs in a
  separate process that reads the session files in the Vera home and exits when
  it has answered, so it does not wait on the host or delay it. A newer query
  stops the older one from the same place: the Search page and Cmd+K do not stop
  each other. A search that takes longer than a minute says it did not finish.
  This conversation reads that session's own file, wherever it is. The window matches titles of the sessions it has listed. Each result shows the
  session's title, folder (`Chat` for a chat) and age, and under it the lines
  that matched, with the words you typed marked. Everything searches all sessions; This conversation
  searches only the session last open. A menu limits the search to one folder and
  lists no chats. When Search is shown, Cmd+Shift+F (Ctrl+Shift+F on Windows and
  Linux) opens it and focuses and selects its current query, even when Search is
  already open.
  The shortcut also works from the Browser pane. Opening Search closes window
  Find and clears its highlights.
  Picking a result opens the session. For a content match, Find opens with the
  query after the conversation loads and selects the match in that entry when
  possible, or the first visible match in the conversation otherwise. This is
  always the window Find, even when a Files editor had focus. Find still
  counts and highlights matches across the main window. If only other parts of
  the window match, the count can be nonzero without scrolling away from the
  conversation. A title-only result does not open Find. Find does not search
  unloaded history; its usual keys and Escape apply. When the host stops at its
  first 20 sessions, a note under the results asks for more words.
- Work lists sessions waiting at an approval or a question, running sessions,
  and sessions whose turn ended while the window was open and that you have not
  opened since. A finished session leaves the list after an hour or when you open
  it. Group by State shows Needs you, Running and Finished since you last looked
  sections. Group by Folder shows a section per folder, with families ordered by
  their most urgent member: Needs you, then Running, then Finished. The choice is
  kept per home. A section appears only when it has a session. With none, the
  page says that nothing is waiting on you.
  A row shows the session's title and, when known, its last tool, folder and
  branch. Context use appears as a token count when the window is unknown, or as
  a meter and percentage when it is known. When the time is known, the row shows
  how long a running turn has run, how long a session has waited for you, or how
  long ago a turn finished. Wait age is kept in host memory and may be unknown
  after a host restart; an unknown age is omitted. A subagent sits beneath its
  direct parent at any depth when the parent is listed; otherwise it stands
  alone. Under State, the whole family sits in the section of its most urgent
  member: Needs you, then Running, then Finished. Under Folder, the family sits
  under its root's folder, even when a child has another folder. Each row keeps
  its own status and details. Click a row to open its conversation. An older host
  that does not provide the extra details still shows Work without them.
  Message all opens a text box below the subtitle. Cancel, Escape in the form,
  or the Message all button closes it and keeps the draft, except while sending.
  It sends to live, non-archived, top-level interactive conversations, including
  idle ones, but excludes conversations explicitly known to have no user message.
  Parked sessions and subagents do not receive it. The sending session is included
  only when eligible. An idle recipient starts a turn. The recipient count covers
  the host's full paged list and refreshes as session rows change; before it loads,
  the button is disabled without a no-sessions reason. With no eligible sessions,
  it says why. The list is read again before sending; if it cannot be read,
  nothing is sent and the draft stays. Vera stores the text in each recipient's
  inbox without an admission prompt, including when detached, and it survives a
  host restart. Automatic approval review treats it as your request. A delivery
  card shows the text and its source, with a link only to another source chat.
  After sending, `Sent to N sessions` counts accepted messages; a line opens to
  any failures and their reasons. If the host needs a restart to support Message
  all, the form says so. If delivery cannot be confirmed, check the sessions
  before sending again; Vera does not retry automatically.
- A workspace page opens when you click a folder's title in the Sessions view. It
  shows the folder's path, its git branch and the machine, a New chat here
  button that opens New Chat in that folder, and Show in Finder (Open folder on
  other platforms). Below them it counts the folder's sessions, the running ones
  and those that need you, says when the folder was last active, and lists its
  sessions.
- Devices lists the machines this window can reach. Today that is only this
  machine, with the connection state and host build. Picking it shows the host's
  state, its home and the newest sessions on it.
- A page with a pane that ships with Vera, such as Notes, has its own row under
  the page rows in the sidebar, labelled with the page's label. A page from an
  installed plugin is on the Library page and has a row only while you pin it:
  use the pin button on its Library card, or Pin to sidebar under its Library
  tab. Unpin it the same way, or right-click its row and pick Unpin from
  Sidebar. Pages that set `"place": "library"` (Artifacts and the Whiteboard)
  are on the Library page too. A row focuses a matching open tab, or opens a new
  tab using the page placement rules under Browser. A new Artifacts page lists the artifacts of every session in the
  home, newest first, in a group for each session, 50 at a time with Show more
  up to 200. The page has Reload and Open in your browser. When the page cannot
  be reached or the host no longer lists it, the page says so.
- A session page opens when you pick a row in the Sessions view, on Work, on
  Search or on a workspace or device page. Its title is the session's title, as
  its sidebar row shows it. It is described under Session view. See Layout for
  which tabs return when the desktop window reloads.
- Plugins shows plugins, desktop extensions and skills available for a session
  in one folder. The folder picker in the Skills tab's In folder heading picks
  the folder; it starts on the folder of the session last open, stays on it until
  you pick another, and lists no chats. The page asks the host to read the
  folder, so it needs no session: a stopped session is not started and no
  message is sent. With no folder picked it lists what a new chat loads from the
  home, and no repo items. If the host was started before this request existed, the page says
  `Vera needs a restart to read what this folder loads.` with Retry.
  The title row has a search box, an icon-only Reload button, and Add. Search
  covers every item in the open tab. Reload reads again. Add offers Install a
  plugin… and Create a skill on both tabs. Create a skill opens New Chat with
  `/create-skill` in the composer without sending it. On macOS, Install a plugin…
  opens one picker that accepts a plugin folder or a desktop extension package
  (`.tgz` or `.gz`). On Windows and Linux, Add has one install item for a folder
  and one for a file. The folder picker's menu also has Open skills folder, which
  opens the folder's skills directory in the file manager; it requires the desktop app.
  The Plugins tab lists the plugins and desktop extensions you installed,
  together. When the build offers plugins to add, they appear under Add to Vera,
  and your own appear under Yours; with nothing to offer, neither heading shows.
  Extensions included with the app are not listed. A plugin that is off says Off.
  A turned-on plugin with no usable saved sign-in shows a Sign in button on its
  row. This is read from the sign-ins saved on this computer; no server is contacted,
  so access the service has cancelled shows only when the plugin is opened.
  The Skills tab has Yours, In folder <name> when a folder is selected, and
  Included with Vera. The In folder section says `This folder no longer exists.
  Choose another one to see its skills.` when its folder has been deleted.
  Each section shows six rows, and an arrow in its heading opens the rest. Search
  shows every match. Every plugin, skill and extension has a colour icon; one
  without its own gets a built-in icon that is the same for the same name.
  A row shows the item's icon, name and description. A plugin's description is
  the one in its `plugin.json`, or else a count of what it holds. Remove asks first.
  Picking a row opens a sheet. Overview shows the file rendered as Markdown
  beside Location, Scope, Loads in, Command and Files. Files, which shows only
  when a file was read, has a switch between the rendered file and its numbered
  source. The rendered views leave out the file's frontmatter. The menu has Open in editor, Show in Finder (Open folder on other
  platforms), Copy Markdown and Copy path. Skills also have Try in a new chat,
  which opens a new chat with the skill's command in the composer and does not send
  it, replacing an unsent draft that is only a slash command. Plugin skills are
  read-only. A plugin's sheet has Turn on or Turn off and
  Remove, and a sign-in for each of its servers that needs one. The Remove
  question opens over the sheet. An extension the
  host could not load shows its error.
  Themes to install are in Settings, Appearance, under More themes; see The theme catalog.
- Tour lists every screen, sheet and session state in the window as cards, one
  click from each. Session cards open the newest session that is working,
  waiting on you, finished or idle, and say None right now when there is none.
  Page cards open a page and sheet cards open a sheet; a part that is off has no
  card. A Theme menu at the bottom switches the theme. Nothing on the Tour is staged; every card opens
  the real screen on the host the window is attached to.
- Coverage lists the steps of a session and, for each behavior in it, whether
  the window does it, does part of it, leaves it to the terminal, or cannot do
  it because the host does not serve it, with a note naming where to do it
  instead. A bar and a percentage sum it up, and pills filter by status.
  Tour and Coverage each have a button beside the title that opens the other.
- Settings has a list of sections on the left with a search box, and the chosen
  section on the right. It opens on Appearance. The sections sit under two
  headings: Settings, and Desktop for what the window keeps itself. Typing in
  the search box opens a list under it of matching settings and sections; a
  setting shows its name with its section under it, and a section shows its
  name alone. Every word you type must appear in the setting's name,
  description or keywords or its section's name, in any order. Up and Down
  move through the list, Enter or a click picks one, and Escape clears the box
  and closes the list. Picking a setting opens its section, scrolls the row to
  the middle, and gives it an accent outline and a light accent shade while a
  soft band of accent-tinted light sweeps across the row once, left to right.
  The row stays in the middle while its section finishes loading, until you
  scroll. The outline and shade stay until another result or section is picked
  or Settings is left; picking the same setting again repeats the sweep. With
  Reduce motion on or the system's reduced motion setting on, the outline and
  shade appear without the sweep. Picking a section opens it. The full list
  always stays under the search box, so no section is hidden while you type.
  When the page is narrow the list shows only each section's icon, with its
  section's icon, with its name on hover, and the search box becomes a search
  icon. Clicking that icon opens the whole list over the section, where search
  works the same way; Escape, a click outside or picking a section closes it
  again. A setting's control moves under its description when there is no room
  beside it.
  - Appearance picks the theme, imports a VS Code theme, and sets text size, code size and density (each
    Small or Compact, Default, Large or Comfortable), and has two switches. Reduce
    motion stops the status line's dots and sweep and the fade on new words. Past
    approvals, off by default, keeps each answered approval card in the
    conversation instead of dropping it; see Approvals and questions. These five
    are kept in the desktop's browser storage under the home's
    `machine/desktop/chromium`, not in `config.json`, so other clients do not use
    them.
  - Agents has the Suggest keeping notes switch, on by default, and lists the
    agents a session in the folder of the last open session can run as, or a new
    chat when there is none, with their scope and description, read from the
    host the same way as Plugins, with or without a session. The list does
    not change them; Choose Agent does. With the switch on, each session the
    window creates is told to offer to keep notes once, when a conversation
    produces something worth keeping. A session keeps the choice it was created
    with, so changing the switch affects new sessions only. The switch is kept
    in the desktop's browser storage like the Appearance settings, so other clients do not use them. The
    terminal, `vera -p` and the web client never offer notes.
  - Tools sets which tools new sessions send to the model, and works without an
    open session. The top line gives the estimated tokens and the number of
    tools sent with each request; when anything is on demand, it includes the
    two loading tools and says how many more tools are on demand. Under it, a
    bar has one block per group, sized by its estimated tokens, largest first.
    On-demand groups are striped at the end, with their total beside the bar.
    Pointing at or focusing a block names the group, with its tools and tokens,
    and highlights its row; clicking scrolls to the row. A Loading tools block
    is the size of the two loading tools. With many MCP servers, the smallest
    groups share one block. Each group and each connected MCP server has a row
    with its tool count, tokens and a menu. The group menu offers Always, On
    demand and Off. On demand is offered only for the Arc, Artifacts, Peers,
    Models and Feedback groups, MCP servers and their tools; other groups keep
    Always and Off. The menu option reads "On demand (experimental)": it works
    best with large MCP servers, some models have trouble running tools this
    way, and the setting may change between versions. An on-demand row shows
    its tool count and, in place of tokens, "Loaded when needed, about X
    tokens". The menu reads Mixed when only some of the group's tools are sent. The arrow opens the group's tools,
    where a tool can be Same as group, Always, On demand or Off. A tool blocked
    by a permission rule shows Off and cannot be changed here. A dot marks a
    row with its own setting, and Reset clears it; on a group, Reset also
    removes the settings of its tools. An MCP server that is not connected is
    listed as Not connected and can still be set. Settings for names Vera does
    not find are listed under Not found with a Remove button. Changes are
    written to `tool_loading` in `config.json`; open sessions keep the tools
    they started with. A row keeps its place while the page is open. See
    [Configuration files](configuration-files.md).
  - Approvals is described under Approvals and questions. Providers and Models
    are described under Models.
  - Context has the Context limit control, the same global `context_limit` in
    `config.json` that `/settings` > Overrides > Context limit changes in the
    terminal. A list offers Auto, 8k, 16k, 32k, 64k, 128k, 200k, 256k and 512k,
    and a limit already in `config.json` that is not one of those is listed
    too. Default removes the override, so each model's maximum applies; it is
    disabled while no override is set. Under the control the page says the
    current value, whether it is set by you or the shipped default, and whether
    the engine reads it or not, with the reason when it does not. A change
    saves at once, with no session open. See Context limits and compaction.
  - Web search lists the web search services Vera tries, in fallback order, or
    says none are connected. Each connected row shows where its key comes from
    (Key saved, Key from the
    environment variable's name, No key, or nothing when no key is needed).
    The host reports that source, so an exported key counts even though the
    desktop cannot read it. A switch turns a provider on or off, and the ⋯
    menu holds Move up, Move down, Set key, Remove key, Verify and Remove.
    Remove key appears only when a saved key exists, Remove only for a
    built-in, and Verify runs one small real search, which may incur service
    charges, with its result shown in that row. Add a service lists Exa and
    Brave with their credit notes, then any provider an extension loads, and
    asks for the key in a masked field when the provider needs one and has
    none. With the host not running, the screen says so, shows the providers
    saved in this home with their saved keys, and disables every control; it
    does not read the desktop's environment. A saved extension provider keeps
    the label the host last reported, or shows its id when the desktop has not
    read the host yet. A host that does not report key sources shows a notice:
    saved keys are shown and environment keys are not checked. Removing a provider takes a built-in off the list while keeping
    its key. The section writes the same files as the terminal's
    `/search-providers`, so either client shows the other's changes; see
    Search the web.
  - Workspaces lists the folders of the listed sessions, leaving out chats, the most recently
    active first, each with its path, session count and last activity, and Open,
    New chat here and Show in Finder.
  - Git & PRs lists the same folders with each one's current branch and says that
    Vera has no git or pull request settings.
  - Devices says that no other device can reach the host, since it listens on a
    local socket, and lists this window as the one active connection with the
    time it attached. Other clients attached to the same host are not listed.
  - Keyboard lists every shortcut by group with a search box. Shortcuts cannot
    be changed.
  - Updates chooses how the window handles new versions: Ask, Automatic or Off,
    with Check now. It is described under Updates.
  - Show, under Desktop, has one row per part of the window that can be hidden,
    each with Auto, On and Off, or On and Off where Auto does not apply. It is
    described under Showing parts of the window.
  - Data, under Desktop, counts the sessions the host lists, shows the
    desktop's folder `machine/desktop` in the home with Show in Finder (Open
    folder on other platforms), and has Reset for the appearance and for the
    layout. Its Storage row opens a Storage dialog with the space Vera uses on
    this computer, split into Sessions, Scratch, Logs, Caches, Extensions,
    Browser and Other, each with its size, a summary and its largest items;
    Old scratch outside the home is shown apart from the total. Refresh checks
    again, and Open folder reveals the home. Scratch, Logs and Old scratch
    have Free up space…, which shows what would be removed after a chosen idle
    age, then removes it after you tick the box. Session files are never
    removed. The row needs a host that knows the request: an older host shows
    Needs a newer Vera host and Manage is disabled.

The sidebar's top rows are the page rows: New Chat, Search, Work and Plugins.
New Chat is always there; the others show when their part of the window is shown.
A page with a pane that ships with Vera adds a row under these, unless it sets
`"place": "library"`. A page from an installed plugin adds a row only while you
have it pinned, and a plugin cannot pin its own page. Pins are kept in the Vera
home and are still there after a restart. Removing the plugin also removes its
pins; turning it off or updating it keeps them. The Library page lists the pages that
set `"place": "library"` and the pages with a pane from installed plugins. It has
one sidebar row, shown when it has at least one page. A page
opens once per window: opening an address that is already open in either pane
focuses its tab, including a drawing or note the page switched to after it
opened. A page lives in one pane. When it has a tab there, a request for another
address of the page opens a new tab in that pane, next to its existing tabs, and
focuses it; the existing tabs keep the addresses they show. The exception is a
page asking, from one of its tabs, to open another of its own addresses: its
other tab, if it has one, switches to that address. If that pane has no
room, the request opens no tab. The Library page has a heading, the sub-tabs, a "Make something
new" row and a grid of cards. The sub-tabs are Recents, Starred (when a page
supports stars) and one for each page, and the selected one is filled. The row
has one tile for each page that offers a new item, each with its own fill, texture and shape by page order (six of each, with fills set for light and dark themes), so tiles stay distinct in any theme, such as Drawing; a
tile opens that page with a new item, and the row shows only that page's tile on
a page's own sub-tab. Each card shows a preview of the item, its title and
"Edited <age>" (the date after a week). The preview sits on a framed card as a
page: the item's drawn shapes, its title and first lines of text, or the page's icon
when it has none. A drawing with no shapes shows the page's icon on a page in that page's tile fill and pattern. A card opens the
item in its page, in the center unless you keep that page elsewhere. The Library reads 48 items and
Show more adds 48 at a time, up to the newest 96. Hover or focus a card for a
star button and a menu with Delete; Delete asks you to confirm and, if it fails,
shows a short error on the card. A page that does not list its items shows one
card that opens the page. An installed page with a pane has a pin button on that
card, and its card is on Recents as well as under its own tab; an installed page
that lists items has Pin to sidebar beside the Open button under its tab. A sub-tab with no items says so, and a page that
could not be read gets a Retry line. The sidebar row shows while the Library
has at least one page. The Library is a full page without a tab, and its sidebar row is marked active while it shows. Opening a page or chat, going to another page or Close Tab leaves it, and Back returns to the previous page and its tab. From an open
project, the Library also closes the right pane and hides the project's fixed
tabs and the chat's buttons in the title bar; Back or the project's row brings
them back. The
command palette's Go to Library opens it
too; with no page placed there it says "No pages are in the Library yet."

The Arc row follows
when Arc is shown, with the saved task filters under it. Select Arc to open its
page, which holds Home, Tasks, Epics, Projects, Queue and Todos as tabs. From
another page it goes back to the Arc page shown last, an open task included.
From an open task it goes to the Arc tab used last. The window tab is named for
the tab shown: Arc on Home and Queue on Queue. The arrow beside Arc hides or
shows the saved filters without leaving the current page. They start shown, and
the desktop remembers the choice per home. If a saved filter is created while
they are hidden and focus is still in the save form, they are shown and the new
filter receives focus.
The row of the current page is filled. Work shows a count of sessions waiting on
you. Tour, Devices, Feedback and Settings open from the buttons in the
sidebar's footer, where Tour and Devices show only when their parts are on. Help
in the same footer opens a Chat tab.

Move tabs between the center and right pane using their move actions or by
dragging them. This includes New Chat, conversations, app pages, Review, Changes,
Plan, Files and Browser. A content move onto a pane body exchanges visible active
content when both items can move. Dropping on a tab strip instead inserts or
reorders the tab. A move is disabled when the destination cannot accept it.
Settings stays in the center.

Registered items can also be dragged to a pane. Drag an Arc task or note to open
or focus its own tab there. If it already has a tab, that tab moves to the target
instead of being duplicated. Dragging a note onto a chat's transcript or composer, or onto the New Chat composer,
inserts a reference, `Note "<title>" (id <id>)`, at the composer caret and leaves
the note body out; the note does not open in a pane. A caret inside a word moves
to the end of that word, quotes and line breaks in the title are replaced, and
Cmd+Z removes the reference. The agent reads the dropped note with `note_read`,
which is on by default, so it reads the note without any setup.

Back and forward sit in the sidebar's top row, or in the main header when the
sidebar is hidden. Each is disabled when there is no page in its direction.
History holds the last 50 pages. Opening a page other than the current one drops
the forward pages, as a browser does, and opening the current page adds nothing.
Pages that record their own places add them too: in Notes, each note, folder and
Recent you open is a step, and Back returns to it in the same Notes tab.

Cmd+N opens New Chat, Cmd+Shift+[ goes back, Cmd+Shift+] goes forward and Cmd+,
opens Settings and focuses its search. On macOS, Ctrl+- also goes back and
Ctrl+Shift+- goes forward. The Go menu holds New Chat, Back, Forward, Search, Work, Plugins,
Devices, Settings, Tour and Coverage. Cmd+Shift+F opens Search. Work, Plugins,
Devices, Tour and Coverage have no shortcut; the command palette reaches them. The menus leave out
the entries of parts that are off. On other platforms the modifier is Ctrl.

### Full pages

Work, Plugins, Notes, the Library and Arc are full pages in the center: the page
fills the whole area right of the sidebar. Arc's lists, Arc Home and a task
opened as a page count. A note or task dragged into a pane as its own tab, other
extension pages, Search, Settings, Devices, Tour, Coverage and New Chat do not.

On a full page there is no tab strip or `+` button, the header has no title,
background task list, session tools or right pane button, and the right pane is
not drawn. The pane comes back, open or closed as it was, when you leave the
page, and the shortcut that toggles it does nothing meanwhile. The exception is
a task previewed from Arc: the right pane shows that one tab, with its close and
move to center controls.

Notes shows no Reload or Open in your browser buttons as a full page. Reload
Page still reloads it.

Pages stay open behind a chat but are left out of the center's tab strip and of
Next Tab and Previous Tab. Opening a page from the sidebar, a command or a
shortcut shows it in the center. The center keeps one tab for each of Work,
Plugins, Notes, the Arc lists and an Arc task; these do not count toward the
center tab limit and do not replace another tab. Close Tab on a full page closes
it and returns to the most recent center tab that is not a page, or New Chat.
Closing a center tab never lands on a page. With text typed in Arc's New task
form, Close Tab asks before it discards the text. When the form is a window over
the page, so do its close button, Cancel, Escape, a click outside it, and opening
the command palette or another window, which then stays closed.

Going Back or Forward off a page puts away what was open on it. A menu closes.
A window, such as New task or a plugin's details, is there again with what you
typed when the page is shown. While a window is asking you to confirm, such as "Leave task?", shortcuts, menu items and the command palette do nothing until you answer. Clicking Arc in the sidebar from the Library brings back the Arc view you were on. A new note counts as open in Notes before it is first saved.

Opening something in the right pane from a full page, such as a link, a Help
chat or a web address, leaves the page: the center returns to its most recent
tab that is not a page, or New Chat, and the pane opens. Pages opened in the
background, and tabs the window restores by itself, leave you on the page. A
Library card opens its item in the center.

## Notes

Choose Notes in the sidebar to browse notes, or open Notes in the right pane.
From the sidebar, Notes always opens in the middle as a full page, and moves there if it was in the right pane. You can still open or drag Notes into the right pane beside a chat. The app sidebar stays as it is. Leaving Notes brings the right pane back. If you open the right pane while in Notes it stays open, and choosing Notes again closes it. Quitting in Notes does not leave it closed the next time Vera opens.

In the tree, drag a note or a folder onto a folder to move it there; dropping on a note moves it to that note's folder. Option-click adds a note to a selection and Shift-click selects a range; dragging any selected note moves them all, and Escape clears the selection. Undo appears after the move. The Notes home has a New note button. Delete in a note or folder menu, or the Delete key, removes it after you confirm (the whole selection when several are picked), and leaves a Markdown copy in the Notes `.trash` folder in your Vera home. Images are not copied. New note opens a blank editor. Notes saves it when you first enter a title or text. Leaving it untouched adds nothing to Recent, the tree, search or Back.

Discovery switches between Folders, Tags and Pinned with the segments above the tree; Left and Right arrows move between them. Tags are kept in the Vera home and are not written into the note's Markdown. A note's row menu and the open note's ··· menu each have Tags…, which lists the note's tags with a Remove button on each and a field where Enter adds a tag. A tag is 1 to 120 characters after trimming, and it does not depend on case, so Chart and chart are one tag. A note holds up to 32 tags, and a deleted note takes none. The Tags segment lists each tag with the number of notes that carry it, and choosing one searches those notes. It refreshes after a tag changes. When no note is open, the editor column shows the Notes home, and Recent at the top of the tree brings it back to the current tab and stays highlighted while it shows. The home lists Pinned items as cards with the opening text of the note, and the ten most recently modified notes with their folder and when they changed. Click a card or row to open it, and the card's Unpin button to remove the pin. A folder has an editable introduction. Include subfolders lists descendant notes. View, the first row of the ⋯ menu above the tree, chooses between Tree with notes, the default, and Tree and list. Notes view in Settings > Notes is the same choice, and it is kept in the Vera home. Drag the edge between Discovery and the editor to set its width; each view keeps its own. Notes also remembers how Tree and list divides its space, which of the two it shows, and the Layout choice. Tree with notes replaces both with one tree of folders and notes: a folder opens in place at any depth, a note opens in the editor, and the notes list is not shown. Clicking a folder also makes it the current folder, so the heading and + follow it. To open a folder's page there, choose Open folder page from its right-click menu. Search scope defaults to All folders. Choose This folder to limit a search to its branch.
Filters restrict tags, modified dates and note byte size before the result page is selected. Pin a note or a search to reopen it from Pinned.
The Sort notes setting persists in the profile. A pinned search recalls its own sort for that search. Relevance orders search results only and is not in the Sort menu; ordinary browsing uses the sort you choose. Sort is in the ⋯ menu in both views, and it orders whichever of Folders, Tags and Pinned is selected. In Folders it orders the notes, and folders stay in name order. In Tags, the size choices go by the number of notes with the tag, and the date choices by the tag's newest note. In Pinned, the size and date choices put pinned notes first, then folders and searches by name. The Pinned cards on the Notes home stay in the order you pinned them.
Search notes by title or text; each search term matches the start of a word,
and every term must match. Letters with accents match without them, `ß` is its
own letter, and punctuation is ignored. A search can have up to 1,000 characters
and 16 different words; repeated words count once. If it exceeds either limit,
the list shows the limit and keeps the search text so you can shorten it.
Use Next page or First page to browse the results; the paging buttons hide when every result fits on one page. When a focused paging
button loads a page, focus stays on an available paging button; if loading
fails, it stays on the button you pressed.
Choose New note to create a note. The New Chat screen's New note row opens Notes and runs the same action, both in a New Chat tab and in an empty center. Its name is the title above the text: a new note opens with the title selected, so type the name and press Enter to move into the note. Escape drops an unsaved change. Rename in the Discovery row menu does the same, and `F2` renames the focused row. A folder row's menu also has `New note` and `New folder`. The header's + menu and `CmdOrCtrl+Shift+N` while Notes is showing make a note in the folder of the open note, or at the root when no note is open. The shortcut also works while the cursor is in the note. Opening a note from search or switching to its tab reveals that note in the file tree.
While Notes is on screen, it checks about every three seconds for changes made in another window, and it refreshes the tree, the list and the Home list when something changed. Open folders, the selection and the scroll position stay as they were. The open note's title follows the change too. If the editor has no unsaved edits and no change review is open, it takes the new text, keeps the cursor where it was on the same text, and shows Updated for a moment. Otherwise its text is not replaced: the editor shows Note changed with View change, described below, and keeps unsaved edits. No check runs while Notes is hidden.
Drop an image on the editor, or paste one, to add it to the note. The desktop resizes it before upload: the longest side is at most 2000 px, the image is never enlarged, and WebP quality stays between 0.8 and 0.9, so small text in screenshots stays readable. The stored image is at most 1 MB. A GIF is kept unchanged when it is 500 KB or smaller. PNG, JPEG, GIF and WebP are accepted; SVG and sources over 100 MB are refused. Dropping any other kind of file shows a message and leaves the note unchanged. The original file is not kept. The note gets a relative Markdown image link named `pasted-YYYYMMDD-HHMMSS`, with a `-2` or higher suffix when the name is taken. The editor reaches the bottom of the page, so an image dropped on the blank space below the text goes at the end. A drop outside the editor, such as on the title, does nothing and does not open the file. An image dropped or pasted inside inline code, a link or a web address goes right after it. Inside a code block or HTML block it goes below the block, or above a code block that was never closed. An image dropped on a table goes below the table; one pasted inside a cell while editing the table's Markdown stays in the cell. Elsewhere it goes at the drop point or the cursor. Each image on a line shows its own picture below the line. The editor shows no picture for an image link written inside code, and such a link does not count as a use of the image, so it does not keep the file. Dropping or pasting into a new note saves the note first. A note holds up to 1,000 image links and 120 MB of images. Removing an image link from the text unlinks the image, and its file is removed when the 30-day retention ends. Moving a note between folders leaves its images unchanged. Deleting a note keeps its images until the deleted note is purged; the `.trash` Markdown copy does not include them.

Click a note to open it in the current tab. Cmd-click opens another tab.
Cmd+W closes the active note tab. Use Ctrl on Windows and Linux. When the strip holds more tabs than fit, the mouse wheel scrolls it sideways and a fade marks the edge with more tabs.
If another writer deletes the open note, a notice says so and the text stays on screen so you can copy it. Save as new note, shown when the text is not empty, keeps it as a new note. Closing the tab, switching tabs, opening another note and New note keep working.
Undo does not reach past a change taken from another writer.
Notes keeps up to 20 tabs. Opening a note in a new tab when 20 are open closes the oldest tab that is not active and shows a message with its title for a few seconds. On restore, the first 20 tabs are kept; when the active tab was past the 20th, it takes the 20th place.
Returning to Notes in the main area reopens its active note and its other note
tabs, including after quitting and reopening the desktop. When the desktop
restores Notes as the main page, it reopens that note. If another page was open,
the desktop keeps its usual startup page and restores the note when you open
Notes. Closing the note or leaving an empty tab active keeps it closed after a
restart. Notes tabs and the folders left open survive a desktop restart. A
right-pane Notes tab keeps its own selection while open; a new right-pane tab
starts empty.

Each note opens formatted. The Formatted | Markdown switch beside its ···
menu edits the same draft as Markdown source and back, and Mod-Alt-s does the
same. Reading view, in the ··· menu, renders the draft; choosing either side of
the switch leaves it. Resume editing returns to the editor. Full width in the same
menu widens the note column to the pane, with 48 px side padding; the narrow
column is the default. The choice applies to every note and survives a restart.
The tab follows the desktop theme. In the right pane, Add to context offers the selected text or
the whole draft. The host starts the local Notes process on first use and
stops it on exit.

The + button beside a hovered block, or typing `/` at the start of an empty line outside a code block, opens an insert menu of headings, a quote, a divider, lists, an image, a link, a code block, a table and columns. Text typed after `/` filters the menu, and it closes when nothing matches. Escape closes it and leaves the `/`; the menu stays closed while you keep typing on that line. Table opens a grid of up to 8 columns by 8 rows and inserts a Markdown table of the chosen size. A blank line separates the inserted item from any text above or below it.

Notes save automatically by default. To turn this off, open the note's ··· menu
and switch off Save automatically. Open Notes editors share this setting. The
status says Unsaved changes while the draft differs from the last save, and
Saved after it is written. You can keep typing while a save is in progress.
Press Cmd+S (Ctrl+S on Windows and Linux) to save in either mode, including
while History or a change review is open. If a conflict is waiting, the shortcut
opens its review. When saved changes merge into a draft, the editor keeps the
cursor or selection and undo history.

Automatic saving pauses while a change review or History is open, or a conflict
is waiting. If saving fails, the status shows the error; make another edit or
press the save shortcut to retry. Switching away from a note or closing its tab
saves pending edits first. If that save fails, the editor keeps the note open.
A tab with no unsaved edits can be left even when a conflict is waiting.

While the cursor is outside it, a `[[Title]]` link in a note shows only its label,
and clicking it opens that note. With the cursor inside, the link shows its
Markdown and a click edits it. Cmd+click (Ctrl+click on Windows and Linux) opens it in a
new tab. A `[[Title#^block-id]]` link opens the note at that block, and `[[Title#Heading]]`
opens it at that heading. `[[#Heading]]`
and `[[#^block-id]]` move within the open note. Links in tables and in reading
view follow the same way, and links inside code stay as written. A link that
matches no note shows a dashed red underline, and clicking it shows a short message
and creates nothing. A link that names a deleted block does the same. When more than
one note has the title, clicking the link opens a chooser that lists those notes
with their folders, and choosing one opens it; a link with a block id that only one
of them holds opens that note directly. Typing
`[[` offers up to 20 note titles that start with what you typed; choosing one
inserts `Title]]`. A note that other notes link to shows a collapsed "Linked
from N" section below its text, where N counts the linking notes. Expanding it lists
one row per note, paged with Show more; a note that links more than once shows "N links"
on its row. Clicking a row opens that note.
The section is hidden when no note links to the open one.

Renaming a note rewrites the `[[Old Title]]` links that point at it, in every note that
links to it, as part of the rename. The `#Heading`, `#^block-id` and `|label` parts stay,
and links inside code stay as written. Each rewritten note gets a new revision. If any
rewrite fails, the rename and all rewrites are undone. A link that already matched more
than one note with the old title is left alone unless a block id picked this note. When a
rewritten note is open with unsaved edits, it shows the usual "Note changed" prompt
with View change.

When another writer changes the note while the draft has unsaved edits, choose View change to compare the saved
text with your draft. Apply to draft accepts a change where it fits. Show gutter
changes and Hide gutter changes control the markers beside the text. If a save
creates a conflict, review the submitted edit and choose Keep saved, Use my
edit, or a suggested resolution when offered.

Choose History from the note menu to see revisions. Save edits before using
Restore to make an earlier revision current.

The Suggest keeping notes setting is separate from this page and does not direct
sessions to the Notes store.

## Find text in the window

Press Cmd+F on macOS or Ctrl+F on Windows and Linux, or choose Edit > Find.
While a Files editor has keyboard focus, Cmd+F opens that file's Find over the
whole editable document, including lines the read-only viewer has not mounted.
The rest of this section describes the window Find. Edit > Find in Window always
starts the window Find, and opening a Search result always starts it too.
When invoked from a Browser page, Find searches only that page. When invoked
elsewhere, it searches the main window, including the transcript, sidebar,
right pane and file source text, even in off-screen turns. It searches mounted
content in open shadow roots, including file source, diffs and trees. A virtualized
viewer can leave lines or rows unmounted; Find does not find those until the
viewer mounts them. It does not search unloaded conversation history, hidden
content, input or textarea values, closed shadow roots or iframe contents,
including file previews, Usage, extension pages and sandboxed extension frames.
Browser page search uses Chromium's native handling of frames. Use the Search
page to find
sessions by their content or title.

Type to highlight matches. The bar shows the current match and total, or `0/0`
when there are none. Main-window search stops at 1,000 matches and shows
`1000+` as the total when it reaches that limit. An open main-window search
updates when displayed text changes. It keeps the current match when it can
identify it, using bounded surrounding text when needed. Otherwise it selects
the match closest to the previous position, or the first match if that position
cannot be placed. With ambiguous identical matches, this can select a different
occurrence.

Enter, Down or the down-arrow button moves to the next match; Shift+Enter, Up or
the up-arrow button moves to the previous one. Navigation wraps at either end.
Press the Find shortcut again to select the query. While Find targets Browser,
switching tabs searches the active page; navigating searches the new page, with
the count cleared until it loads when necessary. Invoke Find again outside the
Browser page to search the main window. Escape or the close button clears the
search and highlights and returns focus to where it was.

## Command palette and sheets

Cmd+K or Cmd+Shift+P opens the command palette. Typing json, config or settings lists Edit config.json, which opens that file in an editor sheet over the window. The sheet's Examples panel copies a config.json snippet to the clipboard, and never inserts it. It lists commands that
need no argument and whose part of the window is shown, grouped as Go, Window,
Session, Theme and Help, with each command's shortcut. Individual theme
commands appear when you search for their names; Choose Theme and the import commands
are listed without a search. Typing filters the list by fuzzy match and marks the matched
letters. Up and Down move, Enter runs the command and Escape closes the
palette. Cmd+P opens Go to Session, with recent sessions shown when the query is empty.
Typing filters sessions by title and folder, including sessions outside the
recent list. The picker does not search conversation content.
Each row shows its folder and age and a dot while it is working or waiting on
you; Enter opens the session. The picker does not change the sidebar. Both are
in the View menu.

Cmd+/ opens Keyboard Shortcuts, a sheet with every shortcut by group and a
filter box. The Help menu holds it and the sheets below. Each sheet closes with
Escape, its close button or a click outside it.

One sheet shows at a time. Opening the command palette, a sheet or Background
tasks replaces the one that is open, and anything typed in it is dropped. A
New task sheet with typed text is the exception: it asks before it closes, and
the palette or sheet that was asked for stays closed. A confirmation, such as
the quit warning, and the Connect a provider dialog open on top instead. While
one is up the palette and other sheets do not open, and Escape closes only the
dialog on top.

A confirmation opens with one of its buttons focused, so Enter answers it. That
button confirms, except in these, where it is `Cancel` or `Keep editing`:
quitting or closing a session with background commands, an unsaved Arc draft,
a message edit, ending a BTW chat, Free up space and Offer Full access.

- Choose Agent, in the View menu, lists the agents the open session can run as,
  with the current one checked. A click or its number key switches the session
  to that agent. On New Chat it lists the agents a new session in the picked
  folder would offer, and a pick becomes the agent the first message runs as;
  see [Choose the agent of a new chat](agents.md#choose-the-agent-of-a-new-chat).
  With no session open and no New Chat page it says to open one.
- Choose Theme lists the built-in themes and the themes of the enabled
  desktop extensions, as two-column preview tiles by default or a list with
  swatches. It remembers that view per desktop client. Search narrows the themes
  and previews the first match. Arrow keys preview other matches without saving.
  Enter or clicking a theme saves it. Escape clears a search, then closes the
  sheet; closing restores the last saved theme.
- Rename Session, in the palette, opens a sheet with the open session's name to
  edit. Enter or `Rename` saves it. A saved session's name survives parking,
  closing and a host restart. The host refuses an empty name, one over 200 bytes,
  and a session that cannot be renamed, and the sheet says which.
- Session Diagnostics lists the open session's facts (id, title, folder, model,
  queued prompts, open requests; a chat's folder reads `Chat`) and the host's (connection, process id, build,
  protocol, home, platform). During a retry it also shows the attempt, last
  failure and, while waiting, the next attempt's local time. Copy puts the
  facts on the clipboard as text. The session menu opens it for the session on
  screen.
- Check Vera's Health checks the connection, the protocol version, the session
  list, extensions and providers from what this window knows, with Run again.
  For a full check it suggests `vera doctor` in a terminal and copies it.
- Extensions lists the extensions the host could not load, with each error, and
  opens Plugins. Turning those extensions on or off and installing them is not
  available from the window. Desktop extensions are managed in Plugins.
- Configuration Files lists Vera's configuration files and what each holds, and
  shows the Vera home in Finder. Editing them is done with `/configure` in the
  terminal UI.
- Feedback opens a form to report a bug or request a feature. Choose a kind,
  enter a title and description, and optionally include a screenshot captured
  when the form opened or add images by picker, drop or paste. Remove an image
  before saving if needed. Save report writes it on this computer and offers to
  show the report folder in the file manager. Escape cancels.
- Model Failures and Standing Nudges say the window cannot read them and
  name the terminal commands that do: `/failure-report` and `/diagnostics` for
  failures, `/nudges` for nudges.

Copying a conversation, the diagnostics or the doctor command, switching
agents, and renaming, cloning or closing a session, show a short notice in the
window's corner that fades on its own.

## Layout

Views live in three locations: the sidebar on the left, the right pane and the
bottom panel. A location holds view containers. Below the sidebar's page rows,
the sidebar switches its containers with rows, each an icon and a title, with the
selected row filled. Those rows are hidden while the sidebar holds exactly one
container. They show with any other number of containers, and while a container
is being dragged. The panel switches them with tabs. A container holds
one or more views stacked on top of each other, and each view has a header that
collapses it. The right pane works differently, described below. The main area
is not a location for views.

The center and right pane hold tabs. A tab is one open copy of a kind of pane: Review,
Changes, Plan, Files, Context window, Browser, Chat or Subagents, or a page supplied by Vera or an extension. The kinds come from one list, and the tiles, the
launcher, the tab strip and the saved layout all follow it. The top row holds the
tabs, a `+` button, and at the right the button that closes the pane. A tab shows
its kind's icon and title, or the page's title for a Browser tab, and has a close
button that shows while the pointer is over the tab and on the active tab. The
same kind can be open multiple times. The right pane has no count limit on Chat
tabs, and its other kinds are subject to the 16-tab pane limit. The center holds
a limited number of tabs, Chat tabs included; see Center tab limit. Kind limits are shared across both panes:
12 Browser tabs, one Subagents tab and up to 3 tabs of an extension page with its
own pane. A dedicated page kind is titled with the page's label and has the page icon, and its tile and launcher row open the page's list. Generic page tabs open from page links and addresses, not from a tile or launcher row. The Chat kind's
tile and launcher row are titled Help and start a new Help chat. With no tabs the
right pane shows a search field, recent pages and a New section with one tile for each
kind that can be opened. The center with no tabs shows the New Chat screen, including its composer.
The right pane's field filters tiles and recent pages; it also opens a
web address. Focus the field to see recent pages, use the arrow keys to select one
and Enter to open it, or Escape to close the list. Other text filters without
opening a web search. Recent pages stay in the desktop home between launches.
A tile is disabled while its kind cannot take another tab. Picking a tile, or a
kind in the launcher, opens a new tab of that kind and shows it. The tile of a page
kind focuses the page's tab instead when the page is already open in either pane, and otherwise opens it in the pane the tile is in. `+`
opens the launcher, which has a filter field and a row for each kind with its
shortcut. If the typed text is a web
address, such as `example.com/docs`, `localhost:3000` or one that starts with
`https://`, the first row opens it in a new Browser tab; a bare word such as `files`
only filters. Up/Down move through the rows, Enter opens the focused row and Escape
closes the launcher. A view's own empty state shows inside its tab as before.
Cmd+W (Ctrl+W on other platforms), or View > Close Tab, closes the shown tab in
the focused center or right pane. Clicking a tab or its contents selects the pane,
including a click on the transcript. Repeated closes started in a pane stay in
that pane. When focus and the last click are outside both panes, the command
closes the most recently active shown tab in a visible pane. A tab covered by a
project's Threads or Context is not shown, so it is never the one closed. With no visible tab,
no tab in a selected pane, or the selected right pane hidden, it does nothing and
never closes the window. A view with its own tabs gets the command first: Files
closes its active file tab, and Notes closes its active note tab. Notes with only
an empty tab left passes the command to its pane. Closing a conversation tab keeps
its history. In a project's right pane, the command does nothing while Threads or
Context is shown, and a thread opened from Threads closes back to that list. The
thread keeps running and its history is kept. Closing the last tab in the right pane brings its tiles back;
closing the center's last tab brings back the New Chat screen. On a full page, see Full pages.

The desktop keeps up to six ordinary conversation views resident across both
panes, including visible views. A hidden view is released after ten minutes, or
earlier when another visible conversation needs its slot. Its tab and unsent
draft remain while the window is open; selecting it attaches the view again.
Sidekicks keep their existing lifecycle.

Cmd+[ and Cmd+] are Previous Tab and Next Tab. With the right pane shown and
focused, or last clicked, they move through everything its switcher offers,
including a project's Threads and Context, and wrap at either end. With only one
entry there they do nothing. They never leave the pane for the center or the
sidebar, and a click or a key pressed inside the project panel counts as focus
on the pane. Otherwise they step through the center's tabs when the center holds more than one, and
through the sidebar when it does not: projects and top-level sessions, in the
order they are listed. Threads under a project are skipped. Both tabs and
sidebar rows wrap at either end. With the sidebar hidden or nothing in it to
step to, they select the previous or next tab in the focused or most recently
active pane.

Cmd+Shift+T reopens the most recently closed top-level tab in a pane at its
former position. When focus is outside both panes, it uses the most recently
active visible pane. Reopen keeps up to 16 closed tabs per pane for the current
window and does not carry them across restarts. Tab and kind limits still apply.
Use Ctrl instead of Cmd on Windows and Linux. These shortcuts do not cycle or
reopen tabs within Files or Notes.

When a tool in the open session returns a notice with a link to a page that has
its own pane, as `artifact_write` does, the window makes sure that page has a tab
in the right pane. The tab opens on the linked address, behind the tab you are on;
the new tab is shown only when the pane is open and shows no tab. The window never
switches tabs, opens a closed pane or takes the keyboard focus for it, and a later
notice does not move a tab that is already open. A tab that is not the shown one
gets a green dot while something new arrived for it, and while the pane is hidden
the dot is also on the button that opens the pane. Showing the tab clears it. The
dots are not saved. Only notices that arrive while the window watches the session
count, not the history it opens with. When the pane already holds 16 tabs, or the
page its limit, a notice opens nothing and shows no dot.

Nine views ship with the app:

- Sessions, in the sidebar, loads the latest 50 sessions of the home, most recent
  first, and lists the newest 20 chats among them. A session and its subagents
  count as one chat, and the 20 are shared by all folder groups. A chat that is
  open, working or waiting on you is listed even when it is not among them. Open
  means a tab in the center or the right pane holds the chat, shown or not. A tab
  that another page or chat replaces no longer counts. Pinned chats, projects and
  Archived are not affected and do not use up the 20. Under Group by Folder,
  chats under a collapsed Chats heading are not counted, and an expanded one
  lists at least its newest chat. The other chats are not
  archived or deleted, and Search still finds them. `Show more` at the end of the
  list lists 20 more, from loaded sessions first, and loads 50 older sessions
  when those run short, with no maximum. It disappears when everything is listed.
  The list returns to 20 after you hide and show the sidebar, move the Sessions
  view or restart the window. Background
  refreshes update the latest sessions and keep older rows, whose details can be
  stale until reconnect. Reconnecting keeps the rows shown. Restarting the window
  starts with the latest 50 sessions. It opens as one plain list under Group by None.
  The filter button at the right of the view's header opens a menu with
  `Group by` and the current choice,
  then `Folder` and `None`; the chosen one has a check. Folder groups the list by
  folder. The choice is kept per home in `machine/desktop/sidebar.json` and
  survives a restart.

  Cmd+1 to Cmd+9 open the first nine projects and top-level sessions in the
  sidebar, counted from the top: pinned projects, pinned sessions, the projects
  in an open Projects group, then the other sessions. Threads and rows in closed
  groups are not counted. A project coordinator is never listed among the other
  sessions, so closing the Projects group leaves no row for it unless the
  coordinator itself is pinned. Holding Cmd alone shows each row's number on the row,
  also while the project panel or a Browser page has focus, until Cmd is released
  or the app loses focus. The keys work from both.
  The keys do nothing while the sidebar is hidden. On Windows and Linux the
  modifier is Ctrl.

  Unless `vera.projects` is disabled in Home config, a Projects group sits
  above the session groups and lists the most recently updated
  projects with their project icons, titles, status, time, an expand caret and
  Pin or Unpin buttons. Select the header's title or caret to collapse or
  expand the group. Its `+` button opens New project, which asks for a name, an
  optional goal and an optional folder list, creates the project and starts its
  coordinator in the first listed folder, or in the project's own files folder
  when the list is empty. Folders are added with Add folder or by dropping them
  on the dialog, and removed with each row's x button. A failed start keeps the
  project and the dialog offers Start coordinator with the same project id; the
  stored folders stay as they were. A project without
  a chosen icon shows a generated glyph from its
  project id, as a subagent does. Hovering a project row reveals its `…`
  button; its menu holds Rename…, Change icon… and Delete Project…. Change
  icon… opens the same picker as a session row, and the chosen emoji or glyph
  color is kept in `machine/desktop/session-tags.json` under the project id.
  Project icons are local to the desktop and are not part of the project
  record. Delete Project… opens a sheet that names the project and says how
  many of its sessions move to the system Trash, with Cancel and Delete
  Project. Deleting removes the project from the Projects group, moves each of
  its sessions to the system Trash (a working session is stopped first),
  closes the project view and every tab showing those sessions, and says
  `Project deleted`. The project's record, description and plan are kept in
  the Projects `.trash` folder in your Vera home. Folders you added to the
  project are not changed. A session that cannot be moved stays in the sidebar
  as an ordinary session, and the toast says how many could not be moved.

  Its first 50 projects load with their session IDs and roles, and
  `Show more` adds 50 at a time up to 200 projects. Projects past the 200 most
  recently updated are not listed; the group then ends with `Showing the 200
  most recently updated of N projects`, where N is the total number of
  projects. The line is plain text, takes no focus and does nothing when
  clicked. A project returns to the list when it is updated. A project's
  coordinator and threads, and their subagents, appear under it and not in the
  sessions list while its row is drawn: with Projects open (a project past the
  loaded pages is reached with Show more) or while it is pinned. With Projects
  closed, an unpinned project's threads appear in the sessions list, as do the
  threads of a project past the 200 cap. A coordinator does not appear there. A
  session you pinned yourself stays under Pinned, with its subagents, and also
  shows under its project; only the sessions list leaves it out. A
  project with more than 100 sessions is left out of the list, pinned
  included. A pinned project outside the loaded pages is read by id and still
  shows under Pinned; one the host no longer has is hidden and its pin stays.
  The group and its `Show more` stay while more pages exist, even when every
  loaded project is pinned. The loaded pages reload when the window gains
  focus, at most once every 30 seconds, and when the session list gains a
  session newer than the newest row seen, once a second. A reload reads the
  open pages, including a `Show more` still in flight, builds one list and
  swaps it in, so the rows stay while it reads, and a failed reload keeps them.
  A reload asked for during another runs once after it. Collapsing the
  Projects group drops it to the first 50 projects and cancels a reload; the
  pinned rows stay, and a reload the collapse cancelled runs when the group
  opens again. The first time, the most recently updated project starts
  expanded; after that the window keeps which projects are expanded and whether
  the Projects group is closed, across launches. An expanded
  project shows up to 25 thread rows, and `Show more` adds 25. A project is
  Waiting on you when any of its sessions waits, otherwise Working when any
  works, otherwise Idle. Thread rows show the session title, status and time,
  or the first eight characters of the session ID when the session has no live
  row. A thread or coordinator missing from the loaded session rows is read by
  id, so its title still shows. Each visible id is read once per expansion; an
  unresolved id is retried when the list changes (Show more projects, a pin
  change or a reload), and after the project collapses and expands. Names
  stay only while their project is expanded and on screen, except that a
  pinned project keeps its names when the Projects group closes. Project pins
  are kept like session pins; expansion and thread page size last while the
  window is open.

  Clicking a project opens its first coordinator in the center, with the
  project's Threads and Context tabs in the right pane. The Threads tab has a
  list icon and the thread count in a badge, and the Context tab has a layers
  icon; the open Threads tab's badge uses the accent fill. Hiding the sidebar
  keeps the project view, its fixed tabs and its center limit. Clicking a
  thread opens that thread's Chat in the right pane beside the coordinator. A tab
  already showing that session is focused instead of duplicated. A Chat tab
  already open in the center stays where it sits and is not brought to the
  front, while one in the right pane is. A project with no coordinator opens
  its Threads and Context panel over Home, with no chat in the center. An
  open project view shows a title or description the coordinator changes
  without reloading. A thread's opening message from
  its coordinator is a card headed `Brief from coordinator` that holds the
  brief text and a `Project description` chip; the chip opens the project's
  `description.md` with the system's default application. Long words in a
  message wrap, and the chat does not scroll sideways. A session-only Artifacts page shows the session's
  newest artifact and switches among that session's artifacts; with none it
  shows `No artifacts yet. An artifact appears here when an agent writes one
  with artifact_write.` and opens the first one written. An Artifacts page
  waiting for its first answer shows `Loading...`, and one that cannot load
  its artifacts shows `Can't load artifacts right now.` and tries again.

  Under Folder, a group's heading is the last segment of the folder path, or
  `No folder` when a session has none. Hovering the heading shows the full path.
  Chats, which are sessions with no folder of their own, share one group headed
  `Chats`; its heading opens no workspace page. Under None, chats sit in the
  plain list. Groups are in the order of their most recent session, and rows keep
  the host's order inside a group. A workspace with one top-level session whose
  title matches the folder name shows as one folder row with a folder icon and
  no separate heading; the row opens the session. Any other group draws its
  heading over its session rows, and the heading opens the workspace page.

  A subagent is listed under its direct parent at any depth, in that session's
  place in the list or group. A subagent of a chat does not get a group named
  after the chat's folder. A pinned session carries its whole subtree into
  Pinned; a stale pin on a subagent does not list it on its own. Subagents start
  collapsed beneath their parent. The number after a parent's title counts its
  direct children, and the chevron beside it shows or hides them. The Chats
  group stays open or closed as you left it across launches. A parent collapses
  and expands while the window stays open, and that state is not kept.

  Archived sessions and their subagents leave Pinned, Chats and their folder
  groups for an `Archived` group at the bottom. It starts collapsed, stays as
  you left it across launches, and starts collapsed again after it leaves the
  list. Opening an
  archived session from that group or Go to Session does not unarchive it. Each
  top-level row shows the session's title, its time since the last activity
  (`now`, `5m`, `3h`, `2d`, `1mo`, `1y`) and a Pin or Unpin button. A working
  session has a rotating indicator in the time's place, and a session waiting on
  you has a filled dot there. Reduce motion stops the rotating indicator. A
  nested row shows its title, with the working spinner or waiting dot, and no
  time or Pin. Picking a row opens that session, and the row of the
  open session is filled. The Pin or Unpin button on a top-level row does the
  same as the menu item. With a row focused, Up and Down move through the
  visible rows, Right expands a row or moves into its children, and Left
  collapses it or moves to its parent.

  While the first list loads, the window can show the last saved first 50 rows
  for this home, dimmed until the host answers. The saved rows may be out of
  date. If no saved list is available, the view says `Loading sessions.` The host
  can return a list with last-known rows when a session process does not answer in
  time.

  A session's title is its name, whether you gave it or the session's model
  did after the first turn, or else the start of its first prompt, the same as in the terminal UI.
  Only a session with neither shows its generated name, such as
  `swift-stone:d14d`. The row and the window's title bar follow a rename within
  the sidebar's three-second refresh, without another turn. The title bar and
  the empty session page read the title of the open session from the host.

  Subagents have a generated icon based on their session id. The same icon
  appears in the sidebar, conversation, Subagents tab and session summaries.
  Choosing an icon on a subagent replaces it in those places; Remove returns
  the generated icon.
  Top-level sessions and chats show no icon until one is chosen. Colors and
  chosen icons are kept in `machine/desktop/session-tags.json` under the home,
  independently of the session name and the terminal UI. Changes survive a
  desktop restart. A failed save shows a notice.

  Hovering a row shows a `…` button in place of its time; it and a right-click
  on the row open the row's menu:

  - Rename… opens the session and its rename sheet.
  - Color picks a colored dot before the name, or None removes it.
  - Change icon… opens a picker for an emoji or a shaded glyph. Filter finds
    entries by name, Shuffle picks one, and the tabs switch between emoji and
    glyphs. Choose a skin tone or glyph color in the picker. Recent shows the
    last selections; the emoji category buttons jump to their sections. Arrow
    keys move through the grid, Enter picks and Escape closes. Emoji availability
    depends on the system's fonts. Remove clears a chosen icon. On macOS and
    Windows, System emoji opens the system panel.
  - Pin Session is offered on a top-level row, and moves it and its subagents
    into a `Pinned` group at the top of the list, in the order the sessions were
    pinned. Unpin Session puts it back in the plain list or under its folder.
    Pins are kept per home in `machine/desktop/pins.json`, at most 50; a newer pin
    past that drops the oldest. The terminal UI keeps its own pins. A pinned
    session shows only while it is among the sessions the list has loaded.
  - Archive Session moves the session and its subagents into Archived; Unarchive
    Session returns them to their groups, including Pinned when still pinned.
    Either action on a subagent's row applies to its parent session family,
    even when the parent is outside the loaded page. Pins are preserved. The host saves the archive choice with
    the session, so it survives a host restart and other windows see it too.
    Archiving leaves the open conversation shown, never stops a running turn and
    does not change when an idle session parks. A session that needs you still
    shows its notice, which opens it without unarchiving. The terminal has no
    archive control, and archiving does not hide a session there.
  - Open Files Pane opens the session and the right pane on its Files view. The
    row is offered while Files is shown.
  - Clone Session copies the session and opens the copy, without the original's
    desktop color or chosen icon.
  - Close Session stops the session, and is offered only while the host runs it.
    Closing the open session returns to New Chat; closing another leaves the page
    as it is. If the session has background commands, a confirmation counts
    them and offers `Stop and close` or `Cancel`, with `Cancel` focused.
  - Delete Session… is offered on every session: in a sidebar row's menu, in a
    project panel thread row's menu, and in the open chat's session menu,
    which is how a project coordinator is deleted because it has no thread
    row. A sheet names the chat and says its conversation and saved images
    move to the system Trash, with Cancel and Move to Trash. A chat that is
    still working asks again and offers `Stop and move to Trash`; an open chat
    needs no second step. A successful delete closes the session's tab or
    pane, returns to New Chat when it was the open conversation, removes its
    row and says `Moved to the Trash`. A session that belongs to a project is
    also removed from that project's thread list, which keeps the project and
    its other sessions. A project whose coordinator is gone still opens from its
    project row, with its Threads and Context panel and its remaining threads.
    Recovery is from the system Trash.
- Review, Changes and Plan, each in its own container that opens as right pane
  tabs, follow the open session. Files follows the open session or the folder
  picked on New Chat; see Session tools. Each can be shown or hidden in
  Settings > Show.
- Context window, in its own right pane tab, shows the open session's environment,
  linked folders and context usage; see Session tools.
- Browser, in its own container that opens as right pane tabs, holds websites;
  see Browser.
- Chat, in its own container that opens as right pane tabs, shows one session's
  conversation with its own composer; see Chat tabs.
- Output, in the bottom panel, lists the app's own connection events: attaching,
  losing and regaining the host, startup questions and the answers sent. It keeps
  the last 200 lines in memory and does not survive a restart. The panel is
  hidden until it is first shown.

The right pane is closed in the default layout and opens with the button at
the right of the main header, Cmd+Alt+B, the View menu or a command; a saved
layout keeps whichever state you left it in. Settings leaves the right pane and
its controls available.
Moving a view or container into a closed location opens it. A new window has no
right pane tabs.

View headers show the view's title in mixed case in a muted color. A container
with a single shown view draws no title for it, since the switcher already names
it. The chevron and view actions button appear when the pointer is over the
header or the header has keyboard focus, and the chevron stays visible while the
view is collapsed. Files and Changes put the view actions in their own More
menu when it is available, rather than showing a second actions button in the
header. Right-clicking the view header opens that same menu. Views in a
container are separated by space and shade, not by lines.

You can:

- Drag a view header onto another container's header or body to move it there,
  onto the sidebar's rows, the right pane's tabs or the panel's tabs to give it a
  container of its own, or onto the strip that appears at the edge of a hidden
  sidebar or panel. Open the right pane before dragging a view or container there.
- Drag a container's row or tab to another place in the same strip,
  or to another location.
- Drag a right pane tab to another place in the strip to reorder it. Except for
  generic page tabs, dragging one to the sidebar or the panel moves its kind's
  container there and closes every tab of that kind in the pane. Dragging a container from the sidebar or the panel
  into the right pane opens one tab of its kind. Containers placed in the sidebar
  or the panel are not offered by the tiles or the launcher.
- Right-click a view header, or use its actions button, to hide the view, move it
  to the sidebar, right pane or panel, move it into another container, move it to
  a new container, or reset its location. Right-click a sidebar row or a panel tab
  for the same choices on the whole container. Right-click a content tab to move
  it to the other pane or close it. A tab can also offer choices for its kind's
  container; hiding or moving the container closes its tabs. Right-click an empty
  part of a strip to show or hide any container placed there.
- Collapse a view by clicking its header, when its container shows more than one
  view.
- Resize the sidebar, right pane and panel by dragging the sash on their inner
  edge. Double-click a sash to restore its default size. With a sash focused, the
  arrow keys move it.
- Hide or show a location with Cmd+B (sidebar), Cmd+J (panel) and Cmd+Alt+B
  (right pane), or with the same items in the View menu. On other platforms the
  modifier is Ctrl. View > Reset Layout puts every view, container, size and
  visibility back to its default. It leaves the sidebar's open and closed groups
  and projects as they are.

Each of these is a command. The commands are `layout.toggleSidebar`,
`layout.toggleRightPane`, `layout.togglePanel`, `layout.closeTab`, `layout.previousTab`,
`layout.nextTab`, `layout.reopenTab`, `layout.reset`, `view.moveTo`,
`view.hide`, `view.show`, `view.collapse`, `view.expand`, `view.reset`,
`container.moveTo`, `container.hide`, `container.show`, `container.activate`,
`container.reset`, `tab.open`, `tab.activate`, `tab.close`, `chat.help`, `theme.<name>` (one per built-in theme, with `theme.highContrast` for High contrast),
`theme.imported.<name>` (one per theme a desktop extension adds), `vera.vscode-theme-import.import`,
`vera.vscode-theme-import.installed`, `go.newChat`,
`go.search`, `go.work`, `go.customize`, `go.settings`, `go.back`, `go.forward`,
`session.rewind`, `session.compact`, `session.subagents` (shows the Subagents tab), `session.tasks`
(opens the Background tasks panel), `session.copyConversation` and
`session.quote`. `container.activate` and the shortcuts of a kind show the most
recently active tab of that kind, and open one when there is none; `tab.open`
always opens a new tab of the kind, and `tab.activate` and `tab.close` take a
tab's id.
Menus and shortcuts run commands and nothing else.

A view is told whether it is visible and never where it sits. A location with
nothing in it is not drawn, except that the sidebar's rows stay so a container
can be dragged back to the sidebar.

The layout is saved to `machine/desktop/layout.json` under the home, a trial home keeping
its own. The file holds only what you changed, in a versioned format, and is
written after changes settle and when the window closes. A saved layout wins over
every default. If it names a view or container that is not registered, that
entry is ignored and the rest applies; when the view is registered again it
returns to where you last put it. A file that cannot be read is moved to
`layout.json.bad` and the defaults apply.

The file holds both panes' tabs, their order and active tabs, including inactive
tabs. Built-in pages, individual Arc task tabs, Chat tabs with valid metadata,
Usage, Workflow runs and durable extension pages return after a restart in
either pane. Help tabs are saved
after the host confirms the switch to the help agent. Browser, Subagents, `/btw`
and generic page tabs are not saved. A restored dedicated page comes back showing
its page's list; a dedicated note tab reopens its note. A version 1 layout retains
its existing right tabs and makes the
old center content the active center tab, even above kind limits. A tab saved for
a kind that is not registered is ignored, and a tab list that cannot be read is
dropped.

### Center tab limit

The center holds 1 tab, both in a project and outside one. Chat tabs count. Set
the limits in Home config, as whole numbers from 1 to 16:

```json
"desktop": { "centerTabs": { "max": 4, "projectMax": 1 } }
```

`max` is the limit outside a project and `projectMax` the limit in one. A value
that is missing or is not a whole number from 1 to 16 takes its default. The host
starts anyway and names the field in a config warning, and the desktop uses the
default for that key. The desktop reads the setting when it starts.

Full pages do not count toward either limit and are never the tab replaced.

A full center is not a refusal. A new tab, a navigation to another page or session,
a reopened tab or a tab moved in from the right pane takes the place of the least
recently used tab that is not shown, at its position. Cmd+Shift+T reopens the
replaced tab like a closed one. A tab moved in from the right pane swaps with that
tab, which goes to the pane the moved tab came from. With a limit of 1, the new tab replaces the only
tab. The right pane is not governed by these limits, and a kind's own limit still
applies. Browser pages that a site opens go to the right pane while the center is full.
When `projectMax` is larger than `max`, a center that kept more tabs in a project
is cut down to `max` by the first open or move into it outside a project, which
replaces its least recently used tabs; Cmd+Shift+T reopens them.

Some kinds have their own limit across both panes: 12 Browser tabs, one Subagents
tab, and up to 3 tabs of an extension page with its own pane. That limit is separate
from the center limit and does not replace tabs. When a kind is at its limit, no new
tab of that kind opens, even with room in the center, until you close one of that
kind. For Browser, the tile and launcher row are disabled and a page a site tries to
open is refused. Close a tab of that kind to open another.

The window counts as in a project while the center shows the coordinator chat of a
project the window has loaded. Hiding the sidebar does not leave the project: the
project view, its center limit and its fixed Threads and Context tabs stay. There,
once the center holds its limit, a new tab or navigation opens in the right pane,
opening it if it was hidden, and the center keeps its page. A session that belongs
to no project the window has loaded leaves the project: it takes the center under
the normal limit, and the fixed project tabs go away. Settings opens only in the
center, so it takes the place of the center tab. Moving a tab to a full project
center does nothing.

When the center limit is 1 and the center holds one tab, the center shows no tab
strip and no `+` button. A saved layout whose center still holds more tabs than the
larger of the two limits, once chat tabs that cannot be restored are gone, keeps the
shown tab and the most recently used others when the window opens; the next change to
the layout saves it.

## Showing parts of the window

Optional parts of the window have one setting each, in Settings > Show. A
setting is Auto, On or Off. A choice applies at once, with no restart, and is
kept in `machine/desktop/flags.json` under the home:

```
{"work": "on", "devices": "off", "showReasoning": "on"}
```

The file holds only the choices made, so a part it does not name follows its
default. Saving a choice leaves any other key in the file as it was. The window
reads the file when it starts or its page reloads, so a hand edit needs a
restart. A missing, oversized (over 4 KB) or invalid file puts every part at its
default. The host does not read the file.

The core of the window has no setting and is always shown: New Chat, the
Sessions view, the composer, Choose Agent, Settings, Feedback and Help.

On shows a part. Off removes its entry points: its page row or button, its
commands in the command palette, the menus and the slash menu, its shortcut, its
Tour card, and a pane toggle when no pane is left to open. Off deletes no data and
stops no work. Changes, plans and files stay with their sessions, the connection
log keeps recording, and the browser keeps running. A part turned on again shows
what it held, and a pane keeps its place in the saved layout while hidden. Its
right pane tabs and its tile are not shown while it is Off, and the tabs return
when it is turned on again. A page
that is open when its part is turned off stays open until you leave it. Run
doctor on the host banner works whether or not the health check is shown.

Auto shows a part once it has something to show:

- Search, once the host lists a session.
- Work, once the host lists two sessions or while the cut-short list is not empty.
- Plugins, once the window has connected to the host.
- Review, once the open session has changed files.
- Changes, in a session that has a folder.
- Plan, once the open session has a checklist.
- Files, on New Chat or in a session that has a folder.
- Output, once the connection log holds a warning or an error.
- Context use, once the open session has reported it or can be started.
- Check Vera's Health, once the connection to the host has failed.

A part that Auto has shown stays shown until the window closes. Review, Changes,
Plan, Files and Context use follow the open session: what that session has had so
far counts, so they stay while it is open, and another session may show different
ones. New Chat also shows Files under Auto, even before a folder is picked. Other
pages without a session, such as Settings, show none of these parts under Auto.

Some parts have no Auto, because nothing in the window says when they have
something to show. They offer On and Off, and an `auto` in the file for one of
them reads as its default:

- Browser, On by default.
- Session Diagnostics, On by default.
- Reasoning, Off by default; see Showing reasoning.
- For developers: Devices, Tour, Coverage, Model Failures, Configuration Files,
  Standing Nudges, Extensions and Host build. Each is Off in the packaged app
  and On when the window runs from a source checkout.

## Session view

A session page shows that session's conversation, with a composer under it for
your next message. The app watches the session without joining it, so closing
the window leaves the session running unless you choose to stop it. A session that is running keeps
updating as it works. Approvals and questions show as cards under the
conversation; see Approvals and questions.

The conversation is split into turns, one for each message you sent. The first
message is shown as a box across the column; later ones as a bubble on the
right. Under each message:

- While the turn runs, one status line at the end of the conversation says what
  Vera is doing. It changes its words and never its place:
  - `Thinking`, with the turn's clock before it once the turn is two seconds old
    (`12s · Thinking`), until text or a tool call arrives.
  - `12s · 236 tokens` while a reply is being written. The window counts about
    one token for each four characters it has received, reasoning included
    whether or not the reasoning is shown, because the host sends no count until
    the turn ends.
  - A verb, its target and the seconds the call has run, such as `Running git
    status 4s` or `Reading host.ts 1s`, while a tool runs. The line is a button:
    it opens the calls in progress, and opens again to close them.
  - `Retrying on <model>` with `attempt 2 of 5` and the clock while the host
    retries a failed request.
  - `Waiting on you` while an approval or a question is open.

  Three dots and a light sweep across the verb are the only motion. Reduce motion
  stops both. The line leaves when the turn ends.
- A call shows no row of its own while the turn runs. When the turn writes text
  after its calls, the calls become one past-tense line with a chevron, such as
  `Ran 3 commands, read 2 files` or `Searched 2 times, edited a file`, naming
  each kind of call in the order it first ran. Calls that follow one another
  with no text between them make one line, and the line marks how many failed.
  A command that exits with a non-zero code shows a neutral `exit N` on its row
  and the run line instead of counting as failed. The run line shows the first
  three distinct codes, counts repetitions and counts any further distinct codes.
  A denied or skipped call says `Did not run`. The line opens to one dimmed row
  per call: a verb and what it acted on, such as `Read host.ts`. A row with
  output opens to it. A shell call opens to a box holding its
  command, coloured, with a copy button, and its output. A run in which every call
  wrote or edited a file draws no line when the turn's changed-files card names
  those files.
- A tool that returns a link to a page, as `artifact_write` and `artifact_edit`
  do, shows a card under its run: the page's icon, the title the tool gave and a
  chevron. The card shows whether or not the run line is open, and clicking it
  opens that page in a content pane using the page placement rules under Browser. A
  notice without a link shows its text, with any address to one of Vera's pages
  opening the same way. The terminal shows the notice's text and ignores the link.
- While the turn runs, the plan it wrote shows as a checklist under the newest
  text and leaves when the turn ends. It does not open the Plan view.
- New words in the reply being written fade in. Only the newest block of a live
  reply does; finished replies do not.
- Reasoning is hidden. A thought shows nothing during the turn or after it, and
  the status line says only `Thinking`. See Showing reasoning below.
- Replies render Markdown headings, paragraphs, line breaks, nested bullet and
  numbered lists, task lists, blockquotes, thematic breaks, tables, and fenced
  or indented code. Inline formatting includes bold, italic, strikethrough,
  inline code, links and escaped characters. Fenced code has its language and a
  copy button, which copies the plain code. Once a block's closing fence arrives
  (or the reply ends), the block is colored by its language from the theme's
  syntax colors, in the built-in themes and in imported VS Code themes; a block
  whose language Vera does not know stays plain. Links are shown with their
  address on hover and are not opened, except a link to one of Vera's pages, which
  opens inside the window as described under Browser. Bare addresses to Vera
  pages in reply text also open there. Images do not load remote content; they
  appear as inert links labelled with their alt text. Raw HTML is shown as text,
  never rendered.
- Notices from Vera, such as errors, show as a strip in the column.
- The end of each turn has a copy button, a `…` button and the time since its
  last step (`just now`, `5m ago`, `1h ago`). Hovering the time shows the exact
  date and time. The `…` menu has `Quote in Reply`, which puts the reply in the
  composer as a Markdown quote with the caret under it, and `Rewind or Fork…`,
  which opens the same sheet as the session menu. A subagent's conversation in
  the Subagents tab has no `…` button.

Your saved prompts have `Fork from here`, `Rewind to here` and `Edit` actions,
including prompts loaded by scrolling back. Fork opens a new conversation before
that prompt, with its text in the composer; the original conversation is not
changed. Images on that prompt are not copied to the new composer.

Rewind previews how many messages stay and are set aside, then asks for
confirmation. The selected prompt is added to the composer without replacing
an existing draft. Edit opens the prompt in place and shows how many later
messages will be set aside. Save or Enter asks `Rewind and send this edit?`,
then rewinds and sends the edited text; Shift+Enter adds a line in the editor,
and Cancel or Escape leaves the conversation unchanged. Checking `Don't show
again` in that confirmation sends later edits without asking; the choice is
kept in the window's local storage under `vera.edit-confirm`, and removing
that key in developer tools turns the confirmation back on. If the
conversation changes before Save, the editor checks again and shows the new
count before another Save. You can type while the preview is loading. If it
fails, the editor keeps your text and offers `Retry preview`; a failed rewind
preview shows a notice.
Rewind and Edit do not roll back files, and are unavailable for prompts with
images. All three actions wait while a turn, queued prompt or request is pending.
If an edited message cannot be confirmed as sent after rewinding, its text is
added to that session's composer with a notice. This recovery is kept in memory
and does not survive an app restart.

The page stays at the bottom as new steps arrive unless you have scrolled up.
It opens with the newest page of history; `Show earlier messages` at the top
loads the page before it. The page keeps at most 2,000 steps loaded. Past that,
the button is replaced by a line saying earlier messages are past what the view
keeps loaded.

A reply that is still being written updates about four times a second, and about once a second while the window is hidden, minimized or not focused. It catches up as soon as the window is back.

When the host is not running, the page says so. When the host closes the
session, or the connection drops, the page keeps what it showed and adds a
strip with the reason and `Start session`. The composer is off while the
session is not running. `Start session` attaches again, which resumes the
session on the host without sending a message; the conversation, the composer
and the right pane's views load without another click. A session the host
cannot find gets the reason and no button.

### Showing reasoning

The window hides reasoning by default. Settings > Show > Reasoning turns it on,
and the choice applies at once. A `showReasoning` value of `true` in the flags
file reads as On, and `false`, a missing value or `auto` as Off.

With Reasoning on, each thought shows as `Thought` and its length in seconds,
and opens to show its text. A thought still being written shows three dots and
its latest line. The status line still says only `Thinking`, with the clock.

With Reasoning off, the window asks the host for a character count of the
reasoning instead of its text, and draws nothing of it. The count is added to
the token estimate in the status line, so the number is the same with
Reasoning on or off. The window keeps no text of a thought still being written.
Thoughts the host has finished, and the history it sends when a session opens,
still carry their text; the window holds them and does not draw them.

Changing Reasoning attaches an open session again, so the host sends what the
new choice asks for. The session loads again from its latest page: earlier
pages loaded by scrolling up are unloaded, and a turn in progress is replayed
by the host. A message sent in the moment the session attaches again
is not delivered, as with any attach. A session opened after the change attaches
with the new choice.

## Composer

### Add a right pane to context

Choose `Add to context` in the header of the center or right pane to add the active tab to the
main conversation's composer, or to New Chat when no main conversation is open.
Your draft stays in place and nothing is sent until you send it. The button is
shown only when a visible view in the active tab can provide context, and is
disabled while it collects that context.

An open file is added as a file attachment; save unsaved edits first. Browser
adds the current URL, not the page contents. An open artifact adds its identity
and a snapshot of its markdown. Other supported panes add labeled snapshots of
what they show. A Chat or subagent conversation adds the newest loaded messages
that fit, without cutting a message; it does not load earlier history.

Text snapshots appear as removable chips and are kept in memory while the
composer is open, not across a window restart. They share the eight-attachment
limit with files and images. Each text
item is limited to 64 KiB, and text items together to 256 KiB. If an item is too
large, Vera reports it instead of adding it. On New Chat, remove attached text
context before running an extension slash command, so the context cannot change
the command's arguments.

### Writing and sending

The composer is a box for your message with a round `+` button and the send
button, and a quiet row below it. The row shows where the session runs at the
left: `This Mac`, the folder by its last path segment, and the folder's git
branch when it has one. The model and effort controls are at its right. A chat
shows `Chat` in place of the folder and no branch. The folder control opens a
menu with `Add folder…` (see [Linked folders](#linked-folders)); on a chat it
also has `Move to folder…`, which moves the chat into a folder. When the session
has linked folders, the control counts them, as in `vera +1`. Hovering it shows
the full value. The branch is read from the folder's `.git` without
running git; a detached checkout shows the short commit id. While the approval
mode is `Full access`, a `Full access` button in the row says so and opens the
mode menu.

The `+` button opens a menu:

- `Add files or photos` opens the file picker; `⌘U` on macOS and `Ctrl+U`
  elsewhere do the same.
- `Add folder` links more folders.
- `Slash commands` starts a command in the box.
- `Plugins` opens a list with a search field, a switch for each plugin, the
  skills (in a session only), and `Manage plugins`, which opens the Plugins page. A switch turns a
  plugin on or off for every chat. Vera reconnects once running chats finish.
- `Permission mode` shows the current mode and opens the list of modes.

On New Chat or in a session, begin a message with the exact prefix `@all ` to
send its text as Work's Message all. The prefix is removed, and the composer
shows the recipient count once it loads and refreshes it as session rows change.
On New Chat, this does not create a chat or leave the page. Broadcasts need text
and cannot include staged files, images, page captures, pane context items or
review comments; the composer keeps the draft and asks you to remove them first.
See Work above for recipients, delivery and results.

In a session:

- Enter sends the message and Shift+Enter adds a line. The box is disabled
  until the session is attached. A session that takes more than half a second
  to open says `Opening the session` in the placeholder and the transcript; a
  quicker one shows neither. The placeholder says `Not connected to this
  session` when the watch has ended.
- While a turn runs, a message you send waits in the queue instead, and the
  placeholder says `Queue a message for when this turn ends`. A strip above the
  composer shows how many messages are queued and the first one, with a button
  that releases the oldest.
- With the box empty: Escape releases the oldest queued message, Enter releases
  all of them, and Up takes the newest one back out of the queue into the box
  to edit. Releasing a message ends the running turn so the message goes next.
- With no held message, Up in an empty box recalls the newest prompt sent in the
  loaded part of the conversation. Up and Down step through those prompts until
  you edit one; Down past the newest restores the draft. Earlier prompts become
  available when you load earlier messages.
- With the box empty and a turn running, the send button becomes a stop button,
  and Enter with nothing queued stops the turn too.
- Escape stops a running turn from the composer or transcript. An open card,
  menu, popover or dialog keeps its own Escape action.
- When the host refuses a message, the box gets its text back if you have not
  typed since, and a line above the box says why.
- When the session's folder no longer exists, the folder chip turns to the
  warning colour, keeps the folder's name and shows `Folder missing` when you
  hover it, and a line above the box reads `The folder <path> no longer exists.`
  with the full path. The window checks when the session opens and each time the
  window is shown or focused again, not on a timer. The warning goes away once
  the folder is back. Chats are not checked, since the host recreates their
  folder. A `Move to folder…` button beside the line moves the session to
  another folder.

### Linked folders

A session can work in more folders than the one it started in. `Add folder` in
the `+` menu, `Add folder…` in the folder control's menu, or the `+` under
Folders in the Context window tab opens the system folder picker, which can pick
several folders. Each is added or refused on its own.

On New Chat, choose a folder first; `Add folder` is disabled until then. The
picked folders are counted beside the folder's name, can be removed from its
menu, and are added before the first message is sent, so the first turn can use
them. If one is refused, the message is not sent: it goes back into the box with
the reason. The Folders section lists each
linked folder with its name, `This computer` and a `Remove` button, which asks
before it removes. Removing a folder leaves its files in place.

A linked folder works like the session's own folder: the file tools and shell
commands can read and write there, and the [sandbox](sandbox.md) allows writes.
Deny and ask rules and the checks on `.git` still apply, and Vera refuses a shell
command that would recursively delete a linked folder or a folder above it. If a
linked folder is replaced by a symlink, it stays listed and gives no access;
remove it and add it again. You can add a folder
while a turn is running; it applies from the next tool call, and the next
message to the model says which folder was added or removed. Linked folders
stay after a resume or a restart, and subagents started afterwards get them.
A folder added this way brings no instructions or settings of its own.

A session can have 16. The host refuses the whole disk, your home folder, a
folder that holds your home folder, and a folder that holds Vera's home or sits
inside it, and the window says why. Only you can add or remove folders: no tool,
skill or extension can.

`Move to folder…`, from a chat's chip or from the missing-folder line, opens the
system folder picker. Cancelling the picker changes nothing. Once you pick a
folder the host moves the session there. For a chat the host moves the files in
the chat's own folder into the picked folder. The window then opens the same
session again, with its chip showing the new folder and its branch, and the
sidebar row moves from `Chats` to that folder's group on the next listing. The
box keeps what you had typed. If the host refuses, a line above the box says
why: a file in the picked folder has the same name as one of the chat's files
(nothing is moved), Vera is still working in the conversation, the folder can't
be used, the conversation no longer exists, or the move failed. When the host had
already closed the session for the move, the window opens the same session
again after a refusal, so the box is connected once more. The terminal has
no command for this move.

On New Chat the folder chip is a menu: the folders of your eight most recent
sessions, newest first, then `Open folder…`, which opens the system folder
picker. The menu leaves out chats and folders that no longer exist; the window
asks the shell which of up to 64 candidate folders are still directories each
time New Chat opens. The chip says `No folder` until you pick one, and New chat
here on a folder page or a workspace row starts with that folder picked. Returning
to a New Chat page through Back or Forward restores the folder picked on that
page while the window remains open.
Sending an ordinary message with no folder starts a chat: a session with no outside working
folder, whose files the host keeps in a folder of its own under the home.
Sending an ordinary message with a folder creates a session there. Either way the session
starts with the host's default settings, the approval mode, agent, model and
effort chosen on the bar's pills, opens its page, and sends the message as soon
as the page is attached and, when another agent was picked, the session has
switched to it. The page title is the first line of the message until the session is
named. When the host cannot start the session, a line in the error colour above
the box says so, and the text you typed stays in the box.

Files and images:

- `Add files or photos` in the `+` menu opens the system file picker. A message can carry files and the session can gain folders in either order. You can also drop files on the
  composer or transcript, paste files, or paste a line of absolute paths. While
  files are dragged over the transcript, it shows a drop target. A pasted
  non-image file needs a path on disk.
- A message can hold up to eight files, images and pane context items together;
  each file is at most 20 MB. A file over a limit
  is refused and the other selected files stay in the composer. Each file has
  a removable chip; removing it does not change the original.
- When you send, a chat copies each non-image file into its own folder. A name
  already in use gets a number before its extension. The copy stays with the
  chat. In a folder session, files and folders remain where they are: paths
  inside the folder are relative and paths outside it are absolute. A chat
  refuses folders. Reading an outside path follows the usual approval rules.
- The message names the attached files and their paths. Vera's read tool reads
  UTF-8 text; binary files, including local PDFs, need another way to inspect
  their contents. An image still goes to the model as an image.
- A pasted image that is not a file yet is written to
  `machine/desktop/pasted-images` under the home, up to 20 MB, and files there
  are deleted after an hour, the next time an image is pasted.
- Each image shows as a chip, `Image 1`, `Image 2` and so on, with an `x` that
  removes it. The host copies each image
  into the session; while it does, the chip says `attaching` and the message
  cannot be sent. An image the host refuses is removed, and a line above the box
  names it and gives the reason.
- A message needs text or an image. Other files cannot be sent alone.
- Comments added to selected patch lines appear as removable composer chips.
  They are sent with the message as text containing the file path, side, line or
  range, selected code and note.
- On New Chat the images are attached once the new session is open, and the
  message is sent when they are all attached. If one is refused, the message
  stays in the box. Sent images appear as thumbnails with the message,
  including in reopened conversations.
- Click a thumbnail on a chip or a sent message to see the image over the whole
  window. Left and Right step through the sent images of the loaded
  conversation, then the images still in the box. Click or Escape closes it,
  and neither key reaches the session while it is open.
- A sent image shows its number instead of a thumbnail when the host cannot
  return it. On New Chat, an image chosen with the file picker or pasted as a
  path has no thumbnail until it is sent.

Slash commands:

- Typing `/` as the first character of the box opens a menu above the composer.
  It lists the commands in three groups, `Built in`, `Extensions` and `Skills`,
  each with its arguments and a line of description. Typing more narrows the
  list to the names that start with what you typed. Up and Down move, Enter runs
  the highlighted command, Tab completes its name and a space so you can type
  arguments, and Escape closes the menu until you type again. A click runs a
  row. The menu closes by itself once a space is typed.
- Enter on a whole line such as `/rename Crow's nest audit` runs that command
  with its arguments. A name that is not exact runs when it is the start of
  exactly one command in the first group that has a match. A name that matches
  nothing keeps your text in the box and says `Unknown command: /name`, with
  `Did you mean` and up to three names that start the same way, or the closest
  spelling. A line that starts with a path, such as `/tmp/roost.txt`, is an
  ordinary message.
- The built-in commands are the terminal's. Those that open something in the
  window run the same command as the palette: `/settings`, `/work`, `/search`,
  `/back`, `/sidebar`, `/palette`, `/themes`, `/diagnostics`, `/extensions`,
  `/doctor`, `/configure`, `/nudges`, `/failure-report`, `/resume` (Go to
  Session), `/clear` and its alias `/new` (New Chat), and `/models` (the Models
  browser). `/rewind` and `/fork` open the Rewind or Fork sheet, `/compact`
  compacts the conversation as `Compact` in the session menu does, and
  `/subagents` shows the Subagents tab.
- `/model`, `/effort` and `/permissions` drive the composer's model, effort and permission controls. With no
  argument each opens its menu. `/model scout` runs the one available
  model that `scout` names and otherwise opens the model menu already searching
  for it. `/effort high` sets that level and `/effort default` returns to the
  model's default; an unknown level lists the levels. `/permissions ask` sets the
  approval mode to `ask`, `auto`, `readonly`, `full_access` or a custom mode, and
  an unknown mode lists them. Inside a session it changes the default mode, as in
  the terminal; on New Chat it sets the mode for the session about to start.
  `/agent` opens Choose Agent, and `/agent crow` switches the session to the
  agent `crow`; on New Chat it picks `crow` for the session about to start.
- `/rename`, `/clone`, `/close` and `/parent` are also in the command palette as
  Rename Session, Clone Session, Close Session and Go to Parent Session.
  `/rename Crow's nest audit` renames the open session and shows a notice in the
  window's corner; `/rename` alone opens a sheet with the current name. `/clone`
  starts a new session holding a copy of the whole conversation and opens it.
  `/close` stops the session and keeps its file, then opens New Chat. When
  background commands are running, `/close` and Close Session in the palette
  ask for confirmation, just like Close Session in the sidebar. `/parent`
  opens the session that started this one and says so when there is none. These
  four need a session; on New Chat they say `/name needs an open session`.
- Skills appear as `/<skill-name>`, one row for each skill the session can run.
  Running `/scout-the-field the north corn` invokes the skill with `the north
  corn` as its arguments. If the turn is running the skill waits for it to end
  and a notice says so. When the host refuses the skill, the notice gives its
  reason and your line goes back into the box.
- Extension commands appear as their own names under `Extensions`. They run
  while the session is idle, and the notice shows the command's answer. While a
  turn runs they say `Extension commands are available when the agent is idle`
  and your line goes back into the box. A skill or extension command named like
  a built-in is left out of the menu.
- `/usage` opens the Usage page in the right pane.
- The terminal commands `/animations`, `/import`, `/extension` and
  `/reload-extensions` are listed with a muted `Not implemented yet`. Running one
  shows `/name: Not implemented yet` under the box and sends nothing.
- On New Chat the menu lists built-in commands and the host's available
  extension commands. Running an extension command starts a conversation and
  shows its result there. An unknown command stays on New Chat and can suggest
  built-in and extension commands. Skills are read from a session.
- The menu is drawn above the box, outside the bar, and stays inside the window
  however narrow it is.

## Approvals and questions

When the session asks before running a tool, a card appears under the
conversation. Its title asks what the call does, such as `Save plunder.md in
charts?` or `Read the-map.md?`. When Vera cannot tell what a shell command
does, the title names the program, as in `Run curl?`, or asks `Run this
command?`. The question sits on its own line, larger than the card's text.
While a card is unanswered the status line at the end of the conversation says
`Waiting on you`. The card's choices, numbered from 1 in the order shown:

- `Allow once` runs this call only.
- `Allow for this chat` runs this call and allows calls like it for the rest of
  the session. It appears only when Vera can propose a grant to remember.
- `Always allow` runs it and allows calls like it in every session. It appears
  only when Vera can propose a grant to save.
- `Allow, and switch to Approve for me` runs it and switches the session to
  Approve for me. It appears in ask only, when Approve for me is available, and
  never on a subagent's call, an ask from `permission_rules`, a classifier
  denial that asks, or a card in a Chat tab.
- `Don't allow` (Escape or the `✕`) refuses it; the turn goes on without it.
- The field below the answers takes a line of text. Enter refuses the call and
  passes what you typed to Vera, so it can try another way.

An answer that is left out leaves no gap in the numbers.

A shell command shows under the question, always visible, with the workspace
written as `.` and the full command on hover. A tool other than a shell keeps
`Show details`, closed at first, holding its inputs; the folder a file call
lands in is there too, as `In <folder>`. It starts open when the card keeps its
own title instead of a question, or for a script that shows in full. The
classifier's risk and any warning stay above the answers.

A card warns `Deleted files don't go to the Trash.` when the call includes a
delete action, and `This is outside the repo folder.` when it includes a
write outside the workspace. A delete outside the workspace alone gets only
the first warning; both appear only when separate actions include a delete and
an outside write.

The grant answers appear only when Vera can propose one; a subagent's request
offers only `Allow once` and `Don't allow`, and no field. An ask from
`permission_rules` offers the same two answers and keeps the field, since no
grant can lift it. A classifier denial that asks offers the same two answers
and no field. A helper's card says `Helper · <task>` above the question
when the request names a task, or `Helper` when it names none, and does not
show a subagent id.

A question from Vera shows its choices, numbered, in the same card. A number
key or a click picks one. When the question takes a typed answer, a box under
the choices sends what you write with `Answer` or Enter, and a note box sends a
note with the choice. The `✕` or Escape skips the question.

Up and Down move between a card's choices and its typed answer.

A setup request says what is needed and has `Dismiss` (Escape), which tells
Vera the setup cannot be done from this window. A provider setup request also
offers `Connect provider`: complete the provider and model steps to answer it.
A subagent model setup request offers `Open model defaults`; changing the
Subagents list or parent-model switch continues the waiting launch, which may
ask for confirmation of a replacement model. Finish other setup requests
from the terminal.

The keys answer the first card without an answer. They work when the composer
is empty or not focused, and not while you type in a field or hold Cmd, Ctrl or
Alt. While a card waits, Escape answers it instead of releasing a queued
message.

An answered approval does not stay in the conversation. An allowed one leaves
nothing, since the call it allowed shows in the turn's work. A denied one leaves
one muted line, such as `Denied: Run rm -rf the-plank`. Answered approvals clear
when your next turn starts. Settings > Appearance > Past approvals, off by
default, keeps the full answered card instead, with `Allowed once`, `Allowed
for this chat`, `Always allowed`, `Allowed, now in Approve for me` or `Not
allowed` in place of the buttons, for up to ten answers. An answered question
or setup card stays until Vera closes it.

`Permission mode` in the composer's `+` menu shows the session's mode and opens
a list:

- The modes: `Ask for approval`, `Approve for me` (a reviewer clears the safe
  calls and asks you about the rest) and `Read only`, then any mode defined in
  the home. `Full access` is listed too once Settings > Approvals offers it, and
  always for a session already in it. Picking one changes this session. A change
  made while a turn runs applies from that turn's next tool call.
- `Make this the default for new sessions` saves the session's mode as the
  home's default. It is left out for a session in `Full access` while Full
  access is not offered.
- `This session allows` lists what `Allow for this chat` has allowed, and
  `Every session allows` lists what `Always allow` has allowed, each with an
  `x` that removes it.

When Vera refuses a change, the list and a line above the box say so. On New
Chat the row shows
the home's current default approval mode, and `Use the default` returns to it.
Picking another mode applies to the session about to start, not the saved default.
The default can show as loading or unavailable until the host reports it.

Settings > Approvals has the `Offer Full access` switch, off at first. Turning
it on asks you to confirm, then lists `Full access` in both mode lists and
lets `/permissions full_access` choose it; while it is off, `/permissions`
says to turn it on first. Turning it off does not ask. The switch is kept in the
window's storage under the home. The page shows the home's default approval mode
even without an open session, and says where to change it. Standing permissions
are listed and removed through a session's `Permission mode` list.

## Chat tabs

A Chat tab shows one session's conversation in the right pane: the transcript,
the approval and question cards and a composer of its own, the same ones the
main area uses, except that its approval cards do not offer `Allow, and switch
to Approve for me`. It needs no session open in the main area and works on New
Chat.
Each tab holds one conversation. A Help tab is titled with the chat's name, and `Help` until it has one.

Help opens a new Chat tab on a new chat that runs as the help agent. The sidebar's
Help button, the Help tile, the launcher's Help row, `New Help Chat` in the Help
menu and the command palette each open one, and each press opens another tab. If
the right pane is closed it opens. The switch to the help agent is sent as soon
as the chat is attached, and the composer says `Switching agent` and does not
send until the host answers, so a message typed early reaches the help agent and
never the default one. When the host refuses the switch, the tab says `Help did
not start.` with the reason and the chat stays on its first agent. When the host
cannot start the chat, a notice gives the host's reason, or says `Vera could not
start a Help chat.`
Help chats are durable sessions: closing the tab leaves the session in the
sessions list, and it can be opened from there as any other. When the help agent
asks to show a dialog, a Settings section or a page, the window opens it.

`/btw` in a session's composer opens that session's sidekick in a Chat tab, the
same readonly side conversation the terminal's `/btw` opens. The sidekick is
branched from the session by the host with the same options the terminal uses,
and it sees the conversation so far.

- `/btw <question>` opens the sidekick, or shows the tab it already has, and
  sends the question there. Nothing is added to the main conversation.
- `/btw` alone opens or shows the tab and sends nothing.
- `/btw close` asks to close the tab.
- A second `/btw <question>` on a session that has a sidekick brings it up to
  date with the main conversation first, and sends in the same tab. While the
  main conversation is running, the notice says `BTW context can sync only
  between turns` and the sidekick answers from what it had.
- Each session has its own sidekick, with its own tab.
- `/btw` shows in the slash menu of a session in the main area only while the
  included extension `vera.btw` is on. Listing `vera.btw` in
  `disabled_included_extensions` of `config.json` removes it, and a typed `/btw`
  is then an unknown command. It is not offered in a Chat tab or on New Chat.
- When the sidekick cannot be opened or brought up to date, a notice gives the
  reason and the line returns to the box.

A sidekick lasts as long as its tab, including while the right pane is hidden
and across restarts. Closing the tab, by any route, first asks `End this BTW
chat?`. `Cancel`, which has focus, keeps the tab and the chat; `End BTW chat`
moves the transcript to the Trash, and the next `/btw` opens a new one. Vera also deletes a sidekick that no window has held
for 10 minutes, and its tab is then removed. The terminal catches the sidekick up
on every message to the main conversation, and the desktop does so only when
`/btw` sends a question. A sidekick tab is titled `Btw`.

Chat tabs have no shared count limit. If all sidekick slots are in use, `/btw`
asks for a side chat to be closed before opening another, and returns the line to
the composer. A conversation moved into a Chat tab returns after a restart. A Help tab returns
once the host has confirmed the switch to the help agent; a Help tab whose switch
has not been confirmed is not saved. A tab whose chat is gone says
`This tab holds no chat. Open one from Help or with /btw.`

`/pair` stays in the terminal. The desktop has no peer pane.

The slash menu asks which included extensions are on by reading `config.json`
in a separate process, named Vera Model Assignments, that starts for the
request and stops once it answers. It is read when a `/` is typed in the box of a
session in the main area, and the answer is kept for 30 seconds. Nothing runs at
launch or while the box holds no slash. If `config.json` cannot be read, `/btw` is
treated as off until a later read works.

## Models

The model pill at the right of the row below the composer shows the model the session
runs; on New Chat, the model the new session will start with. The pill, its
menu, the effort popover and the Models browser drop the vendor prefix a
provider puts on a model's name, so OpenRouter's "OpenAI: GPT-5.6 Luna" reads
"GPT-5.6 Luna"; a name you gave the model shows as you wrote it. When another
connected provider offers a model with the same name, the pill adds the
provider's name in muted text after the model's. The tooltip
has the full name and the provider. It opens a menu:

- `Recent` comes first, holding up to four models: those used in recent
  sessions in this home, then the current model, then your favorites,
  deduplicated. Keys 1 to 4 pick whichever rows it holds.
- `Recommended` shows curated picks offered by connected providers, leaving
  out any pick Recent already shows, so no model appears in both. Its count
  is the number it lists, and the group is hidden when every pick is already
  in Recent. A pick can carry a role such as `Everyday`, which appears in the
  row's tooltip. Its heading has no logo or tile. The group starts open and
  folds when its heading is clicked.
- `Providers` lists connected providers as collapsible groups. Each heading has
  the provider's name, then its model count as muted text right after the name.
  A chevron sits at the right edge, pointing right when the group is closed and
  down when it is open, at the same x as the footer rows' chevrons. The count is
  never set in the rows' number-hint column. The current model's provider
  starts open and the others start closed. A group shows its first five models,
  then `Show all N in Settings ›`, where N is the number Settings shows for
  that provider, which opens Settings > Models filtered to that provider. A
  heading has no refresh control; refresh a provider from Settings > Models or
  its row menu in Settings > Providers.
- A divider line separates Recent from Recommended and Recommended from
  Providers, so the three blocks read as separate.
- Every row is one 36-pixel line and ends with the same slots: the
  current-model check, the number hint, and a star. Recent, Recommended,
  `Favorites` and search results show the provider as muted text after the
  model name; a provider group's rows leave it out because the heading names
  the provider. The name gives way first when the row is tight. A favorite shows
  a filled star, and every other row shows the outline star on hover. Select
  the star to add or remove the favorite without leaving the picker. The
  current model has a check, shown once at the model's first appearance in the
  menu, so a model that is also in Recent is not checked again below.
- The search box sits at the bottom with `All` and `Favorites` tabs. It
  searches the whole catalog, including models the catalog normally hides, and
  shows flat results under a `Search results` label with no fold control. Each
  result shows its provider after the name. `Favorites` lists your saved
  models; a favorite its provider no longer offers is left out unless it is the
  running model.
- Above the search box is `More models ›`, which opens Settings > Models.
  While Discover is on in Settings > Show, `Discover models ›` sits beside it
  and opens the Discover pane. Each row's tooltip names its destination.

Up and Down move through the list, and Enter picks a model. Keys 1 to 4 pick a
Recent row while the search is empty, wherever focus is in the window. A running
model its provider no longer offers stays in Recent, and its number says why
instead of picking it.

Picking a model in a session switches it and makes it the default for new
sessions. A switch made while a turn runs applies from that turn's next model
request; a reply already streaming finishes on the model it started with. When
Vera refuses the switch, the pill says so. On New Chat the pick applies to the
new session only; if Vera cannot start the session on it, the message stays in
the box with a line saying why.

The effort pill next to it shows the effort level and is hidden when the model
has only one. It opens a small popover with the current level's name at the
top, the model's name under it, and a track with a stop for each level the model
offers, running from least to most effort. The knob sits on the current level
and the track is filled up to it. Click a stop or drag the knob to change the
effort, or use Left and Right, Home and End; the pill follows as it moves.
Escape closes the popover. Hovering the track shows the level's description. A
model that supports a fast mode shows an `Options` area above the track with a
`Fast` switch that asks for a quicker answer.
The reset button at the top right goes back to the model's default level; it is
dimmed while the model already runs that level and left out when the model
lists no default. The picker opens above the pill using the
room there up to about 70% of the window height, or below when there is more
room below, and never covers the pill; the list scrolls above the search and
the footer.

When the row below the composer is too narrow, the effort pill hides, so the
model's name keeps its room. It comes back when the composer widens.

Settings > Models has four tabs, in this order: `All models`, `Favorites`,
`Defaults` and `Help`.

- `All models` and `Favorites` list models with their context size, image support and a star.
  A star changed here updates any model picker already open, and a star changed
  in a picker updates this list. The title row has `Models` on the left and
  `+ Add provider` on the right. Under the tabs, one controls row holds the
  search box, a compact provider select that reads `Any provider` until one is
  picked, a `Refresh all` button, and a `Hide not offered` checkbox; it wraps
  only when the section is narrow. Search, the provider select and `Hide not
  offered` narrow the list. `Refresh all` refreshes every enabled refreshable
  provider and is hidden when none can be refreshed. A selected model's
  details include `Refresh provider`, which refreshes only that model's
  provider; its title names the provider, and it is hidden when that provider
  cannot be refreshed or is off, while staying available on a model marked not
  offered now. Both buttons are disabled while the Models page runs a refresh.
  A status line directly under the controls row names the provider being
  refreshed; when the details are a popover, the message shows inside the
  panel instead. When the refresh finishes, it says `Models refreshed. 9
  models.`; a failure shows in the error style, with `Refresh failed.` and the
  provider's reason, and a mixed `Refresh all` run names what refreshed too, as
  `Refreshed 3 providers. failprov: <reason>`. Each refreshed provider reloads
  the list. Select a row to see its details, add or remove it from favorites,
  refresh its provider, or use `Probe it` to send a short test request. `Use in chat`, double-clicking a row
  or pressing Enter returns to the current chat and switches its model.
  Without a current chat, `Use in chat` opens New Chat with that model
  selected. `Use in chat` also sits at the end of the name row, so it never
  covers the name. The footer counts every listed model and names the ones no
  connected provider offers, such as `404 models, 3 not offered now`; the model
  pickers still leave those out. A section at least about 820 pixels wide keeps
  the details beside the list in a 300-pixel panel, 320 or 360 when there is
  room, and the list fills the height. Below that the details hide and the list
  keeps the full width; selecting a row opens the details as a popover over the
  list, closed with its close control. Columns drop by the list's own width,
  Images first and then Context. A model no provider offers shows a known name
  from the curated list, your favorites or the last catalog that listed it.
  When only the id is known, Vera names known makes in their own casing, such
  as `MiMo V2.5 Pro`, and otherwise uses the id. `+ Add provider` stays whole,
  with no horizontal scrolling.
- `Defaults` assigns the models background work runs on; the conversation
  model stays as it is. Each row opens a picker with your favorites first,
  then other connected models, and the effort levels of the highlighted model
  on a line under its name (Left and Right change the effort). The picker
  stays inside Settings and opens above its button when there is more room
  there. The classifier has a failsafe row once it is set. The classifier and
  compaction use the session model while they are not set. Subagents list their models in the order
  Vera tries them, with buttons to try one earlier or later or remove it, and
  a switch for falling back to the spawning session's model, on by default.
  **Assign one model to all** gives every default the same model. A model you assign that
  is not a favorite becomes one. The window writes `config.json` in the home
  with the same rules as Assign model defaults in the terminal, so it works
  the same whichever folder the app was started from. Each read and each
  change runs in a separate process that starts for the request and stops
  once it answers. If `config.json` stops loading, the tab keeps the last
  settings that loaded, says so, and refuses changes until the file is fixed.
- `Help` explains the marks. While Discover is on, model details link to Discover for comparisons.

A section at least about 820 pixels wide fills the available height with the
list beside the details. Below that the list fills the height and the details
open as a popover over it.

Discover compares models in posts with a cost or time chart. Its included feed
is an example, not measured results; an extension feed URL can provide posts.
The page shows its post title, three picks of equal height, and a chart with
labelled axes and points. A point with a ring is the selected pick, a hollow
point is not on your providers. The
`Cost` and `Time` segments switch the x axis, the price axis is logarithmic,
and the caption names the index. The selected pick's detail shows the score,
cost and time, a note, and a link that opens the post externally. `Earlier
posts` switches to another post in the feed. The page selects the first pick
when it loads and keeps that selection when Vera sends its model list.

The strip under the page starts as a slim bar with the selected model's name,
its availability and `Add to chat`. The availability follows the page you are
on: `In this chat`, `In New Chat`, `Via <provider>`, or `No chat open`. Selecting a model expands it to the full
strip; `Hide` or `Not now` collapses it again, and the bar returns to the slim
form when another post loads. At a window 800 pixels tall the collapsed bar
leaves the post's detail and `Earlier posts` readable. The full strip says
whether the selected model is available from a connected provider. `Add to chat` names the
provider, offers a provider choice when the model is on more than one connected
provider, asks for confirmation and changes only the open chat, not the default
for new chats. On New Chat it sets that page's model, which the new session
starts with, and writes no config; on Settings or any page without a chat it is
disabled and says `Open a chat to add this model.` The toast names the model now
in use and `Undo` restores the previous model when it is still available. A
model that is not on your providers offers `Connect`, which opens setup for its
provider.

Vera gives the page the models available on this device and their providers.
The page marks which of them you have and offers `Only models I have`, which
filters the pick cards and the comparison, and moves the selection to a model
you have. Each pick card says `You have this via <provider>` when a provider
offers it and `Not on your providers yet` otherwise. Nothing is sent to the
Vera server. The page's content security policy allows no outbound
request of its own; the server loads the feed before it serves the page.
Settings > Show controls its sidebar entry.

Settings > Providers lists connected providers under `Connected` and the rest
under `Add a provider`, with `Show all →` on each section. A row has the
provider's logo in a 36-pixel tile (its first letter when Vera has no logo for it), its name and a muted line with its kind, model count, whether
this chat uses it, and `Off` when it is switched off. A switch on the right
turns the provider off or on; turning it off keeps its setup but stops new use,
and a session already running on its models finishes. The `⋯` menu offers
`Refresh models` when Vera can refresh that provider's model list, then `Edit
key` and `Forget`; a provider whose models ship with Vera leaves `Refresh
models` out. `Forget` asks first, then removes the provider's saved connection
and what Vera learned about its models. A refresh shows `Refreshing models…` in
the row, then `Models refreshed. 9 models.` or the host's failure in the error
style. `A refresh is already running.` clears from the row when that refresh
ends. The add list uses full-width rows with `+ Connect`, then `and N more` when some
are hidden.
Select an available provider or `Custom provider` to connect with a key or
browser sign-in. On first run, choose a model and select `Check and use` to
send it one test request and make it the default. Opened later, the key step
has already checked the key, so `Use this model` makes the chosen model the
default without a test request. Escape and the back arrow return to the previous setup screen,
or close setup from the provider list. The same window opens on first run when
no provider is connected, or when only shipped local providers are connected and
none is the home's default or has a kept model. It also opens from the Models
browser. On first run, a successful check makes the chosen model the default
and assigns no other model. Outrider guided setup remains in the terminal.
Fallback after failures is not available from the window.

## Session tools

While background shell commands are running in resident conversations, including
subagents, the title bar shows an indicator with their number and how long the
oldest has run. It shows `?` when nothing is counted as running and a host or
session process cannot answer. Nothing is drawn when nothing runs. The indicator
opens the Background tasks panel, and so does `Show Background Tasks` in the
command palette, even when no session is open.

The panel has a `Running` and a `Finished` section, and a click on a heading
closes or opens it. Each command has a card with the command text, its kind and
the time. The kind is `Test`, `Build`, `Server` or `Shell`, read from the command
text, and a command the window does not recognize is `Shell`. A finished card
says `Completed`, `Stopped` or `Failed`, with the exit code when it failed. A
command stopped through Vera is `Stopped`. A card says `Finished` when no exit
code was reported, and `Exit unknown` when the exit could not be observed.

The round button on a running card stops the command. A click on a card shows its
output, with `Copy output`, `Open its session` and the folder the command's
conversation works in. The output of a running command follows new lines until
you scroll up.

The panel reads 50 commands at a time. `Load more` adds the next ones. Running
commands are ordered oldest first and finished commands newest first, among those
loaded.

`Clear finished` hides finished commands in this window, without deleting them
from the conversation's process tool. The choice lasts until the window reloads.
Finished commands remain available for at most ten minutes and can leave sooner
when their conversation closes or its retained command limit is reached.

If a host or session process cannot answer, the count or list can be incomplete
and the panel says so. A command that has expired or whose conversation has
closed no longer has output to show. If a stop cannot be confirmed, the card says
so; check the command before trying again. While the window is not connected, or
on an older host without this feature, no indicator is drawn and the panel
opened by command shows an error in place of the list.

While a session is open, the title bar also holds its tools: a subagents pill
when work is running, the context pill and the session menu.

The context pill shows how full the context window is, as a percent when the
model's window is known and as a token count otherwise. Before the first
measurement it shows a dash, except while a session is opening, when the label
is blank. Under Auto the pill is not drawn until the session has reported its
context use, or while the session is stopped; Context use On draws it always
and Off never. It opens a popover with the total, whether it was
measured or estimated, a bar split by context category, a legend with each
category's token count, anything else the total holds (`Other`), free space and
compaction reserve, a mark for the automatic compaction check, and the token
count at that mark. The window says when an older host can provide only a
partial breakdown. A full-width `Open context view` row closes the popover and
opens the detailed Context window tab. The popover has no compact action and no
lists; `Compact` stays in the Context window tab, the session menu and as `/compact`,
and a stopped session keeps the `Start session` strip under its conversation.
Before the first measurement the popover says `No measurement yet.` and keeps
the `Open context view` row.

The list button after the context pill opens the session overview. It shows
Changes, Subagents and Sources, and hides a section with nothing to show.
Changes lists one row per repository the session's recorded edits touched, as
`repository · branch` with the added and removed line totals of the same branch
comparison the Changes tab shows. The rows are read from the session's current
transcript when the overview opens. It finds a repository by checking the
session folder and the folder containing each edited file, at most 24
repositories and 96 folders each time the overview opens; a repository whose
comparison branch has no merge base has no row. Up to four repositories show;
`View all` opens the session's Changes tab. A repository row opens a
`Changes · repository` tab for that repository without changing the session
folder. A hidden Changes view is shown first; while Changes is docked outside
the content area the row does nothing, and when its pane is full it says to
close a tab. Subagents counts the direct children and opens the Subagents view.
Sources lists the images sent in the session, newest first, three at a time,
with a note when more exist; `View all` pages the host's list eight at a time,
and `+` opens the composer's image picker so the files join its draft, and is
disabled when the composer is not ready. Both lists are read from the current
transcript when the overview opens or a page is requested. A rewind or
compaction is reflected the next time they are read, and a restarted host
returns the same lists.

The Context window tab shows the machine, session folder or Chat, and git branch as
read-only environment information, then Folders, the session's
[linked folders](#linked-folders). Above the bar it shows `NN% used` and the
used and window token counts. It shows context usage by category, with Skills
as its own category after Instructions, free space until the
automatic-compaction check, and the unused reserve beyond that point. Without a
check point, free space is the unused window and there is no reserve. The check
does not guarantee compaction. The tab and popover use the same category
colours and occupancy rows. The bar and rows place free space before compaction
reserve, with the check mark at their boundary until usage passes it. Category
percentages are shares of the model window. Collapse or expand the Context
section, or open a category, Instruction files or Large messages and reads to
see available details. Use Next page to read more. Below the measured rows,
a Tools section lists the tools the selected agent always sends, with the total
tokens they take. Collapsed, the Tools heading shows that total at its right. It
names the agent when that agent is limited to some tools, and it lists the five
largest tool groups with their tool counts and token estimates. Smaller groups
are counted in one row that expands to list them; while that row is closed, it
names the smaller group with the most tools off by default, turned off in
settings or blocked by a permission rule. Open a group to list its tools; one group is open at a time and
opening another replaces it. Groups whose tools are loaded only when needed are
listed under On demand, and each such tool reads On demand instead of a token
estimate. Other groups with no tools sent are listed under Off with
the reason. Off opens by itself when a group is off for an agent reason, such as
an agent's tool list, and otherwise stays closed until clicked. Tools that are
off by default, turned off in settings or blocked by a permission rule are noted
on their group. The
tool lists are paged, and a tool that is off shows its reason instead of a token
estimate. Custom agents shows how many custom agents the selected agent can
delegate to; it is an unmeasured inventory. On a host that does not send tool
groups, Extension tools shows how many extension tools the agent can use
instead. Category and item counts are estimates even when the used total is
measured. If the host cannot provide the full report, the tab and popover say
the available breakdown is partial. A changed snapshot reloads page-one sections
rather than combining pages from different measurements. While the newer
measurement is read, the tab keeps the current summary and the open page's rows,
then replaces each when that snapshot's answer lands, so an expanded section
does not blank while a turn runs. A section you have paged past the first page
keeps showing that page through these refreshes. Paging changes it as you ask,
collapsing releases it, and the turn ending returns it to the first page.
Context changes during a turn are read about once a second, with one more read
when the turn ends. In the tab, the used total is updated at the same pace as
the category rows.

Below the Context section, Session lifetime shows the open session's Input
tokens, Output tokens, Model calls and Compactions, read from its session file.
Input includes cached and cache-write tokens. The counters cover recorded turns
and compactions, not the current measurement. Include subagents starts off;
turning it on adds the sessions this one launched, but not forks. Open Usage
opens the conversation's Usage detail with All selected. The totals are read
when the tab opens, when a turn ends and when the toggle or session changes.
The shown totals stay on screen while the same session is read again. A
session with no calls shows zeros, and a failed read says the totals are
unavailable. When the Context section is expanded, Compact session stays below
the lifetime rows and follows the section's collapse behavior.

The session menu (the `…` button) has:

- `Copy Conversation`, which copies the loaded conversation as Markdown.
- `Rewind or Fork…`, which lists your prompts, newest first. `Rewind here`
  shows how many messages stay and how many are set aside, and `Rewind` sets
  them aside and puts that prompt back in the composer to edit. A prompt with
  images cannot be rewound. `Fork from here` starts a new session from that
  point, opens it, and puts the prompt in its composer. Rewind waits until the
  turn ends; when the host refuses, the sheet says why and offers `Back`.
- `Compact`, which starts a compaction at once and leaves the window usable.
  While it runs, a status line at the end of the conversation says
  `Compacting the conversation` with the model doing it and the time so far.
  When it ends, a line in the conversation gives the result, such as
  `Compacted the conversation from 46K to 12K tokens.` or
  `Nothing to compact yet.` When both counts round to the same figure, the
  line gives them in full, such as `from 6,540 to 6,492 tokens`. A second
  `Compact` while one runs does nothing.
- `Subagents`, which shows the Subagents tab in the right pane and opens the
  pane if it is closed. The tab is described below.
- `Session Diagnostics…`, which opens the Session Diagnostics sheet for the
  session on screen. Copy puts the report on the clipboard.

The session's subagents pill shows how many subagents and background agents are
running. It opens the Subagents sheet, which lists the subagents with their
status. `Open` on a row shows that subagent in the Subagents tab and
closes the sheet, `Go to` opens its own page, and `Stop` stops a running one.
Subagents still starting, which the host has not listed yet, show by title.
Background shell commands are in the Background tasks panel.

A subagent is a session the open session started. Each `subagent` or
`async_subagent` call in the conversation shows as a card of its own in place of
that call's part of the run line: the subagent's icon, its title (the call's
description), a status word and a chevron. While the host has not listed the
subagent, the word is that of the call: `Working`, `Done` or `Failed`. Once it is
listed, the word is the subagent's own: `Working`, `Waiting`, `Idle`, `Done` or
`Ended`. The other calls of the run keep their run line, and while a run is still
being made only its cards show, with the status line naming the current call.
Cards show in the open session's conversation, not in a Chat tab.
A card opens the Subagents tab on that subagent.

The Subagents tab is also opened by the session menu's `Subagents`, by a
delivery's `Open it` when the delivery comes from a subagent of the open session
(a delivery from any other session opens that session's page), and by `Open` in
the Subagents sheet. It opens the right pane if that is closed and is always the same
tab: the kind holds one tab, so opening another subagent changes what it shows.
When the pane already holds 16 tabs and none is Subagents, a notice says to close
a tab first and nothing changes. The tab shows the list for the open session, or
`Open a session to see its subagents.` when none is open:

- `Active · N`, with a row for each running subagent (its icon, title, status
  word and time since its last step), or `No active subagents`. A subagent the
  host has not listed yet shows by title as `Working` and cannot be opened.
- `Done · N`, with a row for each of the others, drawn only when there are some.
- `No subagents in this session.` when it has none.

A row opens that subagent in the same tab. The page has a back arrow (`Back to
subagents`) that returns to the list, then the subagent's icon, its title and its
status word, `Open chat`, which opens the subagent's own page, and `Stop` while it
runs. A completed subagent shows a tick named `Done` in place of its status word.
Below is its conversation, which updates live, and a message box with
no attach button, slash commands or pickers. Enter sends the text to the
subagent and Shift+Enter starts a new line. While the subagent runs, a message
waits in the queue strip above the box; Enter on an empty box releases every
queued message into the running turn, and Escape releases the oldest. Enter on
an empty box never stops the subagent; `Stop` does. Approvals the subagent asks
for in a turn you started show above the box. A message to a subagent that has
finished runs a turn of its own, and its answer shows here; it is not sent back
to the session that started the subagent. There is no `Start session`.
Opening another session shows that session's list in the tab, and closing the
tab and opening it again shows the list.

When a turn edits files, its end shows a card with the number of files edited
and the lines added and removed. Each file row opens to its patch, cut at 400
lines. The patch shows line numbers for the sides present, marks additions and removals with a
tint, and summarizes unchanged lines with a divider before and between hunks. A
divider names the number of unchanged lines. A note marks a file with no newline at its end.
Separate edits to one file appear as hunks in the same patch. When a later
edit changes lines an earlier edit showed, its hunks start a new patch below
the earlier one and the file name heads that patch too. Changed words in
a modified line pair have a stronger tint. Supported file extensions use syntax
colors. Copying selected patch code leaves out line numbers and dividers.

Review has Unified and Split, Wrap and Scroll controls above its files. Unified
shows one code column and Split shows the old and new sides side by side. Wrap
keeps long lines in view; Scroll lets them run sideways under a fixed gutter.
The edit card is always unified and wrapped. Bars mark added and removed rows at
the left edge. In the edit card a patch has a fixed maximum height and scrolls
inside it; Review scrolls as one view.

In the edit card and Review, hovering a code line shows `+` over its line
number. Click the line number or `+` to select the line, drag over the numbers,
or Shift-click another line in the same patch to select a range; selected lines
share one tint. Choosing `+` opens a comment box under the selection. Enter a
note and choose `Comment`, or press Enter; Shift+Enter adds a line, and Escape
or Enter on an empty note closes the box and clears the selection. After the
comment is added, its card stays under those lines and a removable chip appears
in the composer, which stays if the inline card is not shown. A selection in the
old column is sent as the old side; a selection that crosses both sides does not
open the comment box.
While a turn runs, sending follows the composer's queued follow-up behavior. `Review` opens
the Review view; the button is drawn while Review is shown. Review lists the files changed in the
last turn, or in the whole session, with their patches. Each patch header
stays in view while you scroll through that patch. Each file row in the edit card
and each file header in Review has a menu that copies the file's path, opens the
file in the system's default application, opens the file in a kept Files tab, or
collapses and expands all of that file's patches. Review's Open file button
opens the file in Files at the first line of the run's new side and is disabled
for deleted files.

Changes compares the open session's folder as git changes. Branch compares the
current branch, or the short commit when HEAD is detached, with a destination
branch chosen from a searchable Branches list; the destination defaults to the
branch's upstream, then `origin/HEAD`, `main` and `master`. Uncommitted compares
the working tree with HEAD and lists untracked files as additions. Branch and
Uncommitted each show their whole-diff added and removed counts. A destination
with no merge base says so in one line. The pane lists at most 5,000 changed
files and 2,000 destination branches, and says when either list is capped.

The toolbar's icon buttons search the tree, refresh, switch wrap and scroll,
collapse and expand all files, switch unified and split, show or hide the tree,
and open More actions, which also copies every changed file path. The
changed-files tree sits on the right, filters as you type, and marks the file in
view. Each file row shows its type, folders and name, its counts, and eye,
comment and More actions buttons; the header folds its patch when clicked. A
deleted file cannot open in Files. Above 100 changed files or 5,000 changed
lines, the diff shows one file at a time with Previous and Next. Patches read six
files per request and are cut at 400 lines; expanding unchanged lines reads that
file's full sides up to 400 KB each. The eye opens the file in a kept Files tab
and is disabled for deleted files; this is the same Open file action available
from Review file headers and chat edit-card file menus. The comment button opens
a file comment whose chip shows only the path, and line comments follow Review.
Changes refreshes when it opens, when the scope or destination changes, when you
choose Refresh, and when a turn ends. Git runs in a separate short-lived process,
and the pane shows one line when it cannot read the changes. Fill window appears
only on Files or Changes when it is the shown tab in the right pane, not in the
sidebar, panel or a generated container. It hides the sidebar and session;
Restore or Escape while focus is within the right pane returns to the prior layout.
The right pane's top-row hide toggle is hidden during fill. Selecting another
right-pane tab, closing the filled tab, moving its view or container out, hiding
the view or container, collapsing the view, using Reset Location, or hiding the
pane with a shortcut, the View menu or a command restores the window. Settings
and switching between sessions keep fill, while opening another page restores
the window.

Plan shows the newest checklist
Vera wrote in its scratch folder: the title, how many items are done, a bar and
the items, with recently completed items marked while the turn runs. Open plan
file opens its displayed path in the system's default application. Files shows
the session's folder (`Chat` for a chat) as a tree. On New Chat, Files shows the
folder picked in the composer without starting a session. With no folder picked,
it asks you to pick one. Changing folders changes the tree; starting a session
opens that session's Files view with its own tabs. When the session belongs to a
project, a row of the project's file roots sits above the tree: each listed
folder and, when it holds something, the project's own `files/` folder. Picking
a root points the tree at it, and the tree then walks that root one level at a
time. Preview reads stay inside the root they were opened under; a path whose
real target leaves that root is refused. Editing still needs the file to be in
the session's own folder. In a Git repository the
tree includes tracked and untracked files and ignored entries; opening an
ignored folder reads its children from disk. Outside a repository, or when Git
cannot provide the list, folders are read as they open, up to 500 entries at a
time. The tree skips `.git` and `.DS_Store`, and refreshes when a turn ends.
Git marks show file changes and folders containing changes. The filter finds
files by path; prefix a query with `?` to search file contents in a Git
repository. Content search skips ignored files. A separate Vera Git process
handles each Git list or search. The tree's button and menu can collapse all
folders. Picking a file opens it beside the tree in a tab. Files has up to 12
tabs, including one replaceable preview tab. With Preview tabs on, a single
click in the tree opens or replaces the preview tab; double-clicking or
requesting to keep a file opens a kept tab. With Preview tabs off, every open
creates a tab. Close buttons, middle-click and Cmd+W (Ctrl+W on other
platforms) while focus is in the Files view close tabs. When the tab limit is
reached, the least recently used kept tab is evicted. Tab labels use the shortest
unique path suffix needed to distinguish matching file names. Tabs are marked
when selected.

The bar under the tabs shows the file path under the folder, the tree
visibility button and the `...` menu. The Close button closes every tab; the
tree stays open. Tab selection, preview mode, menu settings, tree width and tree
visibility last only for the mounted Files view; they are not persisted. The
tree starts on the right and can be moved to the left. Drag its divider to
resize it, use the arrow keys while it is focused, or double-click to restore its
default width. The `...` menu sets Preview tabs, Word wrap, Scroll past end, Tab
size (2, 4 or 8), and the tree's Left or Right position. Its defaults are Preview
tabs and Word wrap on, Scroll past end off, Tab size 4, and tree on the right.

Picking a text file shows its source with line numbers. The window reads at
most the first 256 KB and says so when the file is longer. Source supports
scrolling, word wrap and tab-size settings. A folder, a file that is not text and a file
that is gone each show one line saying so. Open files are read again when a turn
ends. Added or changed lines have a bar, and removed lines have a boundary mark.
An untracked file is marked as added. Changed-line marks in Files show
uncommitted changes; they do not follow the Review scope or distinguish a
particular turn. The window reads these ranges in a short-lived process named
Vera Git. When the file is outside a repository or Git cannot provide ranges, no
change bars appear.

On New Chat, Source and Preview are read-only, with no Edit, Save or line comments.
A text file in the session's folder offers Edit. Editing is available for
regular UTF-8 files up to 2 MiB and 6,000 lines; folders, non-text files,
symlinks, hard-linked files and larger files stay read-only and say why. Save
writes the file and keeps a byte order mark, the file's line endings and whether
it ends with a newline. The editor is a CodeMirror editor. It shows line numbers,
folds blocks, highlights matching brackets, auto-closes brackets, indents the
selection with Tab, and wraps lines when Word wrap is on. It holds the whole
document, while the read-only Source view stays virtualized. Above the editor, a
path row shows the file relative to the session's folder, with a chevron between
segments. A path outside that folder is shown whole. The row is cut off at the
left when the path is long, and its segments are not links.
A tab keeps its draft when you switch tabs, views or sessions; a clean editor
reads the file again when a turn ends, and a dirty draft is never replaced by
that read. Closing a dirty tab or the
window offers Save, Discard and Cancel. If the file changed on disk, Save
reports the conflict and keeps the draft, and Compare with Disk shows the
difference or says it is too large. A write from another program can still land
between Vera's final check and its replacement. Line comments stay read-only.
Press Cmd+F in the editor to search the whole file. Press Cmd+S (Ctrl+S on
Windows and Linux) in the editor to save it, with the same conflict behavior as
the Save button.

A `.md` or `.markdown` file opens in Source and offers Preview, including on New
Chat. Preview renders the file as a Markdown document beside the tree, using the
current theme. Source shows its text and line numbers. Each tab keeps its choice
until closed; reopening a closed tab starts in Source. Opening a result at a
particular line selects Source. Edit in a session opens the source editor. The
Source and Preview control is in the same bar as the editor controls; Preview
replaces the editor and shows its current draft, including unsaved edits. It does
not save. Switching back to Source returns to the editor with the draft intact.
Preview renders the complete bounded read. It limits both files and drafts to
the first 256 KB, with a notice when text is cut. The editor keeps the full
draft. Raw HTML appears as text, images do not load, and links
follow the same rules as links in replies.

An HTML file offers Source and Preview. Preview renders it beside the tree,
including relative assets in the picked or session folder. In a session, the
pointer selects or draws on the page and adds a screenshot and file details to
the session's composer.
Reload reads the file again after a change; Source returns to its text. See
[Browser annotation](browser-annotation.md). Line comments in Source add a
removable comment to the current session's composer. The sent comment includes
the file path relative to the session folder, the new-side line or range, quoted
text and note. Opening a file at a requested line scrolls to it, and read-only
Source marks it briefly.
Plan and Review are built from the
session's conversation, so when the session is not running and nothing of it
has loaded, each says `This session is not running. Start it to see its plan.`
or `This session is not running. Start it to see its changes.` with
`Start session`. Files, Output and Browser do not need the session. The
Subagents tab has no `Start session`. While the right
pane is closed, a rail at the right of the session page opens these views.

When the host runs a turn on a different model than the one picked, a line in
the conversation says which model it used, marked `subagent` when a subagent's
model was swapped. Retries and failures show as strips in the column.

## Browser

The Browser opens websites in the center or right pane, one page to a tab. Each
Browser tab has a top row of Back, Forward, the address bar, Reload and Open in
your browser. A site popup opens in a new Browser tab in the originating pane
when known, otherwise in the right pane. If that pane has no room, the tab opens
in the other pane when possible. `+` or the Browser tile opens a new, empty tab;
the launcher also opens a typed web address in a new Browser tab. The command
palette's `Open a web page` opens the Browser or selects its most recent tab and
focuses its address bar. A tab shows the page's title in the strip, and closing
the tab closes the page.

Only one Browser page is visible across the two panes. Selecting a Browser tab
in one pane hides the Browser page in the other. Select the other tab to show its
page again. Browser tools act on the selected page.

At most 12 Browser tabs are open across both panes at once. At that point the Browser tile and the
launcher's Browser row are disabled, and a site that asks for another window is
refused.

Enter a website address in the Browser. Open in your browser opens the current
website in the system browser. Back and
Forward move through the current tab. Browser tabs share cookies, site storage
and cache in memory while the desktop is open. Tabs, sign-ins and site data do
not survive closing the desktop. Site recents and saved captures remain in the
home, and downloaded files remain where you save them. Data left in
`machine/desktop/chromium/browser` by earlier versions is not opened or deleted.

Browser history records web pages shown in the pane, whether opened by you or by
`builtin_browser`. It is searchable and grouped by day. Opening an entry loads it
in the current tab. Clear removes the history and recent site pages
immediately, while keeping Vera page recents. Cmd+Shift+Delete
(Ctrl+Shift+Delete on other platforms) opens Browser history with Clear focused;
press Enter to clear it.

Browser tools are off by default. Turn on Browser tools in the pane to let Vera
read and act in the selected site tab, under the session's approval mode. A page
Vera opens gets its own Browser tab. You can watch and take over in the pane.
A notice stays at the bottom of the window while the tools are on, with Turn off
to switch them off without returning to the pane. See [Browser use](browser-use.md).

A link to one of Vera's pages in a reply or a tool notice opens inside the window.
Pages with their own pane open in their own kind of tab; other pages open in a
generic framed page tab. Typing a Vera address in the Browser address field also
opens a page tab. Generic page tabs are temporary and are not restored from the
saved layout. Open in your browser opens the page in the system browser. Links to
websites are not opened.

The sidebar row, page links and page open requests focus a matching tab wherever
it is already open. For a new extension page tab, Vera uses the area where you
last moved a tab of that page kind. If you have not moved one, an extension may
suggest an area; otherwise the page opens in the right pane. If the chosen area
cannot accept the tab, Vera tries the other, and opening fails if neither can
accept it. Sidebar and link opens show a notice when there is no room. The choice
applies to the page kind, regardless of its query. Reset Layout clears the
remembered choices. The New tab launcher and tiles create a
new tab in the pane where they are used.

The command palette lists Vera's pages under Go by their own names, such as
Usage, Workflow runs and Artifacts. `/usage` opens Usage in the right pane.
Usage and Workflow runs have Reload and Open in your browser.

The pointer button at the right of the address bar opens the included browser
annotation tool for the open session. Select an element or draw on a website,
then choose Add to chat to include a screenshot with your next message. Vera's
pages do not have annotation; Files HTML Preview still supports it. See
[Browser annotation](browser-annotation.md).

## Finding the host

The app never computes a socket path or starts a host directly. It runs the
installed `vera` command with `boot --json`, which performs the same startup
check and repair as the terminal UI, starts a host if none answers, and prints a
`ready` line with the socket path. The app connects to that path.

The command is found in this order:

1. `VERA_DESKTOP_DEV_CLI`, used by `bun run dev:desktop` so a checkout runs its
   own CLI. `VERA_DESKTOP_BUN` names the Bun executable, defaulting to `bun`.
   `VERA_DESKTOP_LAUNCHER` is the matching variable for the app shell: it names
   the `vera` launcher the shell follows instead of `~/.local/bin/vera`, for
   development and tests only. `VERA_DESKTOP_UPDATE_COMMAND` names the
   executable that runs `vera update` for the window's Updates, for tests only;
   see Updates.
2. The installed launcher at `~/.local/bin/vera`.
3. Nothing. The banner says `Vera is not installed`, names the path it checked,
   and offers Try again and Run doctor.

The desktop app requires an installed `vera` command and does not install or
update it on launch. Install Vera as described in [Installation and
upgrades](installation.md), then choose Try again if the app reports it missing.
A checkout run uses its own CLI.

Before it runs that command, on first start and on Reconnect, the app compares
its own build with the installed release's. The build stamped into the app is
the id a release packed from the same commit carries. When the two differ, the
app starts no host. When the app runs under the app shell and a desktop package
is installed for the installed build, that the shell can load, the app closes its
connections, drops its hold on the package it was using and starts itself again
through the shell, which opens that package. The new window reopens the
conversation the old one showed, if the session list carries it, with the text
that conversation's composer held, up to 64 KiB. Attached images are not carried.
It does not ask about background commands in open conversations, which keep
running on the host.
When there is no such package, when the package needs a newer app shell, or when
the app runs from a checkout, the banner says `The installed Vera is now build
<installed-build>, and this desktop app is build <app-build>. Quit and reopen
Vera to continue.` The same rule decides this for the terminal UI, which words
it for the terminal. The check is skipped when the app has no stamped build and
when no release is installed. It is also skipped when `VERA_DESKTOP_DEV_CLI` is
set and the app is not under the shell, because that run starts the host from the
checkout and not from the installed release. Under the shell the installed build
is read from the shell's own prefix.

`VERA_HOME` is inherited unchanged, so a trial home attaches to that home's
host and writes nothing outside it. The app's own Chromium user data, including
the saved theme, lives under `machine/desktop` in that same home, beside the saved
layout.

## The app shell and the desktop package

`Vera.app` is a small shell that rarely changes. It finds the installed `vera`
command, follows it to the release the install's `current` link names, and opens
the desktop package installed for that host build, the newest one when several
are installed. The package holds the window, its preload and the task workers
and sits under `~/.local/share/vera/desktop/<host build id>/<desktop version>/`.
While the app runs it records that it uses the package, so a cleanup does not
remove it. A relaunch into a newer build goes through the shell, so the shell
opens the package for the build `current` names then.

While the window runs, a newer package installed for its own host build, such as
one from `bun run install:local --desktop-only`, makes the window relaunch
through the shell into that package. The new window reopens the conversation the
old one showed, with its composer draft. The host keeps running.

A package names the shell API it needs in `desktop-package.json` as
`shell_api`, and a package without one needs API 1. This shell offers API 2 and
refuses a package that needs a higher one. API 2 adds `vera://` links: the app
registers the `vera` scheme, and a link that arrives while the app is starting
is held and given to the package once it loads. An app shell older than API 2
does not receive links, and the update replaces it with this one.

When there is no usable package for the current host build, the shell opens one
plain window instead of the app, and the window says one of these:

- `Vera is not installed. Run the Vera installer, then open the desktop app again.`
  when no `vera` command or no current release is found.
- `The Vera desktop app for build <id> is not installed. Run the Vera installer again to add it.`
  when no package matches the current host build.
- `The Vera desktop app for build <id> needs a newer app shell. Run the Vera installer again to update it.`
  when the newest package needs a higher shell API.
- `The Vera desktop app for build <id> could not start (<reason>). Run the Vera installer again.`
  when the package was found but failed to load.

A release carries `vera-desktop-darwin-<arch>.tar.gz` for the package and
`vera-desktop-shell-darwin-<arch>.tar.gz` for the shell, each with a `.sha256`
file. From a checkout, `bun run desktop:release --release <host tarball>` builds
both for the machine's architecture into `dist/desktop-release`, and `--out`
picks another folder. The shell is signed ad hoc and is not notarized.

`vera open` and `vera://` links bring the window forward on a task, note or
chat. An item that is already open in a tab is shown in that tab. See
[Open an item](open.md).

## Updates

From a checkout, `bun run install:local` builds the desktop package and the app
shell on macOS and installs them with the host, as described in
[Installation](installation.md#the-desktop-app-on-macos).
`bun run install:local --desktop-only` installs only the desktop app for the
installed host build, and the open window relaunches into it; see
[Update only the desktop app](installation.md#update-only-the-desktop-app).

One update moves the host and the desktop package to the newest release
together. When the new package needs a newer app shell, the update replaces
`Vera.app`; when the shell cannot be replaced, the update is held and nothing
switches. The window runs the same `vera update` command as the terminal:
`vera update --check --json` to look for a release and `vera update --json` to
install it. A window started from a checkout has no installed launcher to run,
so it offers no update; it runs the one named by `VERA_DESKTOP_UPDATE_COMMAND`
when that variable names an executable.

The window checks when it starts and every 6 hours, and Check now in Settings >
Updates checks at once. When a check finds a newer release, or one already
downloaded, the sidebar shows the chip described under The window. Picking it
opens the Update Vera sheet. The sheet says which version you have and which is
available, that running work finishes first and that the window then restarts on
the new version with this conversation, and offers Update now and Later. Later
closes the sheet and leaves the chip.

After Update now the sheet shows the stage the update is in:

- Checking for the update, and Downloading with the bytes received and the
  download's size when it is known. Cancel is offered.
- Waiting for running work to finish, listing the sessions it waits on and how
  long it has waited out of the time limit. Cancel is offered.
- Switching to the new version. Nothing can be cancelled from here.

The outcome replaces the stage. Done says the update installed and the window
starts itself again through the app shell as described under Finding the host,
reopening the conversation with its draft. Held shows the reason the command
gave. A failed or cancelled update says nothing was changed; a failed one offers
Try again, and a cancelled one offers Update now. Close clears the outcome.

Settings > Updates has three choices, kept as `updates.mode` in the home's
`config.json`, so the terminal reads the same one:

- Ask, the default, shows the chip when a newer release is found.
- Automatic downloads a newer release in the background when a check finds it.
  The chip then reads Update ready, and switching still waits for Update now.
- Off shows no chip and checks nothing, and Check now is disabled.

Choosing Off while a download runs in the background stops it. Choosing Ask or
Automatic after Off checks at once.

The window's main process runs none of this. Each check, each mode change and
each update runs in its own short-lived task process, started when asked and
stopped when it answers, so a window that never checks holds no update code in
memory. The window reads the mode and writes it back through the same task
process, never in the main process. Cancel signals the update command, which
stops before the switch and reports that nothing changed.

## Boot questions

When the startup check asks a question, such as whether to restart a busy host,
the banner shows the question text with Yes and No. The app sends only the
answer the person picks, never an automatic yes. Closing the window, cancelling,
or timing out writes no to the child before closing its stdin. If stdin closes
without an answer, Vera keeps a fresh host and its stash when asked whether to
keep them; the other boot questions are answered no.

## Themes

The interface uses semantic tokens for color, type, spacing, shadow, and motion.
The built-in themes are Dark, Light, High contrast, Vera Blue, Vera Purple,
Muted Blue, Onyx, Palenight, Synthwave, Night Owl, GitHub, GitHub Light,
Gruvbox Dark Hard, Gruvbox Light Hard, Midnight Blue, Midnight Blue II, NC,
NC Navy, retro31, Vera Orange, Misanthropic, BSOD Blue, Tokyo Night,
Solarized Purple and Gruvbox DrakenLords Dark Draken. They are available
without installing anything from the catalog.
Dark remains the default.

Settings > Appearance > Translucent window lets the desktop show through the
window background. macOS shows the content behind the window directly, and
Windows 11 22H2 or later uses Acrylic. The switch starts off, applies
across themes, and is saved with the other appearance settings. The Translucency
amount slider starts at 6% and adjusts the background from 0% to 12%. Turning
the switch off disables the effect and keeps the selected amount. The controls
are disabled on unsupported systems. Menus and content panels retain their theme
colors.

View > Theme, View > Choose Theme… and Settings > Appearance list built-in
themes before the themes of enabled desktop extensions. The command palette
finds both as `Theme: <label>` when searched.
Tour's Theme menu offers the same choices.
Appearance shows each theme's colors as swatches. Choose Theme defaults to a
two-column tile view and can show a list with swatches; its toggle is remembered per
desktop client. Search matches theme names and descriptions and previews the first
match. Search ranks themes matching every term in their names first, with names
starting with the first term ahead of other names; matches that need the description
follow. Arrow keys preview other matches without saving. Home and End move within
the search text, or to the first and last theme when search is empty. Enter or
clicking saves a theme and leaves the sheet open. Escape clears a search before
closing the sheet; closing restores the last saved theme. Reloading during a
preview uses the saved theme.
A saved built-in name that no longer exists falls back to Dark.
The saved theme is applied before the stylesheet loads, so the first paint
already uses it. Usage, Workflow runs and extension pages such as Notes and
Artifacts follow the chosen or previewed theme and Appearance settings in the
desktop. Discover
also follows the chosen or previewed theme; the page receives the theme's
colors and light or dark scheme in its frame URL. A page opened in a browser, or
in an older desktop, also uses the system's scheme.

Built-in theme data files live in `clients/ui/src/theme/themes/`, and
`clients/ui/src/theme/registry.ts` lists their names, labels, descriptions and
color schemes.
The root element's `data-theme` is the built-in name or `imported:<name>` for
an extension theme.
Each theme has a command `theme.<name>`, except High contrast, whose command
remains `theme.highContrast`.
Each extension theme has a command `theme.imported.<name>`.

### Importing a VS Code theme

The desktop app imports a VS Code color theme from:

- a `.json` or `.jsonc` theme file;
- a `.vsix` extension package; each theme the package lists becomes its own
  choice;
- the extensions installed in VS Code on this machine, listed from
  `~/.vscode/extensions` and, on macOS, from the VS Code app's built-in
  extensions. Settings > Appearance > Installed in VS Code > Show themes, and
  the command palette's `Theme: Import Theme Installed in VS Code…`, open a
  list of them with a filter field. Enter or a click imports the chosen theme,
  and Escape closes the list. The list shows each theme's name and the
  extension it comes from, not file paths. A list cut at 300 themes, or after 500 extension folders, says
  `More items are available than this list shows.`

The importer is an included desktop extension, `vera.vscode-theme-import`. Its
source and manifest are in `extensions/vscode-theme-import/` in the repository,
and the desktop build copies the manifest and bundles its task into the app. It
is always on, and Plugins does not list it. The app has no code of its own for
it: the commands, the rows in Settings and the View > Theme item come from the
manifest (see Commands and menus below). Start an
import from Settings > Appearance > Import a VS Code theme > Import…, from
View > Theme > Import VS Code Theme…, or from the command palette's
`Theme: Import VS Code Theme…`. Each opens a file picker for `.json`, `.jsonc`
and `.vsix` files. After a
successful import the window switches to the theme at once, the theme sits in
the lists after the built-in themes, and Settings shows
`Imported "<name>" and switched to it.` Each imported theme is installed as its
own desktop extension named `imported.<name>`, so it appears as a row on the
Plugins tab and can be turned off or removed there. Importing the same name
again replaces that extension. Each import, and each listing of the installed themes, runs in
a separate process, named Vera Theme Import, that starts for the request and stops
once it answers; no such process runs at launch or between requests. Choosing a
theme from the installed list is a second request: the app keeps the file paths
of the list, the window sends back a key, and a new process imports that file. A request
that takes longer than 60 seconds is stopped and refused. The process only reads
the file, package or VS Code extension folder and answers with the converted
themes. The app, not the process, installs each theme as its extension, and an
import holds at most 200 themes and 16 MiB of themes. The web client has no
import; it shows none of these controls.

What carries over, with the first VS Code color in each row that the theme sets:

| Vera token | VS Code colors |
|---|---|
| `surface` | `editor.background` |
| `surface-sidebar` | `sideBar.background` |
| `surface-panel` | `panel.background`, `sideBar.background` |
| `surface-raised` | `editorWidget.background` |
| `surface-menu` | `menu.background`, `quickInput.background` |
| `surface-input` | `input.background` |
| `surface-hover` | `list.hoverBackground` |
| `surface-selected` | `list.activeSelectionBackground` |
| `surface-code` | `textCodeBlock.background`, `editor.background` |
| `titlebar` | `titleBar.activeBackground` |
| `tab-active`, `tab-inactive` | `tab.activeBackground`, `tab.inactiveBackground` |
| `border` | `panel.border`, `sideBar.border`, `contrastBorder` |
| `border-input` | `input.border` |
| `focus` | `focusBorder` |
| `text` | `foreground`, `editor.foreground` |
| `text-muted` | `descriptionForeground` |
| `text-disabled` | `disabledForeground` |
| `link` | `textLink.foreground` |
| `accent`, `accent-text` | `button.background`, `button.foreground` |
| `badge`, `badge-text` | `badge.background`, `badge.foreground` |
| `danger` | `errorForeground`, `editorError.foreground` |
| `warning` | `editorWarning.foreground` |
| `success` | `terminal.ansiGreen` |
| `diff-added`, `diff-removed` | `diffEditor.insertedTextBackground`, `diffEditor.removedTextBackground` |
| `selection` | `editor.selectionBackground` |
| `scrollbar` | `scrollbarSlider.background` |
| the shadow's color | `widget.shadow` |

Colors may be `#rgb`, `#rgba`, `#rrggbb` or `#rrggbbaa`. The two diff colors
lose their transparency, because Vera draws them as text and as a light tint.
A theme's `include` files are followed, up to eight deep, and merged as VS Code
merges them: the including file's colors replace the included file's, and
`tokenColors` and `semanticTokenColors` are carried along. The grays a theme
does not set (borders, raised, hover, menu, input and selected surfaces, the
sidebar, title bar and tabs, muted, dim and disabled text, the scrollbar and
slider rails) are worked out from the theme's own `editor.background` and text:
each sits the same fraction of the way from the surface to the text as it does
in Vera's built-in theme for the theme's type, so a border stays as visible on
the theme's background as it is on Dark's. Muted and dim text are moved toward
the text color until they reach a contrast of 4.5 against the surface, or the
text color itself. The other tokens a theme does not set, and all of them when
the theme sets no `editor.background` or no text color, take the value of
Vera's built-in theme for the theme's type. The type is the theme's `type`,
else the `uiTheme` its extension declares, else light or dark by the lightness
of `editor.background`. A high contrast dark theme takes High contrast as its
base and a high contrast light theme takes Light. Fonts, sizes, corner radius,
spacing, row height and motion stay Vera's.

The saved file keeps the theme's `tokenColors` and `semanticTokenColors`. The
`tokenColors` rules set the theme's syntax colors, which color fenced code in
the conversation; `semanticTokenColors` are not used.

An import is refused, with the reason in Settings or a toast and the current
theme unchanged, when the file is not valid JSON, is not a `.json`, `.jsonc` or
`.vsix` file, is larger than 2 MiB, is a `.vsix` that holds no
`extension/package.json` or no color theme, is a ZIP64 archive, has an `include`
that loops, climbs out of the archive or nests too deep, or sets none of the
colors in the table above. A `.vsix` or an extension with several themes
imports the ones it can and lists the others as not imported with the reason;
it is refused only when none can be imported. Theme files in the `.tmTheme`
format are not read. An import counts as one desktop extension, so it is
refused once Vera holds 200 of them.

An imported theme is saved as a theme file in the extension's `themes` folder
under `machine/desktop/extensions/imported.<name>` in the home. The file holds
the mapped tokens, the theme's name and source, and the two token tables. A
theme saved by an earlier version in `machine/desktop/themes` moves into its own
extension the first time the app starts, and the old file is removed once the
new one is verified. If the move fails, the old file stays and the theme keeps
working. The choice of theme stays in the window's local storage with the other
appearance settings, and keeps pointing at the same theme after the move.

A window that has a theme selected falls back to the built-in theme of the same
type, Dark or Light, when that theme goes away: its extension is turned off or
removed, or its folder is deleted.

Each time a theme is applied, the page reports its name and its resolved surface
color to the app. The app checks the theme in the View menu and sets the color as
the native window background. The window stays hidden
until the first paint, and the background matches the page while the window is
resized.

The token names are declared in `clients/ui/src/theme/tokens.ts`. Components and
stylesheets outside the theme directory may not carry a literal color, pixel
size, font, shadow, or transition duration; a test scans them and fails on any
of those, and on a `var(--vera-*)` name that is not declared.

## Desktop extensions

A desktop extension adds to the desktop app itself. Extensions can add themes;
installed extensions can also add worker commands and keybindings. An extension
included with the app can add tasks, page scripts, file preview types, and menu
entries for its commands in Settings, the View menu and the Browser toolbar. It
is a folder with a `vera.desktop.json` manifest. A plugin can also contain a
desktop extension. The terminal UI does not use desktop extensions and keeps
its own themes.

The Plugins tab lists them, with plugins. It also lists the extension folders
a `config.json` entry names; those rows are read-only. A desktop extension's row
shows the extension's id written as words (`night-owl` reads `Night Owl`) and a line saying what it adds, such as
`Adds the theme <name>.`, and `Off` when it is turned off. Its ⋯ menu and its
sheet offer Turn off or Turn on, and Remove. Remove asks first. The version
appears in the install preview. When it contributes a task, a command naming a
task or page script, or a menu entry, the install preview also says
`Some task, page, or menu contributions are not loaded by this version of Vera.`
The list note `More extension folders exist than are loaded.` and folder
diagnostics such as an invalid folder name, a missing or invalid manifest, or a
folder name that differs from the manifest id reach the window but are not
shown in this version. Turning a separately installed extension off hides its
themes at once; a window using one of them falls back to
the built-in theme of the same type. Turning it on shows them again. Remove
deletes a separately installed extension's folder. An extension included with
the app is always on, cannot be removed, and is not listed. Installed extensions' task and
page-script commands do not run, and their `menus` entries are ignored; only
included extensions run tasks and page scripts or contribute menu entries.

Add's install item for a file (Install a plugin… on macOS) opens a file picker
for a package. The window first shows what
the package holds: its id, its version, its themes, and `Replaces version <v>.`
when a separately installed extension has the same id. Install puts the
extension in place; Cancel throws the package away and installs nothing.
Installing a package with the id of a separately installed extension replaces
it. The web client has no install; it shows none of these controls.

Separately installed extensions are kept in `machine/desktop/extensions/<id>`
under the home, and which of them are off in `machine/desktop/extensions.json`.
Included extensions ship in the app and are not copied there; an included id
in that file is ignored.

Plugin desktop extensions stay in the plugin folder and follow the plugin's
on or off state. Their Turn off, Turn on and Remove actions refuse and name the plugin
command to use instead. Use `/plugin enable <name>` or `/plugin disable <name>`
in the terminal, and `vera plugin remove <name>` to remove the plugin. A new
extension list reads the current plugin state; reload the desktop extensions or
restart the app to replace running extension code. A plugin desktop extension
has the same worker commands, keybindings and themes as a separately installed
extension, while tasks, page commands and menu entries remain included-only.
After the desktop store is migrated, desktop extension installs and VS Code
theme imports stay separately installed, with their own Turn off or Turn on and Remove.
An included extension takes precedence over a plugin extension with the same
id. A plugin extension takes precedence over a separately installed extension
with the same id, including while the plugin is off.

The plugin record names its desktop extension id. If the installed manifest
names a different id, the desktop skips the part and records a diagnostic with
both ids. Reinstall the plugin from its source to restore the part. If existing
plugins share a desktop id, the first plugin by name keeps it and the others
are reported.

When a plugin declares a desktop folder outside its package, discovery reports
the path and uses `dev.vera/desktop/` if that folder is present.

### The manifest

```json
{
    "id": "crow.themes",
    "version": "1.0.0",
    "engine": "vera-gui@^1",
    "contributes": {
        "themes": [
            { "label": "Midnight Crow", "path": "themes/midnight-crow.json" }
        ]
    }
}
```

`id` uses lowercase letters, digits, `-` and `.`, at most 80 characters.
`engine` is `vera-gui@^1`. Each theme has a `label` of 1 to 120 characters and a
`path` inside the extension to a theme file, at most 2 MiB, in the format Vera
saves when it imports a VS Code theme. An extension holds at most 32 themes. An
extension that adds only themes needs no `main`. An included extension can list
up to eight lowercase file extensions without dots under `contributes.filePreviews`;
Files offers Preview for those types. Installed extensions do not enable file
previews. Unknown keys are refused.

### Tasks

A task is a file of code that the app runs in its own process when something
asks for it. An extension lists its tasks under `contributes.tasks`:

```json
{
    "contributes": {
        "tasks": [
            { "id": "import", "title": "Vera Theme Import", "main": "theme-import.cjs" }
        ],
        "commands": [
            { "command": "vera.vscode-theme-import.import", "title": "Import VS Code Theme…", "task": "import" }
        ]
    }
}
```

A task `id` uses lowercase letters, digits and `-`, at most 40 characters, and
is unique in the extension. `title` is 1 to 100 characters and is the name of
the process. `main` is a bundled file inside the extension. An extension holds
at most 8 tasks. A command may name one of its tasks in `task`; a manifest whose
command names a task it does not declare is refused. An extension whose commands
all name tasks needs no `main`.

The app runs a task only for an extension included with the app, one task at
a time, and stops it after 60 seconds. The process starts when a request
arrives, answers once, and stops; it keeps nothing between runs. An extension
installed from a package keeps its tasks listed but does not run them.

### Worker commands and keybindings

An installed extension's command that names neither `task` nor `page` can run
in the desktop. Its manifest command and keybinding contributions are available
without starting its code. A command becomes active when first invoked: the
desktop reads the extension's self-contained `main` ES module (at most 1 MiB)
and starts its `activate(vera)` entry point in a Web Worker inside a sandboxed
frame. The worker has no access to the page, Node, files or the network. All
running extension frames share a renderer process; they do not each start one.

`activate(vera)` can register declared command handlers with
`vera.commands.register`, show notices with `vera.window.showToast`, append to
`machine/desktop/logs/<id>.log` with `vera.output.appendLine`, and set or clear
extension-prefixed context keys with `vera.context.set`. Each incoming log
message is truncated to 8,192 characters, each formatted log line is truncated
to 8 KiB before its newline, and a file holds at most 1 MiB before the previous
file is rotated to `<id>.log.1`. This version has no log view. If `main` is over
1 MiB, the danger toast reads `Extension <id> could not start: The file is
larger than 1024 KiB.` If it cannot be read, the toast includes the reason,
such as `The file does not exist.` The desktop checks
messages in both directions. A command's `when` condition controls whether it
appears in the palette, and a keybinding checks both its own and its command's
condition. Running a command directly does not check its `when`. A binding on a
desktop-owned key is a conflict and never runs; if two bindings match a key and
their conditions both hold, neither runs.

Disabling, removing or replacing an installed extension stops its worker and
drops its commands, keybindings and context keys. Replacing it takes effect on
the next run. A worker failure can be retried by running one of its commands
again, which starts a fresh worker. A handler error leaves the worker active. A
missed ping stops it and reports that it stopped responding. Closing the
window ends every worker. An extension over the runtime limits keeps its
themes, its Turn off or Turn on action and Remove, but its worker commands are not registered and no
worker starts. The limits are 500 worker commands and command ids of 200
characters. The runtime records a reason in its extension registry, but this
version does not show the over-limit reason.

Installed extension worker commands appear in the command palette but not in
menus.

### Commands and menus

An included extension's command that names a task runs that task when chosen;
a command that names a page runs its script. An installed extension can
contribute worker commands and keybindings as described above. Runnable commands
appear in the command palette as `<category>: <title>`, or the title alone when
it has no category. Turning an installed extension off removes its commands.
A task command may also carry a file filter, and an extension may list commands
under three menu places:

```json
{
    "contributes": {
        "commands": [
            {
                "command": "vera.vscode-theme-import.import",
                "title": "Import VS Code Theme…",
                "category": "Theme",
                "task": "import",
                "file": { "label": "VS Code themes", "extensions": ["json", "jsonc", "vsix"] }
            }
        ],
        "menus": {
            "appearance": [
                {
                    "command": "vera.vscode-theme-import.import",
                    "title": "Import a VS Code theme",
                    "description": "Choose a theme .json file or a .vsix extension package.",
                    "button": "Import…"
                }
            ],
            "theme": [
                { "command": "vera.vscode-theme-import.import" }
            ]
        }
    }
}
```

A command id starts with the extension's id and a `.`, has no whitespace, and is
unique in the extension. A `category` is 1 to 40 characters. `file` has a
`label` of 1 to 60 characters and 1 to 8 `extensions`, each 1 to 16 letters or
digits without the dot. The app shows an open-file dialog with that filter
before it runs the task and passes the chosen path to it; cancelling the dialog
runs nothing and reports nothing.

`menus` is an object keyed by place. `appearance` adds a row to Settings >
Appearance, `theme` adds an item to the View menu's Theme submenu, and `browser`
adds a button to the Browser toolbar. A `browser` entry must set `icon` to
`pointer`; other places cannot set `icon`. Any other place is refused. A place holds at most 8 entries. Each entry names a command
declared in the same manifest, and may set `title` (1 to 100 characters, in place
of the command's title), `description` (1 to 300 characters) and `button` (1 to
30 characters; an Appearance row's button says `Run` when it has none). Only
entries of enabled included extensions show.

A task answers a command in one of three ways: themes the app installs as
`imported.<name>` extensions, a list the window shows for the person to choose
from, or a refusal with a reason. Choosing a list item runs the same command
again with that item. The app keeps the list's values and sends the window only
each item's name and detail.

A command may name a `page` script instead of a task. Its path is relative to
the extension, at most 256 characters, and cannot be combined with `task` or
`file`. Page-only commands need no `main`. Only included extensions run page
scripts, capped at 256 KiB. The script runs in an isolated world of the shown
Browser page, without access to Node, the window bridge or files. It answers
once with a capture rectangle, message text and optional selection details,
or nothing when closed. The app captures the page and attaches the image
through the same path as a pasted image.

### Packages

A package is a gzip tar file with the extension's files at the archive root, so
`vera.desktop.json` is at the top. Build one from the extension's folder with:

```
COPYFILE_DISABLE=1 tar --format ustar -czf crow-themes.tgz -C crow-themes .
```

A package holds at most 256 entries, 4 MiB per file and 16 MiB in all, and the
file itself is at most 8 MiB. Links, absolute paths, paths with `..`, and
anything that is not a plain file or folder make Vera refuse the package. Vera
holds at most 200 desktop extensions.

Reading a package runs in a separate process, named Vera Extension Install, that
starts when you choose a package and stops once it has answered. It unpacks into
a staging folder, checks the manifest and every theme file, and answers with the
preview. Nothing is installed until you choose Install. A package that is
refused shows the reason in the window and leaves what was installed as it was.
Staging folders left by a closed window are cleared the next time the app starts.

### The theme catalog

Settings > Appearance lists the themes in a catalog, under More themes. A
card shows the theme's name over a small preview of its surface, text and accent
colors. Choosing a card downloads the theme and starts a preview. A theme the
catalog has withdrawn, or one built for another version of Vera, is not listed.
A theme already installed at the listed version is not listed either.

Install downloads the package, checks it, and applies the theme in the window
before anything is kept. A bar offers Install and Cancel and reads
`Previewing <name> <version>.`, followed by `Replaces version <v>.` when an
installed extension has the same id. Install keeps the extension and switches to
its theme. Cancel or Escape puts back the theme the window had and throws the
download away. Leaving Appearance does the same.

The catalog is read when Appearance opens, never at launch, and is not saved on
disk; leaving Appearance drops it. Reading it and downloading a package run in a
separate process, named Vera Extension Catalog, that starts for the request and
stops once it has answered. Unpacking and installing the package are the steps
of installing a package from a file, in Vera Extension Install, and the extension is written
the same way.

The catalog is at most 1 MiB and lists at most 500 extensions; an entry that is
malformed is left out. Only `http` and `https` addresses are fetched, and the
same holds for every redirect. A package must be exactly the size the catalog
lists, within the package limit above, and its sha256 must match the catalog's
before anything is unpacked.

The catalog's address is written into the app when it is built. The app reads
no environment variable or setting for it. A build with no address shows no More
themes section. When the catalog or a
package cannot be fetched or fails a check, More themes shows the reason and the
installed extensions and the window's theme stay as they were; Retry reads the
catalog again.

The catalog a release build reads is
`https://raw.githubusercontent.com/nashaad/vera/main/catalog/published/catalog.json`.
Its source is the `catalog/` folder of the Vera repository, and the files in
`catalog/published/` are committed, so the catalog changes when `main` does.

### Adding a theme to the catalog

Each theme is a folder in `catalog/extensions/` named by its id, with the
files a package holds: a `vera.desktop.json` manifest and the theme files it
lists under `contributes.themes`, written as `themes/<file>.json`. The
manifest `id` is the folder name and its `version` is `major.minor.patch`. A
catalog extension adds themes only: it has no `main`, commands, keybindings or
tasks. Each theme file is a saved theme (`version` 1) with all its color tokens
as lowercase `#rrggbb` or `#rrggbbaa`, and the file must read back unchanged
through the app's own theme reader, so a missing color or a key the app does not
read is an error. A file the manifest does not list is an error too.

The card's name is the label of the first theme, and its five swatches are that
theme's surface, text, accent, success and danger colors, which must be
`#rrggbb`.

```
bun run catalog:build
```

reads every folder in `catalog/extensions/` with the app's manifest and theme
readers and writes `catalog/published/`: `catalog.json` and one package per
extension, named `<id>-<version>.tar.gz`. It then reads the result back with the
app's own catalog parser and package reader, and writes nothing if any
extension fails or the parser would leave one out. The output is the same bytes
for the same sources on every machine, and `catalog/published/` is committed with
the change to the sources. A test rebuilds the catalog and fails when the
committed files differ, with a message to run the command. To raise a theme's
version, change the manifest's `version` and rebuild; the old package is removed.

`bun run catalog:build --out <folder> --base-url <url>` writes a catalog whose
packages are listed under another address, for a catalog served from a local
server; `--base-url` needs `--out`.

## Development

```
bun run worktree:setup
bun run dev:desktop
```

`worktree:setup` installs the root and desktop dependencies, unpacks the Electron
app and builds the sidecar guard, which needs Go. `dev:desktop` builds the app, prepares the worktree's development home, and
launches Electron with the worktree CLI. It reuses the `dev:tui` home, so the
terminal UI and desktop can attach to the same trial host at the same time.

```
bun run desktop:build
bun run typecheck
bun run typecheck:desktop
bun test test/desktop
node clients/desktop/test/attach.e2e.mjs
node clients/desktop/test/layout.e2e.mjs
node clients/desktop/test/shortcuts.e2e.mjs
node clients/desktop/test/compose.e2e.mjs
node clients/desktop/test/chat.e2e.mjs
node clients/desktop/test/move.e2e.mjs
node clients/desktop/test/approve.e2e.mjs
node clients/desktop/test/transcript.e2e.mjs
node clients/desktop/test/models.e2e.mjs
node clients/desktop/test/defaults.e2e.mjs
node clients/desktop/test/extensions.e2e.mjs
node clients/desktop/test/extension-runtime.e2e.mjs
node clients/desktop/test/slash.e2e.mjs
node clients/desktop/test/chattab.e2e.mjs
node clients/desktop/test/help.e2e.mjs
node clients/desktop/test/btw.e2e.mjs
node clients/desktop/test/rename.e2e.mjs
node clients/desktop/test/archive.e2e.mjs
node clients/desktop/test/tools.e2e.mjs
node clients/desktop/test/browser.e2e.mjs
node clients/desktop/test/artifact-pane.e2e.mjs
node clients/desktop/test/pages.e2e.mjs
node clients/desktop/test/themes.e2e.mjs
node clients/desktop/test/relaunch.e2e.mjs
```

`bun run test:desktop` builds the app once and runs every
`clients/desktop/test/*.e2e.mjs` in turn. It prints one line per script with
PASS or FAIL and the seconds it took, then a summary, and exits non-zero if any
script failed. Each failure prints the path of a log with the script's output
and its first error line. A name argument filters the scripts, for example
`bun run test:desktop approve`. Each script has a 300 second limit. Trial
homes are created under a scratch folder that the runner sets as `TMPDIR`, and
the runner stops any host a script left behind.

`bun run test:journeys` runs on macOS, installs a release from a local feed into
a throwaway home, runs the installed Vera.app hidden, and walks ten release
journeys. `--feed <dir>` uses an existing feed without building the desktop from
this checkout; `--only <j1,j2,...>` selects journeys, `--version <version>` picks
the release except for J9, which chooses two compatible versions, and
`--report <absolute-dir>` selects a new or empty report folder.
Without `--feed` it builds a two-version feed; without `--report` it creates a
report folder under the system temp directory. It prints the report path and each
step's result and time, and exits 0 on success or skips, 1 on failure, or 130 on
interrupt. Forced host termination in J8 and the real launcher stop and
AppleScript quit in J10 run only in CI.

`bun run typecheck` also checks the shared UI and `test/desktop`;
`typecheck:desktop` checks the Electron layer.

`bun run desktop:tour` builds the app and walks it in a visible window against a
throwaway home and a scripted provider. It saves one screenshot per step and a
`sheet.png` of all of them in a new folder under the system temp directory, and
it stops the host it started. `--pace <ms>` sets the pause between actions
(default 700), `--keep-open` leaves the window open until it is closed,
`--out <dir>` picks the output folder, and `--real` uses the factory model config
instead of the scripted provider, which needs `OPENROUTER_API_KEY`.

`bun run desktop:bench` builds the app, seeds one session against a throwaway
home and a scripted provider, and streams a long reply into it twice, once in
the foreground and once with the window hidden, then scrolls to the
top. The window opens behind other windows and takes no clicks or keys, so the
desk stays usable while it runs. It prints the renderer's commits,
layouts, scripting time and CPU for each phase, and each process's memory at the
top and the bottom, and writes `results.json` to a new folder under the system
temp directory. `--seeds <n>` sets the number of turns before the stream
(default 30), `--label <name>` names the run, and `--out <dir>` picks the output
folder. It stops the host it started.

Each test's window is transparent, has no Dock icon and takes no clicks or
keys, so the tests can run while the desk is in use.

The attach test launches Electron against a throwaway home. It checks the
sidebar footer and its tooltip, the session count, that there are no theme
buttons in the window, that the
theme tokens are applied and the page raises no content security policy errors,
the lost-connection banner, Reconnect, a live theme switch through the View menu
with the menu's checked item following it, and the missing-install banner. It stops only a
host recorded under that throwaway home.

The layout test checks the right pane starts closed, drags Sessions into the
panel, picks the light theme, relaunches Electron on the same home and checks
Sessions and the theme are still there, resets its location, toggles the sidebar,
the right pane and the panel with the shortcuts, toggles the right pane from the
main header button, moves a container through its menu, and resets the layout
from the View menu. It stops the host it started.

The pane test checks the right pane's tabs. It starts with the tiles, one for
each kind, opens a tab from a tile and a second tab of the same kind from the
launcher, filters the launcher, closes tabs from their close buttons and checks
the tiles return with the last one. It opens a web address from the launcher as
a Browser tab titled with the page, opens an empty Browser tab from the tile and
checks one of Vera's pages opens its own tab, checks that closing a tab closes its page,
and fills the Browser limit to check the launcher disables Browser and not the
other kinds. It drags a tab to the panel and checks its kind's tabs close, moves
the container back from its menu and checks it opens one tab, then checks the saved layout holds
the tabs in order without the Browser tab and that a relaunch brings them back.
It stops the host it started.

The chat tab test presses Help on New Chat and checks that the right pane opens on a
Chat tab titled Help holding an attached help chat, that the main area stays on New Chat,
and that closing the tab brings the tiles back. It starts more chats from the tile,
the launcher and the command palette, fills the Chat limit and checks Help says so
without starting a session. It checks confirmed Help tabs and their session IDs
are saved, then relaunches the window to check the same tabs reattach and a
conversation returns. The help test answers a question typed at once on the
Chat tab with a request to open the themes sheet, checks the question reached the
help agent with the help tools only, and checks another chat is never offered
them. The btw test runs a session against a local provider and checks that
`/btw` is in the slash menu, that a question opens a `Btw` tab and the provider
receives it with the boundary and the conversation while the main transcript does
not, that a second question reuses the tab, that `/btw close` and plain `/btw`
work, that the readonly mode shows on the sidekick, that no task process runs at
launch, that each request of the extension-state read starts one and none is left,
and that with `vera.btw` turned off in `config.json` the menu has no `/btw`.

The updates test launches the app on a throwaway Vera home with a mock keychain
and names a fake `vera` command in
`VERA_DESKTOP_UPDATE_COMMAND` that prints the update command's JSON. It checks
that the check at launch shows the chip and starts one task process, that each
check and each update starts one and none is left, that the sheet shows the
versions, the download, the wait with the sessions' titles and Cancel, the
switch and each outcome, that a failed update keeps the chip and offers Try
again, that Settings > Updates writes `updates.mode` to the home's `config.json`,
that Off shows no chip and runs no command, and that Automatic downloads in the
background and the chip then reads Update ready.

The themes test launches the app on a throwaway home with a fake VS Code
extensions folder and a stubbed file picker. It imports a theme file from Settings >
Appearance, checks the switch, a mapped color on the page, the saved file and
the View menu, then refuses an unparsable file and one with none of the mapped
colors, closes the picker with no change, imports the same theme again and
checks it replaced the first, imports a theme from the command palette, opens the
installed list, filters it and chooses a theme from it (checking the list holds no
file path), closes the list with Escape, counts the Vera Theme Import processes
at each step, relaunches to check the imported theme is remembered, and
removes the saved file to check the window falls back to Dark.

The relaunch test builds two desktop packages for two build ids into a throwaway
install prefix and starts the app shell on the first. It switches the prefix's
`current` link to the second, chooses Reconnect, and checks the first process
exits and drops its hold, the new process loads the second package, the same
conversation is open and attached, and the banner does not appear. It stops the
processes and the host it started.

The compose test runs a local provider that streams fixed replies and points a
throwaway home's only model at it. It starts a session from New Chat in a folder
picked through a stubbed folder picker, checks the message and the streamed
reply, queues a message during a running turn, takes it back with Up, queues it
again and releases it with Enter, stops a turn from the stop button, and sends a
message with an attached PNG, checking the provider received the image. It
stops the host it started.

The chat test runs the same kind of local provider. It starts one session in
each of two folders and removes one of the folders from disk. It opens the
session of the removed folder and checks that the chip is marked missing, keeps
the folder's name and reads `Folder missing`, and that the line above the box
gives the full path. It opens the other session, removes its folder, focuses the
window and checks the warning appears, then restores the folder and checks it
goes. On New Chat it checks the chip says `No folder` and the menu offers the
folder that exists but not the removed one. It sends a message with no folder,
checks the reply, the `Chat` chip, the session under one `Chats` group in the
sidebar and the chat's own folder under the home's `runtime/sessions`. It then
picks a folder, removes it and sends, and checks that the error line shows and
the typed text stays. It stops the host it started.

The move test runs a local provider that writes a file into a chat's folder. It
answers the native folder picker with folders the test sets. It cancels the
picker and checks nothing changes, picks a folder that holds a file of the same
name and checks the refusal line shows and the file stays, then picks an empty
folder and checks the file arrives there, the chip shows the folder, the row
leaves `Chats` for the folder's group, the one pane is attached again and the
text typed in the box stays. It sends another message to the moved session, removes its folder, and checks the
missing-folder line's button moves the session to a third folder. It stops the
host it started.

The approve test runs a local provider that asks to run one shell command per
prompt in a session started in ask mode. It allows the first request with the 1
key from an empty composer and checks the key did not reach the composer, denies
the second from the card and checks the command did not run, and changes the
session's mode from the composer's `+` menu.

The models test serves two local models with the second not a favorite. From
New Chat it searches for a model, adds it to favorites, picks it and sends; in
the session it searches for the other model and sends on it, picks the first
favorite with its number key, lowers its effort, then selects a model in the
Models browser and probes it.

The defaults test launches the app from a folder outside the checkout and opens
Models > Defaults. It checks Escape closes a picker and leaves the browser open,
assigns compaction a model that is not a favorite at Low and checks it becomes one,
clears compaction and checks it falls back to the session model, adds a subagent model, turns
on the switch, and reads each change back from the home's `config.json`.

The slash test serves one skill and starts a session. On New Chat it types `/`
and checks the menu lists built-in and extension commands with a muted `Not implemented
yet` beside `/import`, runs `/imp`, which names `/import`, and checks the notice and that nothing
reached the provider, and enters a misspelt name and checks the text stays with
a `Did you mean` line. In the session it checks the three groups, that the menu
sits above the box and outside the bar, that it narrows as it is typed and stays
inside a 720 pixel wide window without changing how the pills fit, and that
Escape, the arrow keys and Tab work. It runs `/subagents` and checks the
Subagents tab opens on `No subagents in this session.`, then `/import`, an
extension command and the skill, and checks the provider received the skill's
line. It renames, clones and closes the session from the box, and checks that
`/parent` says there is no parent.

The subagents test runs a local provider whose first reply to the session is an
`async_subagent` call described as `Count the doubloons in the hold`, whose
reply to the subagent is plain text, and whose other replies are plain text. It
checks the call shows as one card titled by the description and that the right pane
has no Subagents tab until something opens it. It clicks the card and checks the
Subagents tab opens on that subagent with its reply and a message box without an
attach button. It sends `Recount the starboard chest` from the box, checks the
subagent's answer shows in the tab, the box is empty again, the subagent was
asked once and the session was not asked again, then clicks the back arrow and checks the list shows `No active subagents` and the
subagent under `Done · 1`. It opens the subagent from its row, closes the tab,
opens the list again from the session menu's `Subagents`, and checks that the card
opens the same single tab on the subagent.

The rename test starts a session against a local provider, checks its row and
the title bar show the title and not the generated name, then renames it with
`/rename` and from the row menu's sheet, which starts from the shown title. It
checks the row and the title bar show each new name within one three-second poll,
with no turn in between.

The archive test archives a session from its row menu, opens Archived, and
unarchives it back into its group. It checks a pin is restored, an archived
session still opens from Go to Session, and archiving during a streamed turn
leaves the conversation shown and lets the turn finish. It stops its trial host.

The delete test deletes a chat from its row menu. The sheet names the chat and
says it moves to the system Trash; the open chat is deleted from that one
confirmation, and the row, the conversation page and the toast follow. It
starts a second chat with a held stream, deletes it while its row shows
working, and checks the sheet offers Stop and move to Trash and the row leaves
the list. It stops its trial host.

The tools test runs a local provider that writes a scratch checklist, writes a
file and edits it. It checks the turn's edits roll up into one card, opens the
change from Review, reads the checklist's progress in the Plan view, waits for
the context pill to fill in, quotes a reply into the composer from its `…`
menu, rewinds the newest prompt back into the composer and compacts from the
session menu without a sheet, waiting for the result line. From a sidebar row's
`…` menu it renames the session while another page is open, pins it and reads
`pins.json`, opens the Files view, opens and switches files in tabs beside the
tree, hides and shows the tree, unpins it from the right-click menu, clones it
and closes the copy.

The Browser tests check that websites open in Browser and that Usage, Workflow runs
and Artifacts open in app page panes. They exercise typed app-page addresses,
annotation controls and blocked requests for Vera's pages from Browser.

The artifact pane test opens the Artifacts page from its sidebar entry and checks
it loads in the main area without a query, then checks its tile and launcher
row in the right pane. With a Browser tab shown, it has a session write an
artifact and checks the Artifacts tab appears behind the Browser tab with a dot,
the keyboard stays where it was, and viewing the tab clears the dot and shows the
artifact. It checks the card under the collapsed tool run, that a second artifact
adds no tab and marks the first again, that the card opens a second artifact in a
new Artifacts tab and a link in the reply shows the tab already on its address,
that a new artifact with the pane hidden puts the dot on the pane's button and
opens nothing, and that the sidebar page lists the three artifacts in one group.
It stops the host it started.

The pages test finds a session by a word said in it from Search, watches a slow
turn finish in Work while another page is open, opens a folder's Workspace page
from the sidebar and checks its session count, checks Devices, reads Vera's help
skill on Plugins and opens its detail, checks that Settings > Appearance shows
no More themes section in this build, goes from Tour to Coverage and back and opens the session
from its Tour card, runs Settings from the command palette, counts the session
in Settings > Data, finds the palette's keys in Settings > Keyboard and the
shortcuts sheet, and opens a session from Go to Session.

`bun test test/desktop` also covers turning history and live updates into the
transcript, paging and its cap, and the session pipe in the app.

The desktop and the shared UI are not part of the packed release; `pack:release`
copies neither directory.
