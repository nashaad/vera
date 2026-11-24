---
name: create-skill
description: "Create a reusable skill for a recurring job, with the user's review before saving."
disable-model-invocation: true
---

# Create a skill

Help the user turn a recurring job into a reusable skill. Read
`references/format.md` first. Use the tools available in this session; this
skill grants no additional access.

## Draft

1. Identify the job, expected result, and boundaries from the request and
   conversation. Ask only about missing choices that change the result or
   access. Choose routine details, including a short name, and show them.
2. Propose the project's `.vera/skills/<name>/` unless the user wants reuse
   across projects, in which case use the active Vera home's `skills/<name>/`.
   If there is no project folder or the active home cannot be determined, ask
   for the destination rather than guessing. Show the resolved destination.
3. Check existing skill names, including disabled skills, and inspect the
   destination for existing files and symlinks. Use an available skill catalog
   or ask the user to check `/plugins` and its warnings. Consider all sources
   and precedence in the reference. If the check is incomplete, say what could
   not be checked and ask the user to resolve it before saving. Never overwrite
   files or shadow, or be shadowed by, an existing skill without identifying
   the conflict and getting explicit approval.
4. Draft a name, description of when to use the skill, focused instructions,
   and only the reference files or scripts the job needs. For each script,
   explain what it runs, what it reads or changes, and any network or install
   steps. Do not hide network or install steps.
5. Show the complete contents of `SKILL.md` and every proposed reference and
   script as visible text in the chat, with each destination path and a small,
   safe trial. Do not ask for approval until the complete files are visible.
   Approval covers only those displayed files, destinations, and any explicitly
   identified overwrite or shadowing. A trial needs separate approval.
6. Call `ask_user` in the same response after the visible draft, offering save,
   revise, or cancel. If `ask_user` is unavailable, ask in text and tell the
   user to reply `/create-skill save` to approve the displayed files, or
   `/create-skill <changes>` to revise. An ordinary yes in a later turn does
   not renew this skill's authority. Cancel saves nothing.

## Save and check

`/create-skill save` approves the latest complete displayed draft and its
identified conflicts in this conversation. If the draft or destination is
missing, show it before proceeding. Recheck names, conflicts, and destination
immediately before saving. If anything changed, show the new conflict and obtain
approval before writing. Save only the approved files with ordinary file tools;
preserve unrelated files. Show changes for approval before saving them.

Check that the saved skill loads in the intended project using an available
catalog view, including its source and any warnings. If that view is not
available to you, ask the user to open `/plugins`, choose Skills, and report the
entry, source, and warnings after the catalog refreshes. A new command appears
after the next completed turn or after attaching or switching conversations.
Report saved and verified separately; do not claim it loaded without evidence.
Report disabled skills, collisions, or load errors as such. Do not change settings
to make it load without approval.

Offer the small trial and run it only after the user approves. Do not run a
script, install software, access the network, or change real work as part of a
trial without specific approval. Report the actual result separately from the
save and load check.
