---
title: "Installation and upgrades"
description: "Install Vera from a release download or a checkout."
---

# Installation and upgrades

Install Vera from a release download, which needs nothing else installed, or
from its source checkout. The desktop app requires an installed `vera` command
and does not install it on launch.

## Install a release

Releases are tagged `v<version>`, and alpha and beta builds are GitHub pre-releases.

Each GitHub release has one file per platform:

| Platform | File |
|---|---|
| macOS, Apple silicon | `vera-darwin-arm64.tar.gz` |
| macOS, Intel | `vera-darwin-x64.tar.gz` |
| Linux x64 (glibc) | `vera-linux-x64.tar.gz` |
| Linux arm64 (glibc) | `vera-linux-arm64.tar.gz` |

Run the installer. It finds the newest published release, pre-releases
included, picks the file for your platform, checks that the release is signed
with a Vera release key and that the file has the signed SHA-256 sum, and
installs it:

```sh
curl -fsSL https://raw.githubusercontent.com/nashaad/vera/main/scripts/install.sh | sh
```

To install a file you already downloaded, pass it to the script:

```sh
sh install.sh ~/Downloads/vera-darwin-arm64.tar.gz
```

Set `VERA_VERSION` to install a version other than the newest, and
`VERA_INSTALL_PREFIX` to install somewhere other than `~/.local`. Without
`VERA_VERSION`, the installer asks the GitHub API for the newest release; if
that request fails, set `VERA_VERSION` to install a specific version.
`VERA_RELEASES_API` overrides the release-list URL, and
`VERA_RELEASES_DOWNLOAD_BASE` overrides the release download base used for the
platform archive and the release's signed checksum list. The default download base is
`https://github.com/nashaad/vera/releases/download`; both variables can be set
when using a release mirror. A mirror must also carry `SHA256SUMS` and
`SHA256SUMS.sig`. The release includes its own runtime, so Bun and
Node are not needed. Installing
the same release again leaves it in place, and installing a newer one keeps
the previous release for [`vera rollback`](installed-command.md).

### Add the desktop app on macOS

After it installs `vera`, the installer asks `Also install the Vera desktop app? [Y/n] `,
and Enter answers yes. It reads the answer from the terminal rather than from
the script, so the question works when the script arrives through `curl | sh`.
With no terminal to ask on, it skips the app and prints how to add it later.

`VERA_DESKTOP` answers ahead of time: `yes` installs the app, `no` skips it
without asking, and `ask`, the default, asks. Any other value stops the
installer before it changes anything. On Linux the installer says the desktop
app is not available yet, and `VERA_DESKTOP=yes` fails there once `vera` is
installed. The desktop app finds Vera only in `~/.local`, so when
`VERA_INSTALL_PREFIX` names another directory the installer installs `vera`,
skips the app without a question, and `VERA_DESKTOP=yes` fails. A release that
has no desktop app yet is skipped without a question, and `VERA_DESKTOP=yes`
fails against it. Installing from a file you downloaded skips the app, because
the app comes from a release download; run the installer without a file to add
it.

The app comes from the same release as `vera`. Each macOS platform has two more
files in the release, both in its signed checksum list: `vera-desktop-darwin-<arch>.tar.gz`,
the desktop code built for that release's host, and
`vera-desktop-shell-darwin-<arch>.tar.gz`, which holds `Vera.app`. The
installer checks both sums and the code's host build before it writes anything.
It puts the code under `share/vera/desktop/` in the install prefix, puts
`Vera.app` in `/Applications` when you can write there and otherwise in
`~/Applications`, clears the macOS quarantine flag on what it installs, and
opens the app. It never uses `sudo`.

An existing `Vera.app` that is not the Vera desktop app is left alone, and the
installer prints its path. An existing Vera desktop app is replaced, and put
back if the replacement fails. While Vera is running the installer does not
replace it: it asks you to quit Vera and run the installer again. When the
desktop step fails for any reason, the `vera` command stays installed and the
installer exits with status 1.

