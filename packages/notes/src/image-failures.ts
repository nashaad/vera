import { RangeSet, RangeValue, StateEffect, StateField, type EditorState } from "@codemirror/state";

type ImageVersion = string | number;

interface ImageFailureInput {
    readonly from: number;
    readonly to: number;
    readonly src: string;
    readonly version: ImageVersion;
}

class ImageFailure extends RangeValue {
    override startSide = 1;
    override endSide = -1;

    constructor(readonly src: string, readonly version: ImageVersion) { super(); }
}

export const recordImageFailure = StateEffect.define<ImageFailureInput>();
const clearImageFailures = StateEffect.define<readonly ImageFailure[]>();

export const imageFailures = StateField.define<RangeSet<ImageFailure>>({
    create: () => RangeSet.empty,
    update(value, transaction) {
        const discarded = new Set<ImageFailure>();
        if (transaction.docChanged && value.size > 0) {
            transaction.changes.iterChangedRanges((from, to) => {
                value.between(from, to, (start, end, failure) => {
                    const inside = from === to ? from > start && from < end : from < end && to > start;
                    if (!inside) return;
                    const nextStart = transaction.changes.mapPos(start, 1);
                    const nextEnd = transaction.changes.mapPos(end, -1);
                    if (nextStart >= nextEnd || !transaction.newDoc.sliceString(nextStart, nextEnd).startsWith("![")) discarded.add(failure);
                });
            });
        }
        value = value.map(transaction.changes);
        for (const effect of transaction.effects) {
            if (effect.is(clearImageFailures)) for (const failure of effect.value) discarded.add(failure);
            if (effect.is(recordImageFailure)) {
                const { from, to, src, version } = effect.value;
                value = value.update({
                    filterFrom: from,
                    filterTo: to,
                    filter: start => start !== from,
                    add: [new ImageFailure(src, version).range(from, to)],
                });
            }
        }
        return discarded.size ? value.update({ filter: (_from, _to, failure) => !discarded.has(failure) }) : value;
    },
});

export function imageFailure(state: EditorState, from: number, src: string, version: ImageVersion): { failed: boolean; stale: readonly ImageFailure[] } {
    let failed = false;
    const stale: ImageFailure[] = [];
    state.field(imageFailures, false)?.between(from, from, (start, _end, failure) => {
        if (start !== from) return;
        if (failure.src === src && failure.version === version) failed = true;
        else stale.push(failure);
    });
    return { failed, stale };
}

export function clearStaleImageFailures(stale: readonly ImageFailure[]): StateEffect<readonly ImageFailure[]> {
    return clearImageFailures.of(stale);
}
