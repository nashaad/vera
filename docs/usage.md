---
title: "Usage and cost"
description: "Review spending, tokens, and delegated work across saved conversations."
---

# Usage and cost

Run `/usage` to open Vera's local usage page in your browser. In the desktop
app, Usage opens as a page in the right pane with Reload and Open in your
browser. It reads the session files in your Vera home and summarizes past
work. For reminders and
approval during active work, use [conversation budgets](budgets.md).

![The usage page for the last 30 days: summary cards, daily spend and tokens by model, and a table of conversations](/images/usage-page.png)

Model calls recorded by [Python workflows](python-workflows.md) in the Vera
home count toward the summary cards, the charts, and the model list. They do
not appear as conversations in the table. The `/runs` page shows them per run.

The page is served locally by the helper started with your host. Opening it
leaves your conversation running.

The helper keeps the same address for your Vera home across host restarts,
so an open tab or a bookmark keeps working. The default home, the one Vera
uses when `VERA_HOME` is unset, is at `http://127.0.0.1:8372/`. Any other
home, such as a development trial, takes another free port on its first start
and keeps it; it never uses 8372, even when 8372 is saved for it. Chrome and
Firefox also reach the page at `http://vera.localhost:<port>/`; Safari needs
`127.0.0.1` or `localhost`. If something else holds a home's port when the
host starts, the helper uses a free port until the next host start, then asks
for its own port again. The port is saved in `runtime/annex.json` in the Vera
home; to change it, edit that file while the host is stopped.

## Check subscription limits

When ChatGPT is connected, the page asks the subscription service for your
current limits using Vera's saved sign-in. The Subscription limits section
shows the percentage left in each window and its reset time in your local
timezone. These limits cover the whole account, including work outside Vera.

The section refreshes once a minute while the overview is open. Changing the
report's time range or filters does not change subscription limits. They are
separate from recorded tokens and cost.

When a Codex model is selected, the terminal shows the 5-hour and weekly
percentages left on the row below the composer, on the left, for example
`5h 72% left · week 96% left`. While Vera is working, that row also shows what
it is doing and how to stop it. If the window is too narrow for both, the
limits step aside until the turn ends. The composer does not move either way.
The limits refresh once a minute. Open `/usage` for the reset times and the
full account limits. [Footer layout](footer.md) can move or hide them.

If the saved sign-in has expired, or the service returns no usable limits,
the section is hidden. Vera's normal connection flow handles sign-in and token
refresh. The local usage report remains available.

## Choose a time range

The page starts with the last seven days. Choose Today, 30 days, or All at the
top. All reads every session file and can take longer. Previously loaded ranges
can be reused more quickly.

The desktop Context window has a Session lifetime section for the open
conversation. It shows input tokens, output tokens, model calls and
compactions recorded in that conversation's session file. Input includes
cached and cache-write tokens. Include subagents starts off; turning it on
adds the conversations this one launched, but not forks. Open Usage opens this
page at the conversation's detail with All selected. A conversation with no
recorded calls shows zero.

### Read the summary

The summary cards cover the entire time range. Filters on the conversation
table do not change these totals.

| Card | Meaning |
| --- | --- |
| Spend | Reported billed cost plus available estimates, with unpriced calls counted separately. |
| Requests | Recorded model calls, including compaction, classification, and extension side questions when usage was saved. |
| Tokens | Input plus output tokens, with each shown separately. |
| Cache hit | Cached input as a proportion of input tokens. Cache writes appear beside it when a provider reported them. |
| Blended $ / M | Priced spending per million tokens. Blank when there are no tokens. |

Comparisons use the preceding window of the same length. All has no previous
window. Cache-hit change is measured in percentage points.

For ranges longer than Today, two charts show spending and tokens by model in
daily, weekly, or monthly buckets, with months as the coarsest bucket. The
model list beside each chart shows each route's amount and share; hover over a
chart or use the arrow keys to inspect a bucket. Tokens are input plus output
and include calls with no price, such as subscription models, so the models
that lead each chart can differ.

In the model tables, Spend share is each route's share of named spending;
unpriced routes show a dash instead of a percentage.

## Find a conversation

Filter the table by workspace, kind, or model. Model searches match model IDs,
not conversation titles. Choose a model from the list to restrict results to
that exact provider/model route; clear the field to include all models.

The table starts with the most recently active conversations first. Click a
column heading to sort: Last active starts newest first, numeric columns start
highest first, and names start A to Z. Click the same heading again to reverse
its order. Last active reflects the conversation's own latest call in the
selected window, or its file modification time if it has no calls in that
window. Child calls do not change the parent's
Last active. The table shows 25 rows per page. Tokens are this conversation's
own input plus output, shown separately from cost.

### Inspect delegated work

Click a conversation to see its own work and work it launched:

| Field | Includes |
| --- | --- |
| Calls and Own | This conversation's recorded calls and cost. |
| Tokens | This conversation's own input plus output. |
| Children | Work in conversations it launched. |
| Cost | Own and child work combined. |

The detail page includes models, tools, launched sessions, and the selected
conversation's calls. Child calls appear in Children and Models, rather than
in the parent's Calls list. Tokens on the conversation page cover this work,
including launched conversations. The transcript remains in Vera.

Use **Usage** to go back to the overview, or the back link to return one level.

## Reported, estimated, and unpriced costs

| Label | Meaning |
| --- | --- |
| Reported | Cost billed by the provider for that call. It does not change with list prices. |
| Estimated | Tokens multiplied by available route rates. OpenRouter uses current list rates; supported direct DeepSeek models use current published rates with a time-of-day discount. |
| Unpriced | No billed cost and no usable rate. Vera leaves the dollar amount blank. |
| Mixed | A row combines pricing states. The dollar figure contains the amounts Vera can calculate. |

Direct DeepSeek Flash and Pro estimates use the
[published DeepSeek rates](https://api-docs.deepseek.com/quick_start/pricing),
with half-price off-peak rates based on the call time in UTC. Chinese public
holidays are not tracked, so estimates can be high on those days. Current rates
also apply to older calls, so estimates are not historical invoices and can
change when rates change. Local models, unsupported DeepSeek models, and
subscription routes may be unpriced. The footer separates reported cost,
estimates, and unpriced calls. The Blended card says `reported / estimated`
when the window includes any estimate.

## If the page does not open

If the local helper, called the annex, is unavailable, `/usage` reports that
and asks you to restart the host. It does not start a replacement helper.

If the TUI itself says disconnected, use the
[host recovery instructions](troubleshooting.md#the-client-lost-its-host).
Opening usage normally does not disconnect the TUI.