### Release signatures

Each release has a `SHA256SUMS` file that names its version and the SHA-256 sum
of every archive, and `SHA256SUMS.sig`, a signature over that file. The private
key is not on GitHub. The matching public keys are built into Vera and written
in the installer scripts, so being able to publish a release is not enough to
have it installed.

The installer and `vera update` refuse a release that is not signed, whose
signature matches no built-in key, or whose signed list names another version.
They download no archive from it. An archive that does not match its signed sum
is deleted. No setting turns the check off or adds a key. The `.sha256` files in
a release are for Vera 0.1.0-alpha.4 and earlier, which check nothing else.

`install.sh` needs `openssl` for the check. macOS includes it; on Linux install
your distribution's `openssl` package if it is missing. A file you pass to the
installer yourself is not checked for a signature. The installer checks it
against a `.sha256` file beside it when there is one.

To check a downloaded release by hand, save the public key from
`scripts/install.sh` as `vera-release.pub.pem`, then run:

```sh
openssl dgst -sha256 -verify vera-release.pub.pem -signature SHA256SUMS.sig SHA256SUMS
shasum -a 256 vera-darwin-arm64.tar.gz
```

The first command prints `Verified OK`. The first line of `SHA256SUMS` must be
`# Vera release <version>` for the version you meant to download, and the sum
from the second command must be the one it lists for that file.

#### Sign a release

The release workflow makes a draft. On the machine that holds the private key,
from a checkout with `gh` signed in:

```sh
bun run release:sign 0.1.0 --key PATH-TO-PRIVATE-KEY
```

It downloads the archives from the workflow run that built the version, refuses
to continue if the release page holds different files, signs the list and adds
both files to the release. Then publish the draft. Archives added by hand cannot
be signed; they must come from the workflow run.

#### Set the release keys

A key is RSA with 4096 bits. Create it on a machine you control, with a long
passphrase, outside any repo:

```sh
umask 077
openssl genpkey -algorithm RSA -pkeyopt rsa_keygen_bits:4096 -aes-256-cbc -out vera-release.pem
openssl pkey -in vera-release.pem -pubout -out vera-release.pub.pem
```

Make a second pair the same way, as `backup.pem` and `backup.pub.pem`, and keep
it somewhere else. `bun run release:keys set vera-release.pub.pem backup.pub.pem`
writes both public keys into Vera and both installers. Commit that change before
tagging a release. Either key can sign. An installed Vera
accepts only the keys it was built with, so a new key must ship in a release
signed with an old one before the old key is dropped. If every private key is
lost, installs cannot update and people have to run the installer again. The
release workflow stops when no key is set.

## Install from a checkout

Installing a release from a checkout requires Go 1.24 or later as well as
Bun. A downloaded release does not require Go. From the checkout's root
directory:

```sh
bun install
bun run install:local
```

The release is installed under `~/.local/share/vera/`. Its launcher is
`~/.local/bin/vera`.

### The desktop app on macOS

On macOS `bun run install:local` also builds the desktop app from the checkout
and installs it. It builds the desktop package for the same build as the host
and puts it under `share/vera/desktop/` in the install prefix before the host
build becomes current, so the app never finds a current build without its
package. The package's version is the checkout's product version.

`Vera.app` goes in the folder the installer script uses: `/Applications` when
you can write there, otherwise `~/Applications`, and `VERA_INSTALL_APPLICATIONS`
names another folder. When there is no `Vera.app`, the command installs one.
When the installed shell is older than the package needs, it replaces the
shell. Otherwise it leaves the installed `Vera.app` as it is, the same as
`vera update`. It writes the same install record the installer script writes, so
the desktop app and `vera update` find the app afterwards. It never opens the
app. It prints the app path it installed, replaced or kept.

