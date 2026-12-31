---
title: "Use and write skills"
description: "Run, write, and turn off reusable instructions for recurring tasks, or create a reusable agent definition."
---

# Use and write skills

A skill packages instructions for a recurring task in a directory containing
`SKILL.md`. Vera discovers bundled skills, skills from enabled extensions and
plugins, and skills you write for your home or a repo. The current
definition determines which skills are available.

## Run a skill

Enter the skill's slash command followed by the task. For an installed skill
named `consult`, for example:

```text
/consult should we raid the reef or the wreck first?
```

Allowed skills appear in the command palette under skills. They do not need a
separate extension or command declaration.

Writing `$consult` in a message asks the model to read and follow that skill,
unless the skill [requires an explicit command](#require-an-explicit-command).

If a name conflicts with an existing slash command, the existing command wins
and Vera reports the collision. Rename the skill to expose its command.

## Work with Arc

The bundled `/arc` skill helps Vera find, file and work Arc tasks. Ask Vera to
work with Arc or invoke `/arc` directly. The skill keeps the task and its
comments current as work changes. See [Arc](arc.md).

The bundled `/arc-health` skill assesses the open Arc tasks or reads the last
saved assessment, and says what needs attention. It changes no task. An
assessment sends the text of open tasks to the default model and can take a
few minutes.

## Check UI work

The bundled `/verify-ui` skill has UI work checked by a new subagent that took
no part in building it. Vera can select it when it changes a web page, a
desktop window or a terminal screen, or you can invoke it:

```text
/verify-ui the crew roster page
```

The verifier takes and views its own screenshots using whatever the project and
session provide. With a mockup, prototype or existing screen to match, it
compares the two side by side. Without one, it checks the result against your
request. In both cases it looks at layout, states, behavior, a narrow width and
themes. Vera fixes what the change caused or your request covers, lists other
findings, checks again with a new verifier and says what was not checked. When
no verifier could view the screen, Vera says the work is unverified. The skill
adds no tools or permissions.

## Create a skill with Vera

Ask Vera to create a skill for a recurring job, or use `/create-skill` directly.
For example, try “Create a skill to tally the pirate crew's loot by crow.”

Vera keeps common steps in `SKILL.md`. When only some cases need extra detail,
it can put that guidance in a reference file and say when to read it.

Vera proposes the repo unless you want the skill in every repo. It checks for
name conflicts and shows you each file and its destination. Reply
`/create-skill save` to save them, or say what to change. A plain "yes" does
not save the draft. After saving, it checks whether the skill loads and asks separately
before running a trial. If Vera cannot check the catalog, it asks you to
check the skill in Plugins.

On the desktop Plugins page, Skills > Add also opens the skills folders in the
file manager or starts a new chat with `/create-skill` in the composer.

## Write a skill

Create a directory named after the skill and put a `SKILL.md` file in it:

```text
~/.vera/skills/
└── loot-ledger/
    └── SKILL.md
```

`SKILL.md` starts with YAML frontmatter. The rest of the file is the
instructions Vera follows when the skill runs:

```markdown
---
name: loot-ledger
description: Tally the crew's plunder and add it to the ledger.
---

Read every file in `hoard/` that changed today. List each item with the crow
who took it, then append the totals to `ledger.md`. Shiny things go first.
```

- `name` is required and must match the folder name as it appears in the
  skills directory. For a symlink, that is the link's name, not the folder it
  points to. Use lowercase letters, numbers, and hyphens, with no hyphen at
  either end and no two in a row. The skill's command is `/` followed by its
  name, here `/loot-ledger`.
- `description` is required. The command palette shows it, and the model reads
  it to decide when the skill applies. Put it in quotes if it contains a colon.
- `disable-model-invocation` is optional. See
  [Require an explicit command](#require-an-explicit-command).

The command and any text after it, as in `/loot-ledger only the gold`, are
sent as your message. Vera does not paste the instructions in: the model reads
`SKILL.md` with the read tool, and your text is not substituted into the file,
so write the instructions to work with or without it.

### Choose where it lives

| Directory | Available |
| --- | --- |
| `~/.vera/skills/` | In every repo. |
| `.vera/skills/` in the repo root | In that repo only. |

The repo root is the folder Vera runs in, the same folder it reads
`AGENTS.md` from. In a git worktree, that is the worktree. See
[Files in a repo](config-reference.md#files-in-a-repo).

An enabled plugin's own `skills/` directory is read too, and a plugin's host
extension can add more skill directories. Plugin skills use the same
`SKILL.md` format and names, and they are read-only. Install, inspect and
switch a plugin with [Plugins](plugins.md).

Skills load in this order: bundled with Vera, enabled extensions, enabled
plugins, your home, then the repo. When two skills share a name, the later
one replaces the earlier one and Vera reports the replacement as a warning. A
repo `loot-ledger` replaces your home `loot-ledger` in that repo.

To ship skills with an extension, see
[Contribute skills](extension-apis.md#contribute-skills).

### Link a skill from another folder

A skill folder can be a symlink, so one copy serves several repos or a
checkout you keep editing. Name the link after the skill:

```text
~/.vera/skills/release-notes -> ~/src/skill-library/changelog
```

Vera compares `name` with the folder name as it appears in the skills
directory, so the link's name is what counts. The link above loads as
`/release-notes` when its `SKILL.md` says `name: release-notes`, whatever the
target folder is called. Vera still reads `SKILL.md` through the link.

If the name and the link disagree, as in a link `release-notes` pointing at a
folder whose `SKILL.md` says `name: changelog`, Vera skips the skill and says
so above the Skills list:
`Vera skill name changelog must match directory release-notes`. Rename the
link or the `name` field so the two match.

### See the change

A new skill's command appears after the next completed turn, or when you
attach or switch conversations. Vera does not need a restart. If you add a
skill while idle, send any message first, then type its command. Closing
`/plugins` reads the list again, so a change made while it was open, such
as a skill edited from Open in editor or turned off in `config.json`, shows
in the `/` menu at once. Edits made from `/context sources` show after the
next completed turn.

Open `/plugins` and choose Skills to confirm it loaded. A skill that fails to
load is left out while the others still load, and the reason appears above the
list, such as a name that does not match the folder name. Replacement warnings
appear there too.

## Require an explicit command

By default, Vera can choose a relevant skill automatically. To require the
user to invoke it, add this to the skill's frontmatter:

```yaml
---
name: deploy
description: Deploy the current service.
disable-model-invocation: true
---
```

This skill runs only after `/deploy`. Mentioning its name, writing `$deploy`,
or asking another agent to use it does not authorize invocation. Permission
lasts for that command's turn.

### Tools and permissions still apply

Invoking a skill does not add tools or change approval mode. The active
definition's skill restrictions are checked when the command runs, including
after a queued definition change.

Explicit invocation controls skill loading. It does not make the skill file
secret from file or shell tools that already have permission to read it.

## Turn a skill off

Add a top-level `disabled_skills` list to `~/.vera/config.json` with the
names to turn off. The change applies the same way as an edited skill.

```json
"disabled_skills": ["loot-ledger", "crow-*"]
```

A trailing `*` matches every name that starts with the text before it, and
`["*"]` turns off every skill. A `*` anywhere else makes the config invalid.
This works for bundled, plugin and extension skills too.

To turn skills off in one repo, put the same list in the repo's
`.vera/config.json`. Vera adds it to the home list, and it applies to skills
from every source.

If either file stops loading, for example after an edit leaves it invalid,
skills keep the settings from that file that last loaded since Vera started.
An invalid `disabled_skills` list counts as a file that does not load. A file
that has not loaded since Vera started turns every skill off until it loads.
The reason appears as a warning above the Skills list in `/plugins`,
starting with `config.json could not be read:` or
`.vera/config.json could not be read:`.

A disabled skill has no slash command, and the model cannot load it.
`/plugins` still lists it under Skills, marked `disabled by disabled_skills`.

## Create an agent definition

Use the included `/create-agent` skill to turn a recurring job into a named
role:

```text
/create-agent A reader that finds decisions and owners in meeting notes.
```

Vera drafts a definition, shows where it will be saved, explains its model
assignment, and proposes a small trial. Choose to save and try it, revise it,
or cancel. Repo scope is proposed unless you ask for reuse across repos.
An existing definition is replaced only with your approval.

### Save and try the result

After approval, Vera saves the definition, validates its format and permission
modes, and runs the agreed trial. Validation and trial results are reported
separately. If a model assignment is missing, the definition stays saved;
configure the assignment in Defaults, from `/models`, before trying again.

If you need to continue in another turn, invoke `/create-agent` again with your
decision. `/create-agent save` approves the latest complete draft and displayed
trial. `/create-agent try <name>` tries a saved definition.

Select the saved role with `/agent`, or ask Vera to delegate to it by name.
The creation skill does not change model assignments or other settings.
