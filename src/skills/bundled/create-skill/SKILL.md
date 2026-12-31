---
name: create-skill
description: "Create a reusable skill for a recurring job, with the user's review before saving."
---

# Create a skill

Read `references/format.md` before choosing a name or checking a path.
Use only the tools and permissions already available in this session.

## Draft

1. Name the skill for the main job. For a request like “an X skill with
   conditional Y guidance”, keep X as the skill. Put the Y guidance in
   `references/y.md` and state in `SKILL.md` when to read it. The main
   instructions must still work when Y does not apply. Ask only about
   missing choices that change the result or access.
2. In a repo, default to `.vera/skills/<name>/` even if the directory does
   not exist yet. For reuse across repos, propose `skills/<name>/` in the
   active Vera home. With no repo folder, or when the active home is
   unknown, ask for a destination. Show the resolved path.
3. Check the name against the session's skill catalog. Inspect only the
   proposed destination for existing files and symlinks. Do not search the
   filesystem for other skill directories. The catalog leaves out disabled
   skills and can be shortened, so unless a full listing is available, say so
   and ask the user to check `/plugins` and its warnings before saving.
   Never overwrite files, or shadow or be shadowed by a skill, without
   identifying the conflict and getting explicit approval.
4. Draft a name, description of when to use the skill, focused instructions,
   and only the reference files or scripts the job needs. For each script,
   explain what it runs, what it reads or changes, and any network or install
   steps. Do not hide network or install steps.

## Show the draft in chat

Write a normal chat message with each destination path followed by a fenced
code block containing the entire file. Include the frontmatter, instructions,
every reference and any scripts. When a file contains its own code fence,
wrap it in a longer one. Describe a small safe trial.

## Ask to save

Check that the chat already contains a complete code block for each path.
If any are missing, show the full draft first. A summary or a promise to
show the draft cannot be approved.

End the message with this line and stop:

Reply `/create-skill save` to save these files, or say what to change.

Do not call `ask_user` or list numbered choices for this step. Only
`/create-skill save` approves the draft. If the reply is a plain “save” or
“yes”, repeat that line and write nothing. Show each revised draft in full.
If the user cancels, stop without saving or asking again.

## Save and check

`/create-skill save` approves only the latest full draft displayed
in chat and its identified conflicts. A trial needs separate approval.
If the draft or destination is missing, show it and ask again.
Recheck names, conflicts, and destination
immediately before saving. If anything changed, show the new conflict and ask
for `/create-skill save` again before writing. Save only the approved files with
ordinary file tools; preserve unrelated files. Later changes need the same
approval before they are saved.

Check that the saved skill loads in the intended repo using an available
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