A `Vera.app` that is not the Vera desktop app is left alone and the command
prints why. When the app needs replacing while Vera is running, the command
does not replace it. The package and the host build are still installed, and the
command prints a line asking you to quit Vera and run it again. When the desktop step fails for any
reason, the host install is not undone or blocked. The command prints the
reason after the host install finishes and exits with status 1.

`bun run install:local --no-desktop` skips the desktop app. On Linux the command
installs the host only and prints nothing about the desktop. The desktop app
finds Vera only in `~/.local`, so the desktop step runs only for that prefix.
With `--prefix` naming any other directory the command installs the host, skips
the app, prints `The desktop app needs Vera in ~/.local; it was not installed.`
and exits with status 0, the same as the installer script.

### Update only the desktop app

`bun run install:local --desktop-only` builds the desktop app from the checkout
for the host build that `current` names and installs it without touching the
host: no release is packed, `current` does not move and no host stops. It runs on
macOS for the `~/.local` prefix only.

The new package goes beside the installed ones for that build, with a newer
desktop version. The command adds `.local.1` to the newest installed version,
such as `0.1.0-alpha.2.local.1`, and each later run counts it up. With no
package for the build yet, the package takes the build's product version. An
open Vera window relaunches into the new package and reopens the conversation it
showed, with its composer draft. Older packages for the build that no running
window uses are removed.

The desktop app and the host must speak the same protocol. When the checkout's
`src/host/protocol.ts`, `src/engine/protocol.ts` or `src/engine/host-protocol.ts`
differs from the installed build's, the command installs nothing, names the
files, says to run `bun run install:local` to update both, and exits with
status 1. When the new package needs a newer `Vera.app`, the command replaces the
app first; while Vera is running it installs nothing and asks you to quit Vera
and run it again. `--desktop-only` cannot be combined with `--no-desktop` or
`--force`.

### Add the launcher to PATH

The release installer adds the install prefix's `bin` directory to your PATH
when that directory is not already on PATH. It chooses a startup file from the
shell named by `SHELL`: zsh uses `.zshrc` in `ZDOTDIR`, or in your home directory when
`ZDOTDIR` is unset; bash uses `.bashrc` and, on macOS, the first existing file
among `.bash_profile`, `.bash_login` and `.profile`, or creates `.bash_profile`
when none exists; fish uses
`$XDG_CONFIG_HOME/fish/conf.d/vera.fish`, or
`~/.config/fish/conf.d/vera.fish` when `XDG_CONFIG_HOME` is unset. Other shells
use `~/.profile`.

Vera appends a marked block that can be removed during uninstall. It does not
add a second block if one is already present. If the startup file cannot be
written, or the bin path cannot safely be placed inside a double-quoted shell
string, the installer prints a manual `export PATH` command instead. Set
`VERA_NO_MODIFY_PATH=1` to skip startup-file edits and print the manual command.

After the desktop app step, the installer reports the startup file it changed
and how to activate the change. Open a new terminal, or source the file in the
current shell. For `.profile`, use `. ~/.profile`.

Installation from a checkout with `bun run install:local` does not edit startup
files. If needed, add its launcher directory to your startup file manually:

```sh
export PATH="$HOME/.local/bin:$PATH"
```

### Check the installation

```sh
command -v vera
vera --version
vera --help
```

The first command should identify `~/.local/bin/vera`. If it names another
installation, correct PATH before continuing. Help needs no provider or
running host.

Change to your repo directory, run `vera`, and follow
[Getting started](getting-started.md).

## Uninstall

Run the uninstall script from a terminal:

```sh
curl -fsSL https://raw.githubusercontent.com/nashaad/vera/main/scripts/uninstall.sh | sh
```

