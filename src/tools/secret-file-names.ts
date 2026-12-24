/**
 * File names that hold secrets in most projects. The permission check refuses a
 * read of one by name; a folder search leaves them out.
 */
export const SECRET_FILE_GLOBS: readonly string[] = [
    ".env",
    "*.pem",
    "id_rsa",
];
