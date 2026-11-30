export const EXTENSION_PAGE_ID_PATTERN = /^[a-z][a-z0-9-]{0,31}$/;

export function isExtensionId(value: string): boolean {
    return /^[a-z0-9]+(?:[._-][a-z0-9]+)*$/.test(value);
}
