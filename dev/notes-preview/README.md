# Notes preview

From this directory, install dependencies and build the standalone page.

```sh
bun install --frozen-lockfile
bun run build
NODE_PATH="$PWD/node_modules" bun run start
```

The server prints a local URL. Its default database is an ignored SQLite file in this directory. Set `NOTES_DB` to select a different database.

The navigation checks use Python Playwright and local Chrome. Each browser trial starts a server with a temporary database.

```sh
NODE_PATH="$PWD/node_modules" python3 check_navigation.py
```
