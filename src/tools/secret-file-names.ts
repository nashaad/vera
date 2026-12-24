import { basename } from "node:path";

/**
 * File names that hold secrets in most projects. The permission check refuses a
 * read of one by name; a folder search leaves them out. Suffixed `.env` files are
 * not listed: many are checked-in placeholders.
 */
export const SECRET_FILE_GLOBS: readonly string[] = [
    ".env",
    "*.pem",
    "id_rsa",
    "id_dsa",
    "id_ecdsa",
    "id_ecdsa_sk",
    "id_ed25519",
    "id_ed25519_sk",
    ".netrc",
    "_netrc",
    ".git-credentials",
    ".pgpass",
    ".pypirc",
];

/** Folders whose files are secret, apart from the ordinary names listed. */
const SECRET_FOLDERS: readonly { readonly path: string; readonly ordinary: readonly string[] }[] = [
    { path: ".ssh", ordinary: ["config", "known_hosts", "known_hosts.old", "authorized_keys"] },
    { path: ".gnupg", ordinary: [] },
    { path: ".aws", ordinary: ["config"] },
    { path: ".config/gcloud", ordinary: [] },
];

/** Files that are secret only at this place, because the name alone is common. */
const SECRET_PLACES: readonly string[] = [
    ".kube/config",
    ".docker/config.json",
    ".config/gh/hosts.yml",
];

/** What a folder search leaves out, as ripgrep globs without the leading `!`. */
export const SECRET_SEARCH_GLOBS: readonly string[] = [
    ...SECRET_FILE_GLOBS,
    ...SECRET_FOLDERS.map(({ path }) => `**/${path}/**`),
    ...SECRET_PLACES.map((path) => `**/${path}`),
];

/** Whether a path is a secret because of the folder it is in. */
export function isInSecretPlace(path: string): boolean {
    const slashed = comparable(path);
    if (SECRET_PLACES.some((place) => slashed.endsWith(`/${place}`))) return true;

    const name = basename(slashed);
    return SECRET_FOLDERS.some((folder) =>
        slashed.includes(`/${folder.path}/`)
        && !name.endsWith(".pub")
        && !folder.ordinary.includes(name)
    );
}

/** Whether a copy or search of this whole folder would take secrets with it. */
export function isSecretFolder(path: string, homeDirectory: string): boolean {
    const folder = withoutTrailingSlash(comparable(path));
    if (SECRET_FOLDERS.some((secret) => folder.endsWith(`/${secret.path}`))) return true;

    const home = withoutTrailingSlash(comparable(homeDirectory));
    return [...SECRET_FOLDERS.map((secret) => secret.path), ...SECRET_PLACES]
        .some((place) => `${home}/${place}`.startsWith(`${folder}/`));
}

// One spelling for comparing: `/` between names, a `/` in front, and lower case
// where the system opens `.SSH` for `.ssh`.
function comparable(path: string): string {
    const slashed = `/${path.replaceAll("\\", "/")}`.replace(/\/+/g, "/");
    return process.platform === "linux" ? slashed : slashed.toLowerCase();
}

function withoutTrailingSlash(path: string): string {
    return path.replace(/\/$/, "");
}
