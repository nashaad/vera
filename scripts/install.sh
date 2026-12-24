#!/bin/sh
# Installs a packed Vera release tarball into PREFIX/share/vera/releases/<build-id>,
# points current at it, keeps the previous release as known-good, and writes
# PREFIX/bin/vera. Same layout as src/release/activate.ts.
#
#   curl -fsSL https://raw.githubusercontent.com/nashaad/vera/main/scripts/install.sh | sh
#   sh install.sh ./vera-darwin-arm64.tar.gz
#
# VERA_VERSION=1.2.3 selects a release; VERA_INSTALL_PREFIX overrides ~/.local.
# VERA_DESKTOP=ask|yes|no (default ask) controls the macOS desktop app step.
# VERA_NO_MODIFY_PATH=1 leaves shell startup files unchanged.
# Test seams: VERA_INSTALL_TTY (default /dev/tty), VERA_INSTALL_APPLICATIONS
# (default /Applications) and VERA_INSTALL_NO_OPEN (skip opening the app).
set -eu

repo=${VERA_REPO:-nashaad/vera}

die() {
    echo "vera install: $*" >&2
    exit 1
}

need() {
    command -v "$1" >/dev/null 2>&1 || die "required command not found: $1"
}

desktop=${VERA_DESKTOP:-ask}
case "$desktop" in
    ask | yes | no) ;;
    *) die "VERA_DESKTOP must be ask, yes or no, not '$desktop'" ;;
esac

platform() {
    case "$(uname -s)" in
        Darwin) os=darwin ;;
        Linux) os=linux ;;
        *) die "unsupported OS: $(uname -s)" ;;
    esac
    case "$(uname -m)" in
        arm64 | aarch64) arch=arm64 ;;
        x86_64 | amd64) arch=x64 ;;
        *) die "unsupported architecture: $(uname -m)" ;;
    esac
    if [ "$os" = linux ] && ldd --version 2>&1 | grep -qi musl; then
        die "musl Linux is not supported; Vera needs glibc"
    fi
    echo "vera-$os-$arch"
}

sha256_of() {
    if command -v sha256sum >/dev/null 2>&1; then
        sha256sum "$1" | awk '{print $1}'
    elif command -v shasum >/dev/null 2>&1; then
        shasum -a 256 "$1" | awk '{print $1}'
    else
        die "required command not found: sha256sum or shasum"
    fi
}

download() {
    if command -v curl >/dev/null 2>&1; then
        curl -fsSL --retry 3 -o "$2" "$1"
    elif command -v wget >/dev/null 2>&1; then
        wget -q -O "$2" "$1"
    else
        die "required command not found: curl or wget"
    fi
}

# The public keys that may sign a release. scripts/release-keys.ts writes them.
release_keys() {
    cat <<'VERA_RELEASE_KEYS'
VERA_RELEASE_KEYS
}

