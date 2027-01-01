---
title: "Models, favorites, and defaults"
description: "Choose a model for your conversation, save favorites, and assign models to other jobs."
---

# Models, favorites, and defaults

Vera can use models from any connected provider. You choose the model for the
conversation you're working in. Favorites make models easier to find; defaults
choose models for jobs such as compaction and delegated work.

| To do this | Open |
| --- | --- |
| Change this conversation's model | `/model` |
| Browse every model, with prices and filters | `/models` |
| Save models for quick access | Favorites, in `/models` |
| Assign models to other jobs | Defaults, in `/models` |
| Connect a provider | Providers, in `/models` Actions, or Configure providers on Ctrl+P |

Switch model changes what runs next, and the model and effort you pick also
become what new conversations start on, including after Vera restarts (`max`
effort stays with the current conversation). `/models` is the opposite: it
browses, favorites, assigns, and connects, and never changes what runs next.

These choices are independent. Selecting a model does not favorite it, and
removing a favorite does not clear a default assignment.

## Choose a model

<div data-widget="screen-steps" data-steps="switch-model"></div>

1. Enter `/model` to open **Switch model**.
2. Type a model name. On Favorites, search stays inside your favorites. Ctrl+G searches every connected model.
3. The `▌` bar marks the model Enter will select. Use Up/Down to move it, then press Enter.
4. If the model offers reasoning effort levels, choose one to finish.

When favorites exist, the picker opens on its saved scope, or Favorites by
default. With no favorites, it opens on All connected even if Favorites was
saved. In Favorites, the list starts with your current model, favorites, and
models used recently in this conversation; All connected is grouped by
provider. Click the header's scope chip or press Ctrl+G or Shift+Ctrl+G to
switch scopes. Search follows the selected scope and keeps its query when you
switch. The current model and recent models are included only when they are
favorites. With no favorites, typing searches every connected model. Ctrl+F
adds or removes the highlighted favorite. Ctrl+R refreshes all enabled
refreshable catalogs without closing the picker.
A favorite its provider no longer offers is left out of Favorites; a running
one stays, marked unavailable. It remains listed in All connected and in Edit
favorites, where you can remove it.

Switch model has no filters, sort, prices, or details panel. Those are
in `/models`.

In a conversation, the selection applies to its next request, including
inside a turn that is already running; a request already streaming finishes on
the model it started with. From Home, it opens a conversation. The composer footer shows the current model's name and effort, with a short code for the provider in front of the name.

You can also open Switch model from Ctrl+P, or press Ctrl+X, release Ctrl,
and press M. Escape cancels that shortcut without changing your draft.

In the desktop app, the model pill opens a menu of recommended, favorite,
recent and other models. Search reaches the catalog, and the
`More models` footer opens Settings > Models. See [Desktop app](desktop.md).

## Browse every model

`/models` opens the browse page: a searchable list of models with Filter and
sort, Connect provider, and Manage models under it. Nothing here changes the
model for your next request.

### Filter and sort

In the TUI, Browse opens on All connected when there are no favorites. Once
favorites exist, it opens on your saved collection, or Favorites if you have
not chosen one.
The header lists Favorites, Recommended, and All connected, with a filled dot
on the one you are looking at. Ctrl+G moves to the next and Shift+Ctrl+G to
the previous. The header only shows where you are; it is not a set of tabs.

Filters narrow results by provider, availability, known price, and image
support. They also apply to searches. Clearing the search
returns to the selected collection; it does not clear filters.

Enter on a toggle, such as view, an on/off filter, variants, or **Clear
filters**, changes that row and leaves the menu open. Choosing a value from
Show, Sort, or Provider returns you to Filter and sort on the row you changed.

Older and extra variants are normally hidden unless favorited or found by
search. Turn on variants in Filter and sort to browse them. **Clear filters**
keeps your search, view, sort order, and favorites.

### Compare prices and capabilities

