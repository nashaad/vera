const ALPHABET = "0123456789ABCDEFGHJKMNPQRSTVWXYZ";
const PROJECT_ID = /^proj_[0-7][0-9A-HJKMNP-TV-Z]{25}$/;
const SESSION_ID = /^[A-Za-z0-9_-]{1,128}$/;

export function newProjectId(now: number): string {
    const random = crypto.getRandomValues(new Uint8Array(10));
    let randomValue = 0n;
    for (const byte of random) randomValue = (randomValue << 8n) | BigInt(byte);
    return `proj_${encode(BigInt(now), 10)}${encode(randomValue, 16)}`;
}

export function isProjectId(value: string): boolean {
    return PROJECT_ID.test(value);
}

export function isSessionId(value: string): boolean {
    return SESSION_ID.test(value);
}

function encode(value: bigint, width: number): string {
    let result = "";
    for (let index = 0; index < width; index += 1) {
        result = ALPHABET[Number(value & 31n)]! + result;
        value >>= 5n;
    }
    return result;
}
