export class ProjectRefusal extends Error {
    constructor(message: string, readonly status: 400 | 404 | 409 | 413) {
        super(message);
        this.name = "ProjectRefusal";
    }
}