# Downloads the checksum list of the release at $base and stops unless a release key signed it for $version.
fetch_signed_sums() {
    need openssl
    signed_sums="$work/SHA256SUMS"
    mkdir "$work/keys"
    release_keys | (cd "$work/keys" && awk '/BEGIN PUBLIC KEY/ { n++ } n { print > (n ".pem") }')
    [ -f "$work/keys/1.pem" ] || die "this installer has no release signing key, so it cannot check a download"
    for part in SHA256SUMS SHA256SUMS.sig; do
        download "$base/$part" "$work/$part" ||
            die "could not download $base/$part. Vera $version may not be signed, so it was not installed"
    done
    signed=no
    for key in "$work/keys"/*.pem; do
        if openssl dgst -sha256 -verify "$key" -signature "$signed_sums.sig" "$signed_sums" >/dev/null 2>&1; then
            signed=yes
        fi
    done
    [ "$signed" = yes ] || die "the signature on Vera $version does not match a Vera release key, so it was not installed"
    [ "$(head -n 1 "$signed_sums")" = "# Vera release $version" ] ||
        die "the signed checksum list is not for Vera $version, so it was not installed"
}

# The signed sum of a release file, or nothing when the release does not have it.
signed_sum() {
    awk -v name="$1" '$2 == name { print $1; exit }' "$signed_sums"
}

latest_version() {
    api=${VERA_RELEASES_API:-https://api.github.com/repos/$repo/releases?per_page=1}
    download "$api" "$work/release.json" 2>/dev/null ||
        die "could not resolve the latest release; set VERA_VERSION to install a specific version"
    tag=$(awk '
        {
            if (match($0, /"tag_name"[[:space:]]*:[[:space:]]*"[^"]*"/)) {
                value = substr($0, RSTART, RLENGTH)
                sub(/^"tag_name"[[:space:]]*:[[:space:]]*"/, "", value)
                sub(/"$/, "", value)
                if (value ~ /^[A-Za-z0-9._+-]+$/) print value
                exit
            }
        }' "$work/release.json")
    version=${tag#v}
    [ -n "$version" ] ||
        die "could not resolve the latest release; set VERA_VERSION to install a specific version"
    echo "$version"
}

# The check `vera update` and `vera reset` make before a build becomes current: `vera self-check` starts the build's host
# in a throwaway home and stops it again. It runs in a subshell under a time limit that stops the whole process tree.
release_starts() (
    export VERA_NO_FALLBACK=1
    kill_tree() {
        kill -STOP "$1" 2>/dev/null || return 0
        for child in $(ps -A -o pid= -o ppid= 2>/dev/null | awk -v p="$1" '$2 == p { print $1 }'); do kill_tree "$child"; done
        kill -9 "$1" 2>/dev/null || true
    }
    [ -x "$1" ] || exit 1
    # VERA_HOME points at an empty folder too, so a build that does not know the command never touches the user's home.
    check_home=$(mktemp -d "${TMPDIR:-/tmp}/vera-check-XXXXXX" 2>/dev/null) || exit 1
    trap 'rm -rf "$check_home"' EXIT
    export VERA_HOME="$check_home"
    "$1" self-check </dev/null >/dev/null 2>&1 &
    pid=$!
    (
        nap=""
        trap 'if [ -n "$nap" ]; then kill "$nap" 2>/dev/null; fi; exit 0' TERM
        sleep 240 &
        nap=$!
        wait "$nap"
        kill_tree "$pid"
    ) </dev/null >/dev/null 2>&1 &
    watcher=$!
    code=0; wait "$pid" 2>/dev/null || code=$?
    kill "$watcher" 2>/dev/null || true
    wait "$watcher" 2>/dev/null || true
    exit "$code"
)

link_release() {
    temporary="$share/.$1.$$"
    rm -f "$temporary"
    ln -s "releases/$2" "$temporary"
    # Plain mv onto a link to a directory moves into it: -T is GNU, -h is BSD.
    mv -fT "$temporary" "$share/$1" 2>/dev/null || mv -fh "$temporary" "$share/$1"
}

# Desktop app (macOS). A failure here leaves the installed vera command as it is.

desktop_fail() {
    echo "vera install: $*" >&2
    echo "The vera command is installed. The desktop app was not changed." >&2
    exit 1
}

json_text() {
    plutil -extract "$2" raw -o - "$1" 2>/dev/null
}

json_type() {
    plutil -type "$2" "$1" 2>/dev/null
}

# A plain relative path: no empty, dot or dot-dot parts, no backslash, no trailing slash.
safe_relative_path() {
    case "$1" in
        "" | /* | *\\* | . | .. | ./* | */. | ../* | */.. | */./* | */../* | */ | *//*) return 1 ;;
    esac
}

