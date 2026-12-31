---
title: "Supply extension credentials"
description: "Use environment variables for secrets needed by an extension."
---

# Supply extension credentials

An extension can read a credential from the host environment through an
`{env:NAME}` reference. This keeps the value out of the configuration file.
Add the variable to the host environment before starting the host.

## Add an environment reference

Put the reference in the extension's `config` block. For example:

```json
{
  "extensions": [
    {
      "path": "/absolute/path/to/extensions/mcp",
      "config": {
        "servers": {
          "crow": {
            "command": ["crow-mcp-server"],
            "env": { "CROW_TREASURE_TOKEN": "{env:CROW_TREASURE_TOKEN}" }
          }
        }
      }
    }
  ]
}
```

Use exactly one reference as the whole value. `"Bearer {env:CROW_TREASURE_TOKEN}"`
is a literal string and is not expanded. Variable names start with a letter
or underscore and contain only letters, digits, and underscores.

## When the value is read

Vera resolves references from the host environment just before loading the
extension. The extension receives the resolved configuration; diagnostics
that display stored configuration retain the reference.

The host environment is `machine/env` in the Vera home, not the shell you
launch from. When that file is first created, every variable an `{env:NAME}`
reference names is copied from the launching shell. A reference added later
needs its variable added to the file, then a host restart. See
[Where the host runs and what it sees](runtime-and-worktrees.md#where-the-host-runs-and-what-it-sees).

## References in other settings

A whole-value reference also works in these home `config.json` fields:

- `providers.<id>.base_url` and `provider_endpoints.<id>`.
- `model_feed_url` and `curated_models_url`.
- `hooks[].argv` arguments after the executable name.

The variable must hold the complete URL or argument. The host resolves it when
using the setting; a missing or empty variable names the variable and setting.
A missing hook argument prevents that hook from starting and follows the
normal [hook failure behavior](hooks.md#when-a-hook-fails). Vera does not write
the resolved value back to config. The hook or network service receives the
value and may handle or record it itself.

A referenced URL can include query credentials or HTTP Basic userinfo. Basic
userinfo cannot be combined with a provider's `Authorization` header. For a
referenced URL, Vera refuses feed or catalog responses that echo the URL or
recognized credentials rather than caching them. Provider catalog refreshes
retain the saved list after a failure or host restart when the resolved URL is
unchanged. If the reference is missing, the list saved for that reference
remains available; changing the resolved URL does not reuse the previous URL's
list.

Model provider keys use the provider credential store or their existing
environment variables. Web-search keys use the search credential store or
`BRAVE_API_KEY` and `EXA_API_KEY`; neither has a key field in `config.json`.

## Diagnose a missing variable

An unset or empty variable prevents that extension from loading. Other
extensions can still load. The startup note and host log identify the
variable and its configuration path, without including the resolved secret.
A missing feed or provider URL used for discovery is recorded in
`runtime/logs/host.jsonl`; the host keeps its existing cache or fallback.

```sh
grep host_startup_extension_failed ~/.vera/runtime/logs/host.jsonl
```

Add the named variable to `machine/env` in the Vera home, then restart the
host.

## Literal credentials and unsupported references

Vera warns about literal values with recognized credential prefixes such as
`ghp_`, `github_pat_`, `sk-`, `xoxb-`, or `AKIA`. The warning identifies the
configuration path and prefix, not the full value. It does not block loading.
Values supplied through environment references do not trigger that warning.

Only the exact lowercase `{env:NAME}` form resolves. Malformed forms such as
`{env:}` or `{ENV:NAME}` remain literal text.

## Plugin MCP servers

A plugin's MCP servers take literal `env` and `headers`. A server with
`{env:NAME}` anywhere in its configuration is skipped, because the host would
expand the reference from its own environment. An HTTP server can sign in with
OAuth instead: declare `auth: "oauth"`, then use the plugin page or
`/mcp-login`, and the token is kept under `machine/extension-data/vera.mcp/`
rather than in the plugin. A literal credential warning can name a plugin MCP
value, but replacing it in the plugin declaration with a reference skips the
server. Put any other credential in the home `vera.mcp` configuration to keep
the reference support described above.
