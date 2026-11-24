# Skill format

A skill is a directory containing a UTF-8 `SKILL.md` with YAML frontmatter
followed by Markdown instructions. The file must be at most 256 KiB. Its
resolved `SKILL.md` must be a regular file inside the resolved skill directory.
A skill directory may be a symlink; its entry name is the name that must match.

```markdown
---
name: loot-ledger
description: "Count the crew's loot: use when the hoard needs a tally."
disable-model-invocation: true
---

Read the supplied hoard list and tally the loot by crow.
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

The user invokes `/<name>` with optional task text. Vera sends that text as the
user's message; it does not substitute it into the skill file. A pre-existing
slash command wins a command-name collision. Skills do not change the active
agent's tools, restrictions, or approval mode.

The project directory is `<project>/.vera/skills/<name>/`, where the project
is the conversation's folder, including a worktree. The home directory is
`<active Vera home>/skills/<name>/`; the default home is `~/.vera`, but
`VERA_HOME` can select a different home. Do not assume the shell environment
identifies the active host's home. With no project folder, there is no project
skill directory.

Discovery reads bundled, enabled extension, enabled plugin, home, then project
skills. Later valid packages replace earlier packages of the same name with a
warning. Disabled names remain listed in Skills, but cannot be invoked. A
project skill can replace a home skill, while a home skill can itself be
replaced by a project skill. Check both directions and existing destination
files, including broken packages and symlinks. The current project's catalog
cannot establish which names exist in other projects; do not claim otherwise.

References and scripts can live alongside `SKILL.md`. Instructions should name
references by paths relative to the skill directory. Describe every script's
commands, touched resources, and network or install effects in the review.
A catalog load checks the skill package, not whether its instructions or
scripts work. `/plugins` shows Skills and loading or replacement warnings.
Catalog refresh timing can defer a new command until the next completed turn or
an attach or conversation switch.