# Sets package_version on success and package_problem on failure.
check_package() {
    package_version=""
    package_problem=""
    package_manifest="$1/desktop-package.json"
    if [ ! -f "$package_manifest" ] || [ -L "$package_manifest" ]; then
        package_problem="has no desktop-package.json"
        return 1
    fi
    if [ "$(wc -c <"$package_manifest" | tr -d ' ')" -gt 65536 ]; then
        package_problem="has a desktop-package.json larger than 65536 bytes"
        return 1
    fi
    if [ "$(json_type "$package_manifest" layout_version)" != integer ] ||
        [ "$(json_text "$package_manifest" layout_version)" != 1 ]; then
        package_problem="has an unsupported desktop-package.json layout_version"
        return 1
    fi
    candidate=$(json_text "$package_manifest" desktop_version) || candidate=""
    case "$candidate" in
        "" | *[!0-9A-Za-z.+-]*)
            package_problem="has an invalid desktop_version"
            return 1
            ;;
    esac
    if [ "$(json_type "$package_manifest" desktop_version)" != string ] ||
        ! printf '%s\n' "$candidate" | grep -Eq '^(0|[1-9][0-9]*)\.(0|[1-9][0-9]*)\.(0|[1-9][0-9]*)(-[0-9A-Za-z-]+(\.[0-9A-Za-z-]+)*)?(\+[0-9A-Za-z-]+(\.[0-9A-Za-z-]+)*)?$'; then
        package_problem="has an invalid desktop_version"
        return 1
    fi
    if [ "$(json_type "$package_manifest" host_build_id)" != string ] ||
        [ "$(json_text "$package_manifest" host_build_id)" != "$build_id" ]; then
        package_problem="is not built for the installed host build $build_id"
        return 1
    fi
    entry=$(json_text "$package_manifest" entry) || entry=""
    if [ "$(json_type "$package_manifest" entry)" != string ] || ! safe_relative_path "$entry"; then
        package_problem="has an unsafe entry path"
        return 1
    fi
    entry_path="$1/$entry"
    if [ ! -f "$entry_path" ] || [ -L "$entry_path" ]; then
        package_problem="has no entry file $entry"
        return 1
    fi
    physical_root=$(cd "$1" && pwd -P) || physical_root=""
    physical_entry=$(cd "$(dirname "$entry_path")" && pwd -P) || physical_entry=""
    case "$physical_entry/" in
        "$physical_root"/*) [ -n "$physical_root" ] || return 1 ;;
        *)
            package_problem="has an entry outside the package"
            return 1
            ;;
    esac
    package_version=$candidate
}

is_vera_shell() {
    [ -d "$1" ] && [ ! -L "$1" ] || return 1
    [ "$(json_text "$1/Contents/Info.plist" CFBundleIdentifier)" = dev.vera.desktop ] || return 1
    [ "$(json_type "$1/Contents/Resources/vera-shell.json" shell_api)" = integer ]
}

# 0 not running, 1 running, 2 could not tell.
shell_running() {
    running_physical=$(cd "$1" && pwd -P) || return 2
    process_executables >"$work/processes" || return 2
    if awk -v logical="$1" -v physical="$running_physical" '
        index($0, logical "/Contents/") == 1 || index($0, physical "/Contents/") == 1 { found = 1; exit }
        END { exit !found }
    ' "$work/processes"; then
        return 1
    fi
    return 0
}

refuse_if_running() {
    running_state=0
    shell_running "$1" || running_state=$?
    case "$running_state" in
        0) ;;
        1) desktop_fail "Vera is running. Quit Vera and run the installer again." ;;
        *) desktop_fail "could not tell whether Vera is running. Quit Vera and run the installer again." ;;
    esac
}

archive_is_plain() {
    tar -tzf "$1" 2>/dev/null | awk '
        /^\// || /(^|\/)\.\.(\/|$)/ { bad = 1 }
        END { exit bad }'
}

copy_tree() {
    if command -v ditto >/dev/null 2>&1; then
        ditto "$1" "$2"
    else
        cp -Rp "$1" "$2"
    fi
}

# Sets answer to yes, no or none (no usable terminal).
ask_desktop() {
    answer=none
    terminal=${VERA_INSTALL_TTY:-/dev/tty}
    if ! ( : <"$terminal" ) 2>/dev/null; then
        return 0
    fi
    exec 3<"$terminal"
    printf 'Also install the Vera desktop app? [Y/n] '
    while read -r reply <&3; do
        case "$reply" in
            "" | [Yy] | [Yy][Ee][Ss]) answer=yes; break ;;
            [Nn] | [Nn][Oo]) answer=no; break ;;
        esac
        printf 'Please answer y or n. Also install the Vera desktop app? [Y/n] '
    done
    exec 3<&-
    if [ "$answer" = none ]; then
        echo
    fi
}

install_desktop_package() {
    host_dir="$share/desktop/$build_id"
    mkdir -p "$host_dir"
    staged_package=$(mktemp -d "$host_dir/.tmp-$$-XXXXXX")
    chmod 755 "$staged_package"
    tar -xzf "$desk/$package_asset" -C "$staged_package" || desktop_fail "could not unpack $package_asset"
    check_package "$staged_package" || desktop_fail "$package_asset $package_problem"
    package_dir="$host_dir/$package_version"
    if [ -d "$package_dir" ] && check_package "$package_dir"; then
        echo "Desktop package $package_version is already installed"
        rm -rf "$staged_package"
        staged_package=""
        return 0
    fi
    check_package "$staged_package" || desktop_fail "$package_asset $package_problem"
    xattr -dr com.apple.quarantine "$staged_package" 2>/dev/null || true
    rm -rf "$package_dir"
    mv "$staged_package" "$package_dir" || desktop_fail "could not install the desktop package into $package_dir"
    staged_package=""
}

install_desktop_app() {
    mkdir -p "$apps" || desktop_fail "could not create $apps"
    staged_app="$apps/.Vera.app.new-$$"
    rm -rf "$staged_app"
    xattr -dr com.apple.quarantine "$desk/shell/Vera.app" 2>/dev/null || true
    copy_tree "$desk/shell/Vera.app" "$staged_app" || desktop_fail "could not write to $apps"
    if [ -e "$dest_app" ] || [ -L "$dest_app" ]; then
        refuse_if_running "$dest_app"
        aside_app="$apps/.Vera.app.old-$$"
        rm -rf "$aside_app"
        mv "$dest_app" "$aside_app" || {
            aside_app=""
            desktop_fail "could not move the existing $dest_app aside"
        }
    fi
    if ! mv "$staged_app" "$dest_app"; then
        if [ -n "$aside_app" ]; then
            mv "$aside_app" "$dest_app" && aside_app=""
        fi
        desktop_fail "could not place $dest_app"
    fi
    staged_app=""
    if [ -n "$aside_app" ]; then
        rm -rf "$aside_app" || echo "Could not remove the previous app at $aside_app" >&2
        aside_app=""
    fi
}

write_desktop_record() {
    record="$share/desktop/installed.json"
    escaped=$(printf '%s' "$dest_app" | sed -e 's/\\/\\\\/g' -e 's/"/\\"/g')
    printf '{"layout_version": 1, "app_path": "%s"}\n' "$escaped" >"$record.$$.tmp"
    mv -f "$record.$$.tmp" "$record"
}

install_desktop() {
    [ "$desktop" != no ] || return 0
    case "$(uname -s)" in
        Darwin) ;;
        Linux)
            if [ "$desktop" = yes ]; then
                echo "The Vera desktop app is not available on Linux yet." >&2
                exit 1
            fi
            echo "The Vera desktop app is not available on Linux yet."
            return 0
            ;;
        *) return 0 ;;
    esac
    if [ "${prefix%/}" != "${HOME:?HOME is not set}/.local" ]; then
        if [ "$desktop" = yes ]; then
            echo "The desktop app needs Vera in ~/.local; it was not installed." >&2
            exit 1
        fi
        echo "The desktop app needs Vera in ~/.local; it was not installed."
        return 0
    fi
    if [ -z "${base:-}" ]; then
        if [ "$desktop" = yes ]; then
            desktop_fail "the desktop app comes from a release download. Run the installer without a file to add it."
        fi
        echo "The desktop app comes from a release download. Run the installer without a file to add it."
        return 0
    fi
    target=${asset#vera-}
    target=${target%.tar.gz}
    package_asset="vera-desktop-$target.tar.gz"
    shell_asset="vera-desktop-shell-$target.tar.gz"
    desk="$work/desktop"
    mkdir -p "$desk"
    if [ -z "$(signed_sum "$package_asset")" ]; then
        if [ "$desktop" = yes ]; then
            echo "This release has no desktop app yet. The vera command is installed." >&2
            exit 1
        fi
        echo "This release has no desktop app yet. The vera command is installed."
        return 0
    fi
    if [ "$desktop" = ask ]; then
        ask_desktop
        case "$answer" in
            yes) ;;
            no) return 0 ;;
            *)
                echo "To add the desktop app later, run the installer again with VERA_DESKTOP=yes."
                return 0
                ;;
        esac
    fi
    command -v plutil >/dev/null 2>&1 || desktop_fail "required command not found: plutil"

    system_apps=${VERA_INSTALL_APPLICATIONS:-/Applications}
    if [ -d "$system_apps" ] && [ -w "$system_apps" ]; then
        apps=$system_apps
    else
        apps="${HOME:?HOME is not set}/Applications"
    fi
    case "$apps" in
        /*) ;;
        *) desktop_fail "the Applications directory must be an absolute path: $apps" ;;
    esac
    dest_app="$apps/Vera.app"
    if [ -e "$dest_app" ] || [ -L "$dest_app" ]; then
        is_vera_shell "$dest_app" ||
            desktop_fail "$dest_app is not the Vera desktop app, so it was left alone. Move it away and run the installer again."
        refuse_if_running "$dest_app"
    fi

    for part in "$package_asset" "$shell_asset"; do
        echo "Downloading $part"
        download "$base/$part" "$desk/$part" || desktop_fail "download failed: $base/$part"
    done
    for part in "$package_asset" "$shell_asset"; do
        [ "$(sha256_of "$desk/$part")" = "$(signed_sum "$part")" ] || desktop_fail "checksum mismatch for $part"
        archive_is_plain "$desk/$part" || desktop_fail "$part holds a path outside its directory"
    done

    mkdir "$desk/shell"
    tar -xzf "$desk/$shell_asset" -C "$desk/shell" || desktop_fail "could not unpack $shell_asset"
    [ "$(ls -A "$desk/shell")" = Vera.app ] || desktop_fail "$shell_asset does not hold only Vera.app"
    is_vera_shell "$desk/shell/Vera.app" || desktop_fail "$shell_asset does not hold the Vera desktop app"

    install_desktop_package
    install_desktop_app
    write_desktop_record || desktop_fail "could not write $share/desktop/installed.json"
    echo "Installed the Vera desktop app $package_version"
    echo "App: $dest_app"
    if [ -z "${VERA_INSTALL_NO_OPEN:-}" ]; then
        open "$dest_app" || echo "Could not open Vera. Open it from $dest_app." >&2
    fi
}

need tar
need uname
need awk

prefix=${VERA_INSTALL_PREFIX:-${HOME:?HOME is not set}/.local}
share="$prefix/share/vera"
releases="$share/releases"
launcher="$prefix/bin/vera"
mkdir -p "$releases" "$prefix/bin"
work=$(mktemp -d "$releases/.install-XXXXXX")
staged_package=""
staged_app=""
aside_app=""
dest_app=""
launcher_installed=no

quote_path() {
    printf "'%s'" "$(printf '%s' "$1" | sed "s/'/'\\\\''/g")"
}

manual_path() {
    printf 'Add Vera to PATH manually:\n'
    case "$bin_dir" in
        *'
'*)
            octets=$(printf '%s' "$bin_dir" | LC_ALL=C od -An -v -t o1 | awk '{ for (i = 1; i <= NF; i++) printf "\\%s", $i }')
            printf '  export PATH="$(printf '\''%s'\''):$PATH"\n' "$octets"
            ;;
        *)
            printf '  export PATH='
            quote_path "$bin_dir"
            printf ':"$PATH"\n'
            ;;
    esac
}

append_path_file() {
    path_file=$1
    path_kind=$2
    if [ -e "$path_file" ] || [ -L "$path_file" ]; then
        if [ ! -f "$path_file" ] || [ ! -r "$path_file" ]; then
            path_failed=yes
            return
        fi
        if grep -Fxq '# Added by the Vera installer' "$path_file"; then
            printf 'PATH is already configured in %s.\n' "$path_file"
            print_source "$path_file" "$path_kind"
            return
        fi
    fi
    if [ "$path_kind" = fish ] && ! mkdir -p "$(dirname "$path_file")" 2>/dev/null; then
        path_failed=yes
        return
    fi
    path_end='# End of Vera installer PATH'
    if [ -s "$path_file" ] && [ -n "$(tail -c 1 "$path_file")" ]; then
        path_end='# End of Vera installer PATH (no preceding newline)'
    fi
    if {
        [ "$path_end" = '# End of Vera installer PATH' ] || printf '\n'
        printf '# Added by the Vera installer\n'
        if [ "$path_kind" = fish ]; then
            printf 'if not contains -- "%s" $PATH\n' "$bin_dir"
            printf '    set -gx PATH "%s" $PATH\n' "$bin_dir"
            printf 'end\n'
        else
            printf 'case ":$PATH:" in\n'
            printf '    *":%s:"*) ;;\n' "$bin_dir"
            printf '    *) export PATH="%s:$PATH" ;;\n' "$bin_dir"
            printf 'esac\n'
        fi
        printf '%s\n' "$path_end"
    } >>"$path_file" 2>/dev/null; then
        printf 'Added %s to PATH in %s.\n' "$bin_dir" "$path_file"
        print_source "$path_file" "$path_kind"
    else
        path_failed=yes
    fi
}

print_source() {
    printf 'Open a new terminal window, or run: '
    if [ "$2" = profile ]; then printf '. '; else printf 'source '; fi
    quote_path "$1"
    printf '\n'
}

setup_path() {
    bin_dir="${prefix%/}/bin"
    case "$bin_dir" in
        /*) ;;
        *) bin_dir=$(cd "$prefix/bin" && pwd -P) || return 0 ;;
    esac
    case ":${PATH:-}:" in
        *":$bin_dir:"*) return 0 ;;
    esac
    if [ "${VERA_NO_MODIFY_PATH:-}" = 1 ]; then
        manual_path
        return 0
    fi
    case "$bin_dir" in
        *[\"\$\`\\:]* | *'
'*) manual_path; return 0 ;;
    esac
    shell_name=${SHELL:-}
    shell_name=${shell_name##*/}
    path_failed=no
    case "$shell_name" in
        zsh)
            append_path_file "${ZDOTDIR:-$HOME}/.zshrc" zsh
            ;;
        bash)
            append_path_file "$HOME/.bashrc" bash
            if [ "$(uname -s)" = Darwin ]; then
                login_file="$HOME/.bash_profile"
                for candidate in "$HOME/.bash_profile" "$HOME/.bash_login" "$HOME/.profile"; do
                    if [ -e "$candidate" ] || [ -L "$candidate" ]; then
                        login_file=$candidate
                        break
                    fi
                done
                case "$login_file" in
                    "$HOME/.profile") append_path_file "$login_file" profile ;;
                    *) append_path_file "$login_file" bash ;;
                esac
            fi
            ;;
        fish)
            append_path_file "${XDG_CONFIG_HOME:-$HOME/.config}/fish/conf.d/vera.fish" fish
            ;;
        *)
            append_path_file "$HOME/.profile" profile
            ;;
    esac
    [ "$path_failed" = no ] || manual_path
    return 0
}