The script lists the installed launcher, release files, Vera desktop app and
Vera home that it found, with their sizes, then asks before removing them. The
home is `~/.vera` unless `VERA_HOME` names another location. The install prefix
is `~/.local` unless `VERA_INSTALL_PREFIX` names another location. On macOS the
script checks the desktop install record, or looks in `/Applications` and
`~/Applications` when the record or its app is missing. It leaves an app that
is not Vera in place. If `VERA_HOME` is a symlink, the script stops and asks
you to use its actual directory instead. It refuses the filesystem root, your
home directory, and any ancestor of your home directory.

The script asks all questions before stopping anything. It offers to back up
the Vera home, defaulting to yes, and requires an answer on whether to include
provider sign-ins from `machine/auth.json`. It asks where to save the backup,
with your home folder as the default. A backup directory can start with `~` or
`~/`.

The script then quits the desktop app and stops the host. If it cannot confirm
that the host stopped, nothing is removed. If the host is waiting for running
turns, run the script again after it stops. After stopping the host, the script
creates the backup before removing anything. If backup creation fails, nothing
is removed; the host starts again the next time you run `vera`. The user-only
`vera-backup-<date>-<time>.tar.gz` archive has a README describing its contents
and restoration. Other home files can contain secrets even when sign-ins are
excluded.

Without an interactive terminal, uninstall requires `VERA_UNINSTALL=yes`. It
then backs up the home including sign-ins by default, unless
`VERA_UNINSTALL_BACKUP=no` disables the backup. `VERA_UNINSTALL_BACKUP_DIR`
sets the backup location in either mode and is the interactive default.

Uninstall removes the listed launcher, release files, desktop app and home. It
also removes the marked PATH block from home-directory startup files and those
in the current `ZDOTDIR` and `XDG_CONFIG_HOME`. It deletes the fish `vera.fish`
file when it is empty afterward, and preserves any other content in every
startup file. To remove a block from an earlier custom directory, set the
corresponding variable to that directory when running uninstall. It leaves
macOS preferences and saved application state at
`~/Library/Preferences/dev.vera.desktop.plist` and
`~/Library/Saved Application State/dev.vera.desktop.savedState` when present,
and reports those paths and the backup path.

## Upgrade

From an installed release, run:

```sh
vera update
```

It installs the newest published release, after checking its
[signature](#release-signatures), and prints its release notes first.
`vera update <version>` installs a named version, and `vera update --check`
reports the running and newest versions without installing anything.
`vera update --download-only` fetches the release and stops before switching.
On macOS the update moves the host and the desktop app together, and replaces
`Vera.app` when the new desktop package needs a newer one. It waits for running
sessions to finish, and a failed or interrupted update leaves either the whole
previous version or the whole new one. A checkout or development instance is
refused; update that install with `bun run install:local` instead. See
[Update from a release](installed-command.md#update-from-a-release).

From the checkout containing the version you want, run the same installation
commands. Vera verifies the release before activating it. With no host running,
the release becomes active at once. From a terminal, an install with a host
on another build waits for running turns, stops the host and activates the
release; the next `vera` starts the new host if no host has been restarted. Inside a Vera session, or with `VERA_HOT_UPDATE=1`, the host
instead hands off to the new build after running turns end. A command inside a
session returns when the host accepts the handoff. A test `--prefix` is refused
unless `VERA_HOME` selects a private home, and the daily prefix is refused when
`VERA_HOME` selects another home; see
[Activate a new release](installed-command.md#activate-a-new-release).

The installer asks a reachable host to stop. When it cannot confirm the host
from the lockfile, or the host does not answer, the host keeps running, current
stays where it was, and the install says why. Run `vera host stop` once to stop
that host, then install again. An install never starts a second host next to a
live one.

The installed command runs the activated release. Editing checkout files or
restarting the TUI does not install those edits. See
[The installed command](installed-command.md).

## Test a checkout without upgrading

From a worktree, run:

```sh
bun run dev:tui
```

This uses a private development home instead of daily data. See
[Development instances](runtime-and-worktrees.md) for status and cleanup.