Choose **Detailed** view in Filter and sort to add input price, output price,
verification, and status columns when the terminal is wide enough. When there
is room for both, a details panel sits beside those columns. If the columns
need the width, the panel is omitted. A narrower terminal keeps facts in the
list, including image support, verification, and the exact model ID.

Prices are dollars per million tokens. A model with no listed price reads
`price unknown`; in Detailed its rate cells read `-`. An unknown price is not
zero.
**Cheapest first** sorts within each provider using three input tokens for
every output token, with unknown prices last. Other orders are A to Z and,
within Favorites, your saved favorite order.

Vera saves All connected or Favorites as your opening collection. Choosing
Recommended saves Favorites as the opening collection. View and sort persist
as well. Opening on All connected with no favorites does not change your saved
collection.

## Save favorites

Open Favorites from `/models`, highlight a model, and press Enter to add or
remove it. Ctrl+S does the same on a highlighted model anywhere in the model
page, and Ctrl+F does it in Switch model.

Adding a provider saves no favorites. Until you add one, Switch model opens on
All connected. Click its header scope chip or press Ctrl+G to switch to
Favorites; typing searches every connected model while no favorites exist.
Once you have a favorite, the saved scope is restored when Switch model opens.
Recommended in `/models` shows Vera's curated picks for the connected
providers. A provider's catalog lists its recommended models in curated order
unless the catalog assigns an explicit order. Your chosen picker sort and saved
favorite order still apply.

Favoriting saves a shortcut. It does not switch the conversation or make a
verification request. Removing a favorite keeps its verification results and
any default assignments.

### Rename or verify a favorite

In Favorites, Ctrl+R changes the highlighted model's display name. Leave the
name empty to restore its catalog label. Ctrl+Y tests whether the model can
answer; it also works on connected models you have not favorited.

For bulk checks, choose **Verify favorites** from the command palette. Tab
switches between unverified favorites and all favorites. Choose all of them or
one provider, then press Enter to start.

Verification makes real requests and can incur provider charges. Results show
whether each check passed or failed. Escape returns to the previous screen
while those checks continue.

## Assign defaults

Open Defaults from `/models` to assign connected models to the classifier,
compaction, and subagents. A classifier or compaction that is not set uses the
session's model. Conversation titles, summaries and other background work with
no model of their own also run on the session's model. A model does not have to be a favorite to appear here.
A compaction assignment sets the model for every rung; a rung with its own
`models` route uses the assignment instead.
Assigning one that is not a favorite adds it to your favorites, because a
subagent can run on any of these assignments and subagents only run favorites.

A new assignment needs permission to use the model and takes effect right
away. To verify each model before it is assigned, set
`"verify_model_assignments": true` in `config.json`. With that on, Vera warns
that the verification request may cost money, a failed check or canceled
assignment leaves the previous value in place, and Escape cancels the
assignment, though an already-started check may still finish.

After you pick a model for one default, you are back on the Defaults page
with the new value showing. To give every default the same model, choose
**Assign one model to all** at the bottom of the page and pick the model.
Subagents get it first and keep the rest of their list, and a classifier
failsafe stays in place. A toast confirms how many defaults changed.

In the desktop app, the Defaults tab of the Models browser assigns the same
defaults with the same rules. See [Desktop app](desktop.md).

A `snappy`, `eco` or `extra` entry left in `model_assignments` from an older
version is ignored. Vera warns about it when it starts, `vera doctor --config`
lists it, and the next save from Defaults drops it.

Assigning a default leaves your conversation model unchanged. Subagents use
an ordered list of allowed models and an optional fallback to the spawning
conversation's model. See [Agents and delegated work](agents.md).

## Adjust agent and access together

Press Shift+Tab from the composer, or choose **Dial strip** from Ctrl+P, to
open the quick controls.

| Key | Action |
| --- | --- |
| Tab or Shift+Tab | Move between Agent and Access. |
| Up/Down | Move between the two. |
| Left/Right | Choose a value. |
| Enter | Apply both values together. |
| Escape | Cancel the changes. |

