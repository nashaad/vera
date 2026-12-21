---
name: arc-health
description: "Assess the health of all open Arc tasks, or read the last assessment. Use when the user asks for an assessment, what to do next across tasks, or what is at risk."
---

# Arc health

Use this skill for a health check across Arc tasks. Run the `vera arc health`
commands in the shell from the current Vera home.

## Read first

1. Run `vera arc health report` for the last saved assessment. It shows when
   the report was made, the model that answered and its status.
2. Run `vera arc health` for facts computed now.

Neither command calls a model. A question that the last report answers is not
a request for a new assessment.

## Assess only when asked

Run `vera arc health assess` only when the user asks for a new assessment. It
sends the text of open tasks to the default model in one call. It can cost
money and take a few minutes, so say so first. Pass `--notes ID,ID...` only for
notes the user named.

## How to answer

- Lead with what needs attention, and name each task by its id.
- Keep what Arc records apart from what is inferred. Items marked `(inferred)`,
  and the sections `Possible dependencies, not recorded` and `Related tasks`,
  are inferred.
- Give the age of the report from its assessed time.
- Say what the report left out, from its `Left out` block.

## Do not act on findings alone

A report never changes Arc by itself. Do not add dependencies, merge, close,
set priorities or change the queue because of a finding.

- Proposed priorities P3 to P5 may be applied together once the user agrees to
  them. Apply P1 and P2 only when the user names each one.
- Existing priorities stay as they are.
- Make any change with the `arc` skill.

## Snooze and restore

Run `vera arc health snooze KEY`, with `--until DATE` when the user gives a
date, or `vera arc health restore KEY`, only when the user asks to hide or bring
back a warning. Take the key from the report's `Key:` line.
