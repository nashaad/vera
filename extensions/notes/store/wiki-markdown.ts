const whitespace = /\s/u;

// The input line has escaped wiki delimiters and backslash pairs masked.
export class WikiMarkdownLine {
    private readonly validDestination: Uint8Array;

    constructor(private readonly line: string) {
        const length = line.length;
        this.validDestination = new Uint8Array(length + 1);
        const continuation = new Uint8Array(length + 1);
        let urlEndNext = -1;
        let angleNext = -1;
        let angleNext2 = -1;
        let balance = 0;
        let minimum = 0;
        let hasClose = false;
        let trimmedUrlEnd = -1;
        let tailNext = false;
        let beforeTitleNext = false;
        let doubleNext = false;
        let doubleNext2 = false;
        let singleNext = false;
        let singleNext2 = false;
        let parenNext = false;
        let parenNext2 = false;

        for (let index = length - 1; index >= 0; index--) {
            const char = line[index]!;
            const next = line[index + 1];
            const tail: boolean = char === ")" || (whitespace.test(char) && tailNext);
            const title: boolean = (char === '"' && doubleNext) || (char === "'" && singleNext) || (char === "(" && parenNext);
            const beforeTitle: boolean = title || ((char === " " || char === "\t") && beforeTitleNext);
            const continues: boolean = tail || beforeTitle;
            continuation[index] = Number(continues);

            const urlChar = char.charCodeAt(0) > 0x20;
            const urlEnd = urlChar && urlEndNext >= 0 ? urlEndNext : continues ? index : -1;
            if (urlEnd !== urlEndNext) {
                balance = 0;
                minimum = 0;
                hasClose = false;
                trimmedUrlEnd = urlEnd;
            }
            if (urlEnd > index) {
                if (trimmedUrlEnd === index + 1 && whitespace.test(char)) trimmedUrlEnd = index;
                // A preceding masked backslash escapes this parenthesis.
                const change = line[index - 1] === "\\" ? 0 : char === "(" ? 1 : char === ")" ? -1 : 0;
                minimum = Math.min(0, change + minimum);
                balance += change;
                hasClose ||= char === ")";
            }

            let angleEnd = angleNext;
            if (char === ">") angleEnd = index;
            else if (char === "<" || char === "\n") angleEnd = -1;
            else if (char === "\\") angleEnd = index + 1 < length && next !== "\n" ? angleNext2 : -1;

            let valid = urlEnd >= 0 && !(hasClose && minimum >= 0 && balance > 0);
            if (char === "<") {
                const angleValid = angleNext > index + 1 && Boolean(continuation[angleNext + 1]);
                const rawValid = urlEnd >= 0 && trimmedUrlEnd > index
                    && line[trimmedUrlEnd - 1] === ">" && line[trimmedUrlEnd - 2] !== "\\";
                valid = angleValid || rawValid;
            }
            this.validDestination[index] = Number(valid);
            urlEndNext = urlEnd;
            angleNext2 = angleNext;
            angleNext = angleEnd;

            const doubleCurrent: boolean = char === '"' ? tailNext : char === "\\" ? doubleNext || (next === '"' && doubleNext2) : doubleNext;
            const singleCurrent: boolean = char === "'" ? tailNext : char === "\\" ? singleNext || (next === "'" && singleNext2) : singleNext;
            const parenCurrent: boolean = char === ")" ? tailNext : char === "\\" ? parenNext || (next === ")" && parenNext2) : parenNext;
            doubleNext2 = doubleNext;
            doubleNext = doubleCurrent;
            singleNext2 = singleNext;
            singleNext = singleCurrent;
            parenNext2 = parenNext;
            parenNext = parenCurrent;
            tailNext = tail;
            beforeTitleNext = beforeTitle;
        }
    }

    matches(start: number, target: string, embed: boolean): boolean {
        let escaped = false;
        for (const char of target) {
            if (escaped) {
                escaped = false;
                continue;
            }
            if (char === "\\") escaped = true;
            else if (char === "[" || char === "]") return false;
        }
        if (escaped) return false;
        let position = start + (embed ? 3 : 2) + target.length + 2;
        if (this.line[position] !== "(") return false;
        position++;
        while (position < this.line.length && whitespace.test(this.line[position]!)) position++;
        return Boolean(this.validDestination[position]);
    }
}