cleanup() {
    rm -rf "$work"
    [ -z "$staged_package" ] || rm -rf "$staged_package"
    [ -z "$staged_app" ] || rm -rf "$staged_app"
    if [ -n "$aside_app" ] && [ -e "$aside_app" ] && [ ! -e "$dest_app" ]; then
        mv "$aside_app" "$dest_app" || echo "Could not restore the previous Vera app. It is at $aside_app." >&2
    fi
    [ "$launcher_installed" = no ] || setup_path
}
trap cleanup EXIT
trap 'exit 130' INT
trap 'exit 143' TERM

if [ "$#" -gt 1 ]; then
    die "usage: install.sh [vera-<os>-<arch>.tar.gz]"
elif [ "$#" -eq 1 ]; then
    [ -f "$1" ] || die "tarball not found: $1"
    tarball=$1
    if [ -f "$1.sha256" ]; then
        expected=$(awk '{print $1}' "$1.sha256")
        [ "$(sha256_of "$tarball")" = "$expected" ] || die "checksum mismatch for $1"
    fi
else
    asset=$(platform).tar.gz
    version=${VERA_VERSION:-}
    if [ -z "$version" ]; then
        version=$(latest_version)
    fi
    download_base=${VERA_RELEASES_DOWNLOAD_BASE:-https://github.com/$repo/releases/download}
    download_base=${download_base%/}
    base="$download_base/v$version"
    fetch_signed_sums
    [ -n "$(signed_sum "$asset")" ] || die "Vera $version has no signed $asset"
    echo "Downloading $asset"
    tarball="$work/$asset"
    download "$base/$asset" "$tarball" || die "download failed: $base/$asset"
    [ "$(sha256_of "$tarball")" = "$(signed_sum "$asset")" ] || die "checksum mismatch for $asset"
fi

mkdir "$work/x"
tar -xzf "$tarball" -C "$work/x"
build_id=$(ls "$work/x")
case "$build_id" in
    vera-*) ;;
    *) die "tarball does not hold one vera-<build> directory" ;;