Access offers readonly, ask, and auto. Unavailable choices are skipped.
Access starts on the conversation's current mode. While the footer still
shows `permissions loading`, or on Home before you pick one, no access value
is marked: Right then marks readonly and Left marks auto. On Home, the value
you pick applies to the next conversation, and it is marked when you open
the controls again. If the mode arrives while the controls are open and you
have not moved Access, it is marked then.

Model and effort are not here. Use `/model` and `/effort`. The composer footer
shows all four values whether or not the quick controls are open.

## Set reasoning effort

`/effort` lists the levels the current model supports, each with a short line
on how much it reasons. Vera's own lines for `off`, `xhigh`, and `max` also say
what they cost: `off` is fastest and cheapest, `xhigh` is slower and costs more,
and `max` is slowest and costs the most. When a provider publishes its own
wording for a level, Vera shows that instead. `/effort <level>` sets one
directly. Levels differ by model, and not every model has an off setting.
A model's levels come from its provider's own listing, or else from the stored
model details Vera refreshes from models.dev. A model with neither shows no
effort choice, and the provider's default applies.

The `▌` bar marks the level Enter will select. Use Up/Down to move it.
Switching to a model with effort levels always asks which level to run, with
your current level highlighted when the new model has it.

When a new conversation starts on a model that does not offer the saved level,
it starts on the model's own default level. If the model names no default, it
starts on the nearest level it offers, never `off` while another level is
available. Your saved level stays as it is, so a model that offers it still
starts there.

Choosing a level saves it as the default for new conversations, except `max`.
`max` applies to the current conversation only, and new conversations keep the
level they had before. Vera says which of the two happened when you choose.

## Refresh or recover a connection

Switch model reports when a catalog needs a refresh or its latest refresh
failed. A failed refresh keeps the saved list when one is available. Press
Ctrl+R in Switch model to refresh all enabled catalogs that support refresh.

Choose **Refresh model catalog** from Manage models (the row under the list on
the browse page) to reload connected catalogs. For a ChatGPT subscription, Vera
asks OpenAI for the current model list using your sign-in. A brief overlay types catalogs refreshed, new
models, and any failures, then a tick. Press Escape to close it when no
dialog is open;
otherwise it clears after a few seconds. Another overlay waits its turn.
A model that has disappeared from its provider is
marked unavailable and cannot be selected. Switch model leaves it out unless
it is the running model; the model page and Edit favorites still list it so
you can remove it.
To change credentials or endpoints, use [Configure providers](first-run-setup.md).

When Vera starts while signed in to ChatGPT, it fetches the OpenAI Codex
model list once if the saved list is missing or came from an earlier Vera
build. The rows return without waiting for the daily refresh. A failed fetch
leaves the saved list untouched and writes `codex_catalog_start_fetch_failed`
to `runtime/logs/host.jsonl`.

Vera also refreshes connected catalogs in the background once a day, whether or
not the Models page is open. A refresh counts only when the request succeeds and
returns a non-empty list. A tracked model is dropped after two daily refreshes
in a row leave it out; tracked models are your favorites, the default model, and
the models an assignment names. A dropped default model or assigned model writes
one `model_dropped` line to `runtime/logs/host.jsonl`. The scan does not change
your favorites, assignments, current model, or a running conversation. A full
manual refresh holds the next background scan off for an hour. Miss history is
in `runtime/model-availability.json`; deleting that file only loses the history.
A provider you turned off is skipped by manual refresh, the daily scan, and
the start fetch; turn it on again to read its catalog.

The same daily scan refreshes the stored model details that supply a model's
display name, effort levels and context window when its provider listing does
not, and a manual provider refresh or `Refresh all` refreshes them too. When a
refresh changes a name or levels behind an id, connected clients see the new
values through the existing `model_settings` event without a restart. A model
with no effort levels shows no effort choice and sends no effort field.

