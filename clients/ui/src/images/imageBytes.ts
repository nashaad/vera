// The bytes of a file, or of a data URL decoded by hand because the content
// policy does not let one be fetched.
export function imageBlob(source: string | Blob): Blob {
    if (typeof source !== "string") return source;
    const comma = source.indexOf(",");
    const type = source.slice("data:".length, source.indexOf(";"));
    const text = atob(source.slice(comma + 1));
    // A loop, since Uint8Array.from builds a list of every byte first.
    const bytes = new Uint8Array(text.length);
    for (let index = 0; index < text.length; index += 1) bytes[index] = text.charCodeAt(index);
    return new Blob([bytes], { type });
}