esac
[ "$(ls "$work/x" | wc -l | tr -d ' ')" = 1 ] || die "tarball holds more than one directory"
[ -f "$work/x/$build_id/manifest.json" ] || die "tarball has no release manifest"
[ -x "$work/x/$build_id/vera" ] || die "tarball has no vera launcher"
if [ "$(uname -s)" = Darwin ]; then
    xattr -dr com.apple.quarantine "$work/x/$build_id" 2>/dev/null || true
fi

# A copy already on disk is kept when it starts. One that does not is swapped for the copy just unpacked, so running
# the installer again repairs a damaged build.
replaced=""
if [ -d "$releases/$build_id" ]; then
    if release_starts "$releases/$build_id/vera"; then
        echo "Release $build_id is already installed"
        checked=1
    else
        echo "Release $build_id is installed but does not start. Replacing it with the downloaded copy."
        replaced="$releases/.replaced-$build_id.$$"
        mv "$releases/$build_id" "$replaced"
        mv "$work/x/$build_id" "$releases/$build_id"
        checked=0
    fi
else
    mv "$work/x/$build_id" "$releases/$build_id"
    checked=0
fi

previous=""
if [ -L "$share/current" ]; then
    previous=$(basename "$(readlink "$share/current")")
fi
# The build is checked from its own folder before any link names it, so a build that cannot start changes nothing.
if [ "$checked" != 1 ] && ! release_starts "$releases/$build_id/vera"; then
    if [ -n "$replaced" ]; then
        rm -rf "$releases/$build_id"
        mv "$replaced" "$releases/$build_id"
    fi
    die "Vera $build_id did not start, so it was not made current. Nothing else changed."
