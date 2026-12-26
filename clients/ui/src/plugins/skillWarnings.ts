import { folderName } from "../protocol/sessionGroups.ts";

const NAME_TOO_LONG = /^(.*): Vera skill name exceeds the \d+-character limit$/;

export function skillWarningText(warning: string): string {
    const directory = NAME_TOO_LONG.exec(warning)?.[1];
    if (directory === undefined) return warning;
    return `The skill in “${folderName(directory)}” was not loaded because its name is too long.`;
}
