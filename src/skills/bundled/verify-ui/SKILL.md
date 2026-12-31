---
name: verify-ui
description: "Load this before any change to how a web page, app window or terminal screen looks or behaves, however small. A source check is not enough to call it done."
---

# Verify UI work

Whoever built a screen tends to see what they meant to build. Before you show
UI work or call it done, have it checked by a new subagent that took no part
in it. Passing tests and reading code do not show what a screen looks like.
This skill grants no additional access.

## Request and reference

Find what was asked: the user's words, and any plan, issue or design note in
the project. Find any reference to match, such as a mockup, a design file, a
prototype or an existing screen. Prefer a running reference over a picture of
one. If sources disagree, ask the user.

## Verify

Build and check in pieces. Find how the project runs and captures its screens:
its test tooling, a browser or window screenshot, or a terminal capture. Then
start a new subagent, not a copy of this conversation. Pick an agent that can
run commands and view images. Give it a brief that holds:

- the full path of `references/verifier.md` in this skill's folder, and the
  instruction to read it first (paste its text if the subagent cannot);
- the request in the user's words, and where the plan or issue lives;
- the reference and how to open it, or that there is none;
- how to run and capture the build, and every view the change touches;
- a temporary folder for captures.

Leave out what you changed, what you think works and differences you expect.
Each one narrows what the verifier looks for.

A verifier that could not view its captures has not verified anything,
whatever else its report says.

## Fix and recheck

Fix what your change caused and what the request covers. List the other
findings for the user and leave them as they are. Ask about findings you think
are intended. After fixes, use a new verifier, since the old one has seen the
earlier build. The last pass covers every view the change touches.

## Report

Tell the user what was checked, with screenshots where you can show them, what
is still wrong and what was not checked. Put every unresolved finding and
limit from the verifier into your final answer. Claim only what a verifier saw,
and never more than was checked.

If no verifier viewed the screen (no subagent, no captures, or a report marked
UNVERIFIED), your final report must say the UI is unverified and give the user
steps to check it. You may still look at captures yourself; say that this was
not an independent check.