Vera retries rate-limit, server, and dropped-connection failures up to six
times, waiting about 1, 2, 4, 8, 15, and 30 seconds. Other transient request
failures get up to two retries. Each wait varies at random by up to 20% either
way, so sessions that fail at the same moment do not all retry together. A
connection that drops while the model is still reasoning is retried too. If it
has streamed only reasoning for at least 5 minutes before the drop, Vera retries
one effort level lower when the model offers one, and says why. If a later
attempt is cut off the same way, Vera steps down again until no lower level is
available. The lower level lasts only for this request; the next request uses
the turn's effort again.
Once answer text has appeared, Vera keeps it and shows the error instead. If a
model sends nothing for 5 minutes, Vera treats that as a timeout and retries.
One model's retries stop about 10 minutes after its first failure: a retry
whose wait would run past that point does not start, and an attempt's 5-minute
silence limit is shortened to the time left. The request ends with the last
failure. A fallback model gets its own 10-minute window. Retry activity shows
the attempt and total attempt count, the time left before
the next attempt, and a short name for the failure. Once the next attempt runs
without a reply, it shows how long it has been silent instead. The TUI keeps
the turn's elapsed time on the same line. Press Escape to cancel at any point,
including while a request is stuck. Missing credentials or provider credit
need your attention and stop immediately. So does a spent subscription usage limit, such as an OpenAI Codex
plan's 5-hour or weekly window; the error says when it resets. Malformed tool
arguments can also be retried when no tool could have run. If retries fail,
Vera keeps the last partial response and shows the error.

### Configure an overload fallback

A `fallback` entry in the home configuration can name a backup on the same
provider:

```json
{
    "fallback": {
        "model": "your-backup-model",
        "after_failures": 3
    }
}
```

`after_failures` accepts 1, 2, or 3 consecutive rate-limit or server failures.
A spent subscription usage limit does not count, because the backup shares the
same account. Once selected, the backup stays active for the rest of the turn.
This setting is separate from the Subagents default list.

### Use a local model

[Connect a running local server](first-run-setup.md#connect-a-local-server),
then choose its model in Switch model. Vera does not install or download models.

A successful connection does not establish the model's context window or
reasoning controls. If the server omits those facts, context occupancy and
effort can remain unknown until configured or supplied by a supported mapping.
Thinking controls vary by server; do not assume every local model has the same
effort levels.

## Prompt caching

Providers keep the start of a request they have already processed and charge
less to reuse it. Vera keeps that start the same within a conversation and
sends each provider what it needs to find it again. There is nothing to set
up.

- The ChatGPT subscription gets the conversation's id as a cache key.
- Direct OpenAI connections send the conversation's id as a cache key, and
  usage reports cached input.
- Anthropic-style endpoints get cache markers on the system prompt, the tools,
  and the latest message.
- `anthropic/*` models through OpenRouter get cache markers too. Every OpenRouter
  request carries the conversation's id, so OpenRouter keeps the conversation
  on the same upstream provider.
- Other OpenAI-style providers cache on their own.

The [usage page](usage.md) counts cached input for every provider that reports
it, and cache writes where the provider reports those.

To change how long providers are asked to keep the cache, set
`prompt_cache.retention` in `config.json` to `short` (the default), `long`, or
`none` to send no cache hints at all:

```json
"prompt_cache": { "retention": "long" }
```

A provider you declare under `providers` may set `protocol` to `openai-chat`
or `anthropic-messages`, and it caches the way that protocol suggests. If your endpoint caches differently, give it its own `cache`
block:

```json
"providers": {
  "crows-nest": {
    "protocol": "openai-chat",
    "base_url": "https://crows-nest.example/v1",
    "cache": { "mode": "key", "usage": ["read", "write"] }
  }
}
```

`mode` is `key`, `automatic` or `none` for `openai-chat`, and `breakpoints`
or `none` for `anthropic-messages`. `usage` lists what the endpoint reports back: `read`,
`write`, both, or neither. `affinity_header` names a header
that carries the conversation's id, for a gateway that pins a conversation to
one server by it.

Each request to a provider you declare with `openai-chat` carries the header
`x-vera-role`, so a gateway can route by it. The value is `lead` for a turn of a
main session, `worker` for a turn of a subagent or project thread, and `chore`
for a side call such as the permission classifier, compaction, a title or a
model check. Providers that ship with Vera do not receive the header.

The same requests carry `x-session-id`, the conversation's id, with no `cache`
setting needed. A request that belongs to no session, such as a model check,
carries no `x-session-id`. When `affinity_header` is `x-session-id`, the header
is sent once.

### When the cache keeps missing

The included `vera.cache` extension warns once per conversation when the
provider keeps billing at full price input it had already cached:

```text
Prompt cache keeps missing: the last 20 calls to deepseek-flash re-read 1.4m tokens it had already cached (31% of their input).
```

It reads the cached input each reply reports and compares each call with the
one before it on the same model. A re-read is the part of a call's input,
up to the size of the previous call's input, that was not served from the
cache. A call is left out when it comes five minutes or more after the
previous one, when its input is less than 70% of the previous call's (as
after a compaction), or when the provider has never reported a cache hit.
The notice is for you only; it is not sent to the model.

