export type ProjectRefusalCode = "stale_description_version";

export class ProjectRefusal extends Error {
    constructor(
        message: string,
        readonly status: 400 | 404 | 409 | 413,
        readonly code?: ProjectRefusalCode,
    ) {
        super(message);
        this.name = "ProjectRefusal";
    }
}
