const CONTROL_OR_DIRECTION_MARK =
    /[\u0000-\u001f\u007f-\u009f\u200e\u200f\u2028\u2029\u202a-\u202e\u2066-\u2069]/gu;

/**
 * One line of a plugin report. A plugin writes its own version, description and
 * file names, so anything in them that could move the cursor, hide another line
 * or reverse the text is shown as its code instead.
 */
export function printedLine(line: string): string {
    return line.replace(
        CONTROL_OR_DIRECTION_MARK,
        (mark) => `\\u${mark.charCodeAt(0).toString(16).padStart(4, "0")}`,
    );
}