By default it looks at the last 20 calls and warns when their re-reads are
at least 25% of their input and at least 250,000 tokens. To change that, find
`vera.cache` in `/extensions`, note its path in the details, and
add an explicit entry to the home's `config.json`:

```json
{
    "extensions": [{
        "path": "/absolute/path/to/extensions/cache",
        "enabled": true,
        "config": {
            "window_calls": 20,
            "min_share": 0.25,
            "min_tokens": 250000
        }
    }]
}
```

`window_calls` and `min_tokens` are whole numbers of 0 or more; `min_share` is
a number from 0 to 1. Set any of them to `0` to turn the warning off, or run
`/extension disable vera.cache`. A value out of range prevents the extension
from activating.

## Keyboard reference

The footer shows the action for the focused control. Typing or pasting from
any picker control moves into Search.

| Key | In Switch model | In the model page |
| --- | --- | --- |
| Enter on a model | Select it for the conversation. | Add or remove the favorite. |
| Ctrl+F | Add or remove the favorite. | |
| Ctrl+S | | Add or remove the favorite. |
| Ctrl+R | Refresh enabled refreshable catalogs. | Rename the highlighted model. |
| Ctrl+Y | | Verify the highlighted model. |
| Ctrl+K | | Open actions for the highlighted model. |
| Ctrl+G | Switch between Favorites and All connected, including during a search. | Move to the next scope: Favorites, Recommended, All connected. |
| Ctrl+D / Ctrl+U | Move half a page down / up. | Move half a page down / up. |
| Space in the list | | Fold or unfold a provider group. |
| Ctrl+A outside Search | | Show or hide extra variants. |
| Tab / Shift+Tab | | Move between controls. |

In Switch model, click the header scope chip or use Ctrl+G to change scope;
type to search, use Up/Down to move, and press Enter on a model to switch. In
the model page's Search, Left/Right move the caret and Space enters a space.
Arrows that have no action in the current control move focus to another
control.

Ctrl+K on a model opens actions for that model only: add or remove the
favorite, verify it, and request options where the provider has them. The
**Manage models** row under the list holds actions for the whole list:
refresh, **Edit favorites**, verify favorites, defaults, and provider
configuration. Opening Edit favorites does not change membership until you
make a choice there.

## Command-line reference

```sh
vera library list
vera library add "<provider>/<model>"
vera library add "<provider>/<model>" --verify
vera library remove "<provider>/<model>"
vera models refresh
```

Adding without `--verify` saves the reference without contacting the provider.
With `--verify`, Vera saves it only after the required tool-calling check passes.
Refreshing updates a running host's catalog, or the cache for the next host.
It covers a signed-in ChatGPT subscription along with your other providers and
reports each one. No TUI restart is needed.

The older `vera shortlist` spelling remains an alias for `vera library`.

The TUI model picker's scope, view, and sort persist under `model_picker` in
the home's `tui.json`. When favorites exist, Models and Switch model open on the
saved scope. Without favorites, they open on All connected without changing
the saved scope.