fi
if [ -n "$replaced" ]; then rm -rf "$replaced"; fi
# The unpacked files reach the disk before current names them, so a power cut cannot leave a folder of empty files.
sync 2>/dev/null || true
# known-good is the build this install replaced, written before current moves, as `vera update` does. A fresh install
# has none, so the link is left unset.
# Installs made before the known-good link had a `rollback` link with the same meaning. Move it across once.
if [ -L "$share/rollback" ]; then
    if [ -e "$share/known-good" ] || [ -L "$share/known-good" ]; then
        rm -f "$share/rollback"
    else
        mv "$share/rollback" "$share/known-good"
    fi
fi
known_good=""
if [ -L "$share/known-good" ]; then
    known_good=$(basename "$(readlink "$share/known-good")")
fi
# Installing the known-good build again leaves the link alone, so it never names the build the user moved away from.
if [ -n "$previous" ] && [ "$previous" != "$build_id" ] && [ "$known_good" != "$build_id" ]; then
    link_release known-good "$previous"
fi
# Marks the build as one that has been current, as `vera update` does, so a start never brings it back after a rollback.
: >"$releases/$build_id/.was-current" 2>/dev/null || true
link_release current "$build_id"
# Flush the link renames so a power cut after this point keeps the switch.
sync 2>/dev/null || true
# factory is the first build this install ever ran. Nothing replaces it, so it stays a last-resort engine.
if [ ! -e "$share/factory" ] && [ ! -L "$share/factory" ]; then
    link_release factory "$build_id"
fi

