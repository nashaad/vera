import {
    RangeSet,
    RangeSetBuilder,
    RangeValue,
    type Text,
    type Transaction,
} from "@codemirror/state";

export class BlockCandidate extends RangeValue {
    override startSide = 1;
    override endSide = 1;
    override point = true;

    constructor(
        readonly embed: boolean,
        readonly tableOffset: number,
        readonly fenceOffset: number,
        readonly referenceOffset: number,
    ) {
        super();
    }
}

const candidateCache = new Map<string, BlockCandidate>();
const candidateCacheLimit = 256;

function candidate(text: string): BlockCandidate | undefined {
    const embed = text.includes("![[");
    const tableOffset = text.includes("|") ? text.indexOf("-") : -1;
    const backticks = text.indexOf("```");
    const tildes = text.indexOf("~~~");
    const fenceOffset = backticks < 0 ? tildes : tildes < 0 ? backticks : Math.min(backticks, tildes);
    const referenceOffset = text.indexOf("]:");
    if (!embed && tableOffset < 0 && fenceOffset < 0 && referenceOffset < 0) return undefined;
    const key = `${Number(embed)}:${tableOffset}:${fenceOffset}:${referenceOffset}`;
    const existing = candidateCache.get(key);
    if (existing) return existing;
    const item = new BlockCandidate(embed, tableOffset, fenceOffset, referenceOffset);
    if (candidateCache.size >= candidateCacheLimit) candidateCache.clear();
    candidateCache.set(key, item);
    return item;
}

export function blockCandidates(doc: Text): RangeSet<BlockCandidate> {
    const builder = new RangeSetBuilder<BlockCandidate>();
    const cursor = doc.iterLines();
    let from = 0;
    while (!cursor.next().done) {
        const item = candidate(cursor.value);
        if (item) builder.add(from, from, item);
        from += cursor.value.length + 1;
    }
    return builder.finish();
}

export function updateBlockCandidates(previous: RangeSet<BlockCandidate>, transaction: Transaction): RangeSet<BlockCandidate> {
    if (!transaction.docChanged) return previous;
    const doc = transaction.newDoc;
    const dirty: { from: number; to: number }[] = [];
    transaction.changes.iterChangedRanges((_fromA, _toA, fromB, toB) => {
        const from = doc.lineAt(fromB).from;
        const to = doc.lineAt(toB).to;
        const last = dirty[dirty.length - 1];
        if (last && from <= last.to) last.to = Math.max(last.to, to);
        else dirty.push({ from, to });
    });
    let result = previous.map(transaction.changes);
    for (const range of dirty) {
        const add = [];
        const first = doc.lineAt(range.from).number;
        const last = doc.lineAt(range.to).number;
        for (let number = first; number <= last; number++) {
            const line = doc.line(number);
            const item = candidate(line.text);
            if (item) add.push(item.range(line.from));
        }
        result = result.update({
            filterFrom: range.from,
            filterTo: range.to,
            filter: () => false,
            add,
        });
    }
    return result;
}
