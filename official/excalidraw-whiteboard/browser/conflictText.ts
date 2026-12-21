import type { ConflictView } from "./api";

export type ShownConflict = ConflictView & { own: boolean };

const LABEL_SUFFIX = ":label";

function show(value: unknown): string {
  return typeof value === "string" ? value : JSON.stringify(value);
}

export function conflictSentence(conflict: ShownConflict): string {
  if (conflict.field === "deleted") {
    return "This box was kept because someone else changed it.";
  }
  const thing = conflict.elementId.endsWith(LABEL_SUFFIX) ? "This label" : "This text";
  if (conflict.own) {
    return `${thing} was changed twice. Yours: "${show(conflict.mine)}". Current: "${show(conflict.kept)}".`;
  }
  const writer = conflict.author ?? "Another editor";
  return `${thing} was changed twice. ${writer} wrote "${show(conflict.mine)}". Current: "${show(conflict.kept)}".`;
}

export function choiceLabels(conflict: ShownConflict): [mine: string, kept: string] {
  return conflict.field === "deleted" ? ["Delete anyway", "Keep box"] : ["Use mine", "Keep current"];
}