# The launcher is the same one `vera update` writes (src/release/activate.ts writeLauncher): it runs `vera reset` in shell and
# falls back to known-good, then factory, when the current build cannot start. A test checks the two stay identical.
{
    printf '#!/bin/sh\nset -eu\n'
    printf 'target=%s\n' "$(quote_path "$share/current/vera")"
    printf 'known_good=%s\n' "$(quote_path "$share/known-good/vera")"
    printf 'factory=%s\n' "$(quote_path "$share/factory/vera")"
    printf 'current_link=%s\n' "$(quote_path "$share/current")"
    printf 'known_good_link=%s\n' "$(quote_path "$share/known-good")"
    printf 'factory_link=%s\n' "$(quote_path "$share/factory")"
    cat <<'VERA_LAUNCHER'
vera_reset() {
  assume_yes=0
  for option in "$@"; do
    case "$option" in
      --yes|-y) assume_yes=1 ;;
      *) echo "vera reset: unknown option $option. Run 'vera reset' or 'vera reset --yes'." >&2; exit 2 ;;
    esac
  done
  home="${VERA_HOME:-}"
  if [ -z "$home" ]; then home="${HOME:-}/.vera"; fi
  # A trailing / or /. would make the backup name a folder inside the home itself.
  while :; do case "$home" in */.) home=${home%.} ;; */) home=${home%/} ;; *) break ;; esac; done
  if [ -z "$home" ]; then echo "vera reset: the Vera home is /, which cannot be moved aside. Set VERA_HOME to a folder. Nothing was changed." >&2; exit 1; fi
  share=${current_link%/*}
  if [ "$assume_yes" -ne 1 ]; then
    if [ ! -t 0 ]; then echo "vera reset asks before it moves anything. Run it in a terminal, or pass --yes." >&2; exit 1; fi
    echo "Your chats, settings and logins will be moved aside to $home.reset-<date>. Nothing is deleted. Vera then starts fresh."
    printf '%s' "Back up and reset? [y/N] "
    answer=""
    read -r answer || true
    case "$answer" in y|Y|yes|YES) ;; *) echo "Reset cancelled. Nothing changed."; exit 1 ;; esac
  fi
  # The update lock, the same file `vera update` and rollback take, held for the whole reset so no switch runs beside it.
  lock="$share/.update.lock"
  token="reset-$$-$(date +%s)"
  lock_tmp="$lock.$token.tmp"
  mkdir -p "$share"
  printf '{"pid":%s,"token":"%s","created_at":"%s"}\n' "$$" "$token" "$(date -u +%Y-%m-%dT%H:%M:%SZ)" >"$lock_tmp"
  if ! ln "$lock_tmp" "$lock" 2>/dev/null; then
    holder=$(sed -n 's/.*"pid":\([0-9][0-9]*\).*/\1/p' "$lock" 2>/dev/null | head -n 1)
    if [ -n "$holder" ] && kill -0 "$holder" 2>/dev/null; then
      rm -f "$lock_tmp"
      echo "vera reset: an update is running (process $holder). Wait for it to finish, then run 'vera reset' again. Nothing was changed." >&2
      exit 1
    fi
    # Left by a process that is gone.
    rm -f "$lock"
    if ! ln "$lock_tmp" "$lock" 2>/dev/null; then
      rm -f "$lock_tmp"
      echo "vera reset: an update started at the same time. Run 'vera reset' again when it has finished. Nothing was changed." >&2
      exit 1
    fi
  fi
  rm -f "$lock_tmp"
  trap 'case "$(cat "$lock" 2>/dev/null)" in *"$token"*) rm -f "$lock" ;; esac' EXIT
  export VERA_NO_FALLBACK=1
  # Stops a process and everything it started: a hung build can sit behind its release launcher and ignore SIGTERM.
  kill_tree() {
    kill -STOP "$1" 2>/dev/null || return 0
    for child in $(ps -A -o pid= -o ppid= 2>/dev/null | awk -v p="$1" '$2 == p { print $1 }'); do kill_tree "$child"; done
    kill -9 "$1" 2>/dev/null || true
  }
  limited() {
    seconds=$1
    shift
    "$@" </dev/null >/dev/null 2>&1 &
    pid=$!
    (
      nap=""
      trap 'if [ -n "$nap" ]; then kill "$nap" 2>/dev/null; fi; exit 0' TERM
      sleep "$seconds" &
      nap=$!
      wait "$nap"
      kill_tree "$pid"
    ) </dev/null >/dev/null 2>&1 &
    watcher=$!
    code=0; wait "$pid" 2>/dev/null || code=$?
    kill "$watcher" 2>/dev/null || true
    wait "$watcher" 2>/dev/null || true
    return "$code"
  }
  # The same check `vera update` and install.sh make before a build becomes current: the build starts its host in a
  # throwaway home and stops it again.
  # VERA_HOME points at an empty folder too, so a build that does not know the command never touches the user's home.
  starts() {
    [ -x "$1" ] || return 1
    check_home=$(mktemp -d "${TMPDIR:-/tmp}/vera-check-XXXXXX" 2>/dev/null) || return 1
    code=0
    (export VERA_HOME="$check_home"; limited 240 "$1" self-check) || code=$?
    rm -rf "$check_home"
    return "$code"
  }
  # Each link is read once, before its build is checked, so a link that moves during the checks cannot change the choice.
  current_rel=$(readlink "$current_link" 2>/dev/null) || current_rel=""
  known_good_rel=$(readlink "$known_good_link" 2>/dev/null) || known_good_rel=""
  factory_rel=$(readlink "$factory_link" 2>/dev/null) || factory_rel=""
  build_starts() {
    [ -n "$1" ] || return 1
    case "$1" in /*) starts "$1/vera" ;; *) starts "$share/$1/vera" ;; esac
  }
  pick_rel=""
  if build_starts "$current_rel"; then
    pick_name="current"
  elif build_starts "$known_good_rel"; then
    pick_name="known-good"; pick_rel="$known_good_rel"
  elif build_starts "$factory_rel"; then
    pick_name="factory"; pick_rel="$factory_rel"
  else
    echo "vera reset: no build can start, so there is nothing to reset to. Nothing was changed. Reinstall Vera with install.sh." >&2
    exit 1
  fi
  for engine in "$target" "$known_good" "$factory"; do
    if [ -x "$engine" ]; then limited 60 "$engine" host reset --yes || true; fi
  done
  if [ "$pick_name" != current ]; then
    swap="$current_link.reset.$$"
    rm -f "$swap"
    if ! ln -s "$pick_rel" "$swap" 2>/dev/null \
      || { ! mv -fT "$swap" "$current_link" 2>/dev/null && ! mv -fh "$swap" "$current_link" 2>/dev/null; }; then
      rm -f "$swap"
      echo "vera reset: could not make the $pick_name build current. Vera's processes were stopped; your data and builds are unchanged." >&2
      exit 1
    fi
  fi
  # An interrupted update's journal would move current again on the next update. Reset has chosen current, so it goes.
  rm -f "$share/upgrade.json"
  sync 2>/dev/null || true
  if [ "$pick_name" = current ]; then
    echo "Kept the current build, which starts."
  else
    echo "Vera now runs the $pick_name build."
  fi
  stamp=$(date -u +%Y%m%dT%H%M%SZ)
  if [ -e "$home" ] || [ -L "$home" ]; then
    if ! mv "$home" "$home.reset-$stamp"; then
      echo "vera reset: could not move $home aside, so your data is where it was. Run 'vera reset' again to retry." >&2
      exit 1
    fi
    echo "Your data was moved to $home.reset-$stamp. Nothing was deleted."
  fi
  echo "Run 'vera' to start."
  exit 0
}
if [ "${1-}" = reset ]; then shift; vera_reset "$@"; fi
if [ ! -x "$target" ]; then
  if [ -x "$known_good" ]; then
    echo "vera: the current build cannot start. Running the known-good build instead. Run 'vera reset' to make it current again." >&2
    target="$known_good"
  elif [ -x "$factory" ]; then
    echo "vera: the current and known-good builds cannot start. Running the factory build instead. Run 'vera reset' to make it current again." >&2
    target="$factory"
  else
    echo "vera: no working build is installed at $target. Reinstall Vera with install.sh." >&2
    exit 1
  fi
fi
exec "$target" "$@"
VERA_LAUNCHER
} >"$launcher.$$.tmp"
chmod 755 "$launcher.$$.tmp"
mv -f "$launcher.$$.tmp" "$launcher"
launcher_installed=yes

process_executables() {
    case "$(uname -s)" in
        Linux)
            command -v readlink >/dev/null 2>&1 || return 1
            readlink /proc/self/exe >/dev/null 2>&1 || return 1
            for executable in /proc/[0-9]*/exe; do
                readlink "$executable" 2>/dev/null || true
            done
            ;;
        Darwin)
            command -v lsof >/dev/null 2>&1 || return 1
            lsof -nP -w -d txt -Fn >"$work/lsof" 2>/dev/null || return 1
            sed -n 's/^n//p' "$work/lsof"
            ;;
        *) return 1 ;;
    esac
}

