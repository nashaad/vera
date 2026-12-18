import { randomBytes } from "node:crypto";

/** Nicknames a host-minted id may start with: lowercase words joined by hyphens. */
const NICKNAME_PATTERN = /^[a-z][a-z0-9]*(?:-[a-z0-9]+)*$/;
const MAX_NICKNAME_LENGTH = 40;
const HOST_SESSION_ID_PATTERN = /^([a-z][a-z0-9]*(?:-[a-z0-9]+)*)-([0-9a-f]{16})$/;

export function isIdSafeNickname(value: string): boolean {
    return value.length <= MAX_NICKNAME_LENGTH && NICKNAME_PATTERN.test(value);
}

/** `sable-delta-5e6dd43d8a1f4c2e`: the nickname, a hyphen, 16 random hex characters. */
export function hostSessionId(
    nickname: string,
    random: (bytes: number) => Buffer = randomBytes,
): string {
    return `${nickname}-${random(8).toString("hex")}`;
}

export function isHostMintedSessionId(value: string): boolean {
    return HOST_SESSION_ID_PATTERN.test(value);
}

/** `sable-delta-5e6d` for a host-minted id; the first eight characters otherwise. */
export function shortSessionId(id: string): string {
    const match = HOST_SESSION_ID_PATTERN.exec(id);
    return match === null ? id.slice(0, 8) : `${match[1]}-${match[2]!.slice(0, 4)}`;
}

const UUID_PATTERN = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

/** True for a full session id of either form: a UUID or a host-minted id. */
export function isFullSessionId(value: string): boolean {
    return UUID_PATTERN.test(value) || isHostMintedSessionId(value);
}
