const ALPHABET = "0123456789ABCDEFGHJKMNPQRSTVWXYZ";

export function newNoteId(now: number): string {
    const random = crypto.getRandomValues(new Uint8Array(10));
    let randomValue = 0n;
    for (const byte of random) randomValue = (randomValue << 8n) | BigInt(byte);
    return `note_${encode(BigInt(now), 10)}${encode(randomValue, 16)}`;
}

function encode(value: bigint, width: number): string {
    let result = "";
    for (let index = 0; index < width; index += 1) {
        result = ALPHABET[Number(value & 31n)]! + result;
        value >>= 5n;
    }
    return result;
}

export function newImageId(now: number): string {
    const random = crypto.getRandomValues(new Uint8Array(10));
    let randomValue = 0n;
    for (const byte of random) randomValue = (randomValue << 8n) | BigInt(byte);
    return `img_${encode(BigInt(now), 10)}${encode(randomValue, 16)}`;
}
