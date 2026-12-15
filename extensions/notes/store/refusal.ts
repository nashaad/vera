export class NotesRefusal extends Error {
    constructor(message: string, readonly status: 400 | 404 | 409 | 413 | 415) {
        super(message);
        this.name = "NotesRefusal";
    }
}
