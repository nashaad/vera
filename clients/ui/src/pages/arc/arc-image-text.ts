const referencePattern = /!\[[^\]\n]*\]\(arc-image:[^)\s]+\)/g;

// Plain-text views (subtitles, comments, events) show each stored image as a word.
export function arcImageText(text: string): string {
    return text.replace(referencePattern, "Image");
}