release_in_use() {
    awk -v logical="$releases" -v physical="$physical_releases" -v name="$name" '
        function matches(root, path, relative) {
            if (index(path, root "/") != 1) return 0
            relative = substr(path, length(root) + 2)
            return index(relative, name "/") == 1 ||
                (index(relative, ".gc-" name "-") == 1 && index(relative, "/") > 0)
        }
        matches(logical, $0) || matches(physical, $0) { found = 1; exit }
        END { exit !found }
    ' "$work/processes"
}

removed=0
if physical_releases=$(cd "$releases" && pwd -P) && process_executables >"$work/processes"; then
    current=$(basename "$(readlink "$share/current")")
    known_good=""
    if [ -L "$share/known-good" ]; then
        known_good=$(basename "$(readlink "$share/known-good")")
    fi
    factory=""
    if [ -L "$share/factory" ]; then
        factory=$(basename "$(readlink "$share/factory")")
    fi
    ls -td "$releases"/* >"$work/releases" 2>/dev/null || true
    newest=0
    while IFS= read -r release; do
        [ -d "$release" ] || continue
        newest=$((newest + 1))
        name=${release##*/}
        [ "$newest" -gt 3 ] || continue
        [ "$name" != "$current" ] && [ "$name" != "$known_good" ] && [ "$name" != "$factory" ] || continue
        release_in_use && continue
        retired="$releases/.gc-$name-$$"
        [ ! -e "$retired" ] || continue
        if ! mv "$release" "$retired"; then
            echo "Could not remove $release" >&2
            continue
        fi
        if ! process_executables >"$work/processes"; then
            [ ! -e "$release" ] && mv "$retired" "$release" || echo "Could not restore $release" >&2
            break
        fi
        if release_in_use; then
            [ ! -e "$release" ] && mv "$retired" "$release" || echo "Could not restore $release" >&2
        elif rm -rf "$retired"; then
            removed=$((removed + 1))
        else
            echo "Could not remove $retired" >&2
        fi
    done <"$work/releases"
fi
echo "Removed $removed old releases"

echo "Installed $build_id"
echo "Launcher: $launcher"

install_desktop
