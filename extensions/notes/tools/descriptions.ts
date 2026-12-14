export const NOTE_TOOL_DESCRIPTIONS = {
    note_find: "Search the person's Vera notes by words in the title or text. Returns each match's id, title, last update time and a snippet.",
    note_read: "Read a Vera note by id. Pass `heading` to read one section, or `offset` and `limit` to read part of a long note. Returns the note's `rev`; pass it to `note_patch` as `base_rev`. A cut line cannot be used as a patch anchor past the cut.",
    note_create: "Create a Vera note with a title and markdown text. Returns its id and rev 1.",
    note_patch: "Change a Vera note. Pass the `rev` you read as `base_rev` and a list of ops: `replace`, `insert_before` or `insert_after`, each with an `anchor` that is exact text appearing once in the note, and the new `text`. Text goes in exactly as given: to add a line, include the newline. Changes made since `base_rev` are merged. An anchor that is missing or appears more than once is refused, and so is an op on a paragraph that changed since `base_rev`; read the note again and retry. Keep any `^id` at the end of a paragraph.",
} as const;
