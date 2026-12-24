// The public keys that may sign a Vera release, as PEM text. `scripts/release-keys.ts set` writes them here,
// in scripts/install.sh and in scripts/install.ps1. A build with no key refuses every update.
// No setting or environment variable adds a key: a repo's .env file reaches this process.
export const RELEASE_KEYS: readonly string[] = [
    // BEGIN VERA RELEASE KEYS
    // END VERA RELEASE KEYS
];
