export function safeItemId(id: string): boolean {
    return /^img_[0-7][0-9A-HJKMNP-TV-Z]{25}$/.test(id);
}
