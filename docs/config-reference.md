---
title: "Vera's files and settings"
description: "Find your settings, reusable instructions, and saved conversations."
---

# Vera's files and settings

Vera keeps your personal settings and conversation history in `~/.vera`.
Repo-specific customization lives with the repo. The installed
application is separate from both.

For most changes, use the relevant settings screen. `/configure` opens
configuration files in your editor, and `/plugins` browses instructions,
definitions, skills, and extensions.

<div data-widget="directory-explorer"></div>

## Find what you need

| You want to | Start here |
| --- | --- |
| Connect a provider or change credentials | [Configure providers](first-run-setup.md) |
| Choose or assign a model | [Models and defaults](models.md) |
| Edit a home or repo setting | [Configuration files](configuration-files.md) |
| Change folders skipped by file searches | [Folders skipped by file search](how-vera-works.md#folders-skipped-by-file-search) |
| Inspect instructions or a skill | [Plugins](customize.md) |
| Change keyboard shortcuts | [Keybindings](keybindings.md) |
| Return to saved work | [Saved conversations](sessions.md) |

Home settings apply to this Vera home. An existing repo configuration at
`.vera/config.json` appears separately in `/configure`.

Outrider's guided setup is off by default. To offer it in provider setup, add
`"experimental": { "outrider_onboarding": true }` to Home config through
`/configure`.

Feedback is off by default. To turn it on, add
`"experimental": { "feedback": true }` to Home config. The window's Feedback
button and command, the terminal's `/feedback`, and the `file_feedback` tool
then appear. The host and the desktop each read the setting when they start, so
after changing it, restart both. Saved reports are kept either way.

Airlock is experimental and off by default. It needs
`"experimental": { "airlock": true }` in Home config as well as
`airlock.enabled`. A config Vera creates lists the flag as `false`; see
[Airlock](airlock.md).

Projects is on by default. To turn it off, add `"vera.projects"` to
`disabled_included_extensions` in Home config. The change applies at the next host start. The desktop reads the setting when it starts, so after changing it, restart both the host and the desktop.

The desktop's center holds 1 tab, both in a project and outside one.
To change either limit, add `"desktop": { "centerTabs": { "max": 4, "projectMax": 1 } }`
to Home config, with whole numbers from 1 to 16. The desktop reads it when it starts.
A value that is not a whole number from 1 to 16 uses its default, and startup
names the field in a config warning; see [config.json has invalid
settings](troubleshooting.md#configjson-has-invalid-settings). See Center tab
limit in [Desktop](desktop.md).

### Tool availability

Tool availability is set with `tool_loading` in Home config. It sets a group
or a single tool to `always`, `on_demand` or `off`:

```json
{
    "tool_loading": {
        "groups": { "web": "off", "vera.arc": "always" },
        "tools": { "web_fetch": "always" }
    }
}
```

Group keys are the core groups (`files_shell`, `web`, `subagents`, `peers`,
`models`, `ask_user`), extension ids such as `vera.arc`, and MCP servers written
as `mcp:<server>`, for example `"mcp:linear": "off"`. A server named `web` is
keyed `mcp:web`, so it is not affected by the `web` group.
Only changes from defaults belong in the file. A tool's own entry wins over its
group's. A group set to `always` does not switch on a tool that ships off; only
an entry for that tool does. A permission deny rule always wins, and the
agent's tool list still applies after the setting. The setting decides only
what is offered: it never changes permissions, approvals or modes, and an off
tool cannot be called.
A bad value or shape is refused on save, and a damaged entry in a hand-edited
file is dropped at startup with a config warning. A key that matches no
installed tool or group is kept and does nothing.

`on_demand` keeps a tool out of the session's tool list until it is needed. It
works for the groups `vera.arc` (arc), `vera.artifacts` (artifacts), `peers`,
`models`, `vera.feedback` (feedback), every MCP server, and the tools in them.
For any other group or tool it is refused on save, and an entry already in the
file acts as `always`. Nothing is on demand by default. On demand is
experimental: it works best with large MCP servers, some models have trouble
running tools this way, and the setting may change between versions.
Desktop Settings > Tools can set it too.

The two loading tools take about 200 to 330 tokens of each request, so a group
smaller than that costs more on demand than listed.

A session with such tools is offered `load_tools` and `call_tool` in their
place. `load_tools` returns a group's tool definitions, and `call_tool` runs one
of those tools. When a tool asks for a number, boolean, list or object and
`call_tool` gets exactly that value as text, such as `"20"`, it is converted
first, including inside lists and objects. A call to an on-demand tool does not
run, and returns the tool's definition, when a required field is missing or a
value has the wrong type, is not one of the listed choices, or fits none of the
allowed forms. This is checked inside lists and objects too. Permissions,
approvals, deny rules, hooks and the transcript see the tool that runs, not
`call_tool`. Loading needs no approval and grants none.
The tool list does not change during the session. A tool that an agent
definition names in `tools` is listed in full.

What `load_tools` returns is limited so that it cannot fill the context. One
session can hold about 24,000 tokens of loaded definitions, or a quarter of the
model's context window when that is smaller. A group larger than about 8,000
tokens, or than the room left, returns a list of its tools with short
descriptions, and the model loads single tools from it by name. When a server
has so many tools that their names alone do not fit, the list ends with a count
of the ones left out. When there is no
room left, `load_tools` returns an error; `call_tool` still runs the tools. After
a compaction, the loaded definitions are given to the model again within the same
limit, the newest first.

`enabled_tools` is replaced by `tool_loading`. An existing `enabled_tools` list
still works: each name reads as an `always` entry for that tool, unless
`tool_loading` sets the tool. Loading the file does not rewrite it.

Desktop Settings > Tools writes this key, with or without an open session. A save
changes only the entries it names and keeps the others, including names that
match nothing. Resetting a tool removes its entry and also removes its name from
`enabled_tools`.

Some tools ship off: the Notes tools `note_find`, `note_create` and
`note_patch`. The Notes tool `note_read` is on by default, so an agent can read
a note dragged into chat. To turn `note_read` off, add a whole-tool deny to
`permission_rules`: `{ "when": { "tool": "note_read" }, "then": "deny" }`.
A project config, skill or agent definition cannot switch one on.
A new session reads the setting when it starts; an open session keeps the tools
it started with. A `permission_rules` deny that names only a tool removes that
tool from new sessions, and blocks its calls immediately in open ones;
removing that rule takes effect for new sessions. See
[Permission rules](permission-rules.md#deny-a-whole-tool).

## Files you can customize

These paths are inside `~/.vera`:

| Path | Purpose |
| --- | --- |
| `config.json` | Host, provider, permission, model, extension, skill, and hook settings. |
| `tui.json` | Display preferences and keybindings. |
| `AGENTS.md` | Your own instructions, included in every request in every repo and chat. |
| `skills/` | Installed skills. Turn one off with `disabled_skills`; see [Turn a skill off](skills.md#turn-a-skill-off). |
| `agents/` | Reusable definitions. |
| `hooks/` | Executables named by the `hooks` list in `config.json`. See [Hooks](hooks.md). |
| `rules/` | [Rules](rules.md) that apply in every repo. |
| `extensions/` | Installed extensions. |
| `standing-nudges.json` | Preferences managed through `/nudges`. |
| `tui-themes.json` | Your own [themes](themes.md) for the TUI. |

Use a validating settings screen when one is available. The file editor is
useful for settings without a dedicated control.

A custom provider declaration in `config.json` names a `protocol`:
`openai-chat` or `anthropic-messages`. See
[Models and favorites](models.md#prompt-caching) for the cache block each
protocol allows.

A declaration may also set `label`, a display name of up to 80 characters
that is shown in place of the provider id, and `model_source`, a provider id
from the models.dev list. The desktop's Connect a provider dialog writes both
when it saves a provider picked from that list.

An older declaration for a provider Vera now ships, `digitalocean` or
`openai`, is migrated when the config loads: an equivalent declaration is
removed, and a changed `base_url` becomes `provider_endpoints.<id>`. A
declaration with a field or value the shipped definition cannot represent
stops the load with an error naming that field.

The `host.workers` setting chooses the number of session processes. Omit it
for the default, set it to a positive integer for a specific number, or set
it to `0` for a single-process host. Changes apply the next time the host
starts. See [Configuration files](configuration-files.md#host-processes).

## Files in a repo

These paths are relative to the repo root:

| Path | Purpose |
| --- | --- |
| `AGENTS.md` | Repo instructions, included in every request. |
| `AGENTS.local.md` | Your own repo instructions, loaded the same way. Keep it out of git. |
| `.vera/config.json` | Repo configuration. A `disabled_skills` list here turns skills off in this repo; see [Turn a skill off](skills.md#turn-a-skill-off). |
| `.vera/agents/` | Agent definitions for this repo. |
| `.vera/skills/` | Skills for this repo. A repo skill wins over a home skill with the same name. |
| `.vera/rules/` | [Rules](rules.md) for this repo. |

Vera reads `AGENTS.md` and `AGENTS.local.md` from the repo root only. It
does not look for them in parent directories. Your `~/.vera/AGENTS.md` comes
before them in the prompt, and before your rules. Vera does not read an
`AGENTS.local.md` in `~/.vera`.

## Data Vera manages

These files support the application and its saved work. Use the corresponding
Vera screen or command to manage them.

| Path inside `~/.vera` | Contents |
| --- | --- |
| `runtime/sessions/` | Saved conversation files. |
| `runtime/scratch/` | Per-session working notes. See [How Vera works](how-vera-works.md#conversations-and-tools). |
| `runtime/logs/` | Diagnostic logs. Vera deletes logs older than seven days; `log_max_age_days` in `config.json` changes that. |
| `runtime/page-server.json` | The port the page server keeps for this home. The page server is the local web server the host starts for `/usage`, `/runs` and extension pages. See [Usage and cost](usage.md). |
| `runtime/` | Host socket, databases, and caches. |
| `machine/env` | The resident host's environment variables, one `NAME=value` per line. See [Where the host runs and what it sees](runtime-and-worktrees.md#where-the-host-runs-and-what-it-sees). |
| `machine/` | Credentials and live process records. |
| `pool.json` | Saved model catalog data. |
| `preferences.json` | Saved permission answers. |
| `extensions.json` | Installed-extension registry. |
| `tips.json` | Tips already shown. |
| `memory/` | Existing memory files; loading and writing are disabled. |

One resident host owns a home's runtime directory. Clients attached to it
share live conversations. Existing memory files may appear in Plugins but
are not recalled into requests.

## Use a separate development home

`VERA_HOME` relocates the entire tree for tests and development instances.
There is no profile flag or separate runtime-directory selector. Use
[development instances](runtime-and-worktrees.md) to test a checkout apart
from your daily Vera.

An older home containing `profiles/` is refused with instructions to run
`vera migrate-home`.
