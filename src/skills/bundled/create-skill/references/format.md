# Skill format

A skill is a directory containing a UTF-8 `SKILL.md` with YAML frontmatter
followed by Markdown instructions. The file must be at most 256 KiB. Its
resolved `SKILL.md` must be a regular file inside the resolved skill directory.
A skill directory may be a symlink; its entry name is the name that must match.

```markdown
---
name: loot-ledger
description: "Count the crew's loot: use when the hoard needs a tally."
---

Read the supplied hoard list and tally the loot by crow.
If the list includes foreign coins, read `references/exchange-rates.md`
before adding the totals.
```

- `name` is required, nonempty, at most 64 characters, and must match the
  directory entry. Use lowercase letters, numbers, and single hyphens, with
  no hyphen at either end.
- `description` is required, nonempty, and at most 1024 characters. Say when
  the skill applies. Quote YAML strings containing a colon.
- `disable-model-invocation` is an optional boolean, false by default. When
  true, only the user's explicit `/<name>` invocation authorizes loading it
  for that turn. A name mention, `$<name>`, or a delegation does not.
- Other frontmatter fields are retained as metadata; they do not grant tools
  or permissions. The rest of the file is the instructions.

Vera can select a skill when a request matches its description. The user
can also type `/<name>` with optional task text. That text stays in the
user's message. An existing slash command wins a name collision. Skills do
not change the active agent's tools, restrictions, or approval mode.

For a repo skill, use `.vera/skills/<name>/` in the conversation's folder,
including a worktree. For a home skill, use `skills/<name>/` in the active
Vera home; the default home is `~/.vera`, but `VERA_HOME` can select
another, so the shell environment may not identify the active one. With no
repo folder there is no repo skill directory. If the destination is unknown,
ask before choosing it.

Vera loads bundled, enabled extension, enabled plugin, home, then repo
skills. Later valid packages replace earlier ones of the same name with a
warning. Check what the new skill would replace and what would override it.
Inspect the destination for broken packages and symlinks too. Disabled
skills are listed in Plugins but cannot run. The catalog cannot establish
which names exist in other repos.

## Progressive disclosure

Keep shared steps in `SKILL.md`. A simple skill can stop there.
For specialized guidance, name each relative reference path in `SKILL.md`
and say when to read it. Read only the references that apply. Use a separate
skill for a job people would request on its own.

## Scripts and checks

Describe every script's commands, touched resources, and network or install
effects in the review.

A catalog load checks the skill package, not whether its instructions or
scripts work. `/plugins` shows Skills and loading or replacement warnings.
Catalog refresh timing can defer a new command until the next completed turn or
an attach or conversation switch.
