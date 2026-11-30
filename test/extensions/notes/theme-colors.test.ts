import { expect, test } from "bun:test";
import { readdirSync, readFileSync } from "node:fs";
import { join, relative, resolve } from "node:path";

const root = resolve(import.meta.dir, "../../..");
const directories = ["extensions/notes/browser", "extensions/notes-source/browser", "packages/notes/src"];
const colorNames = new Set(`
    aliceblue antiquewhite aqua aquamarine azure beige bisque black blanchedalmond blue blueviolet brown
    burlywood cadetblue chartreuse chocolate coral cornflowerblue cornsilk crimson cyan darkblue darkcyan
    darkgoldenrod darkgray darkgreen darkgrey darkkhaki darkmagenta darkolivegreen darkorange darkorchid
    darkred darksalmon darkseagreen darkslateblue darkslategray darkslategrey darkturquoise darkviolet
    deeppink deepskyblue dimgray dimgrey dodgerblue firebrick floralwhite forestgreen fuchsia gainsboro
    ghostwhite gold goldenrod gray green greenyellow grey honeydew hotpink indianred indigo ivory khaki
    lavender lavenderblush lawngreen lemonchiffon lightblue lightcoral lightcyan lightgoldenrodyellow
    lightgray lightgreen lightgrey lightpink lightsalmon lightseagreen lightskyblue lightslategray
    lightslategrey lightsteelblue lightyellow lime limegreen linen magenta maroon mediumaquamarine
    mediumblue mediumorchid mediumpurple mediumseagreen mediumslateblue mediumspringgreen mediumturquoise
    mediumvioletred midnightblue mintcream mistyrose moccasin navajowhite navy oldlace olive olivedrab
    orange orangered orchid palegoldenrod palegreen paleturquoise palevioletred papayawhip peachpuff peru
    pink plum powderblue purple rebeccapurple red rosybrown royalblue saddlebrown salmon sandybrown
    seagreen seashell sienna silver skyblue slateblue slategray slategrey snow springgreen steelblue tan
    teal thistle tomato turquoise violet wheat white whitesmoke yellow yellowgreen
`.trim().split(/\s+/));

function withoutVariableFallbacks(source: string): string {
    const chars = source.split("");
    const starts = /\bvar\s*\(/g;
    for (const start of source.matchAll(starts)) {
        let depth = 1;
        let comma = -1;
        for (let index = start.index! + start[0].length; index < source.length; index++) {
            const char = source[index];
            if (char === "(") depth++;
            else if (char === ")") {
                depth--;
                if (depth === 0) {
                    if (comma !== -1) {
                        for (let offset = comma + 1; offset < index; offset++) {
                            if (chars[offset] !== "\n") chars[offset] = " ";
                        }
                    }
                    break;
                }
            } else if (char === "," && depth === 1 && comma === -1) comma = index;
        }
    }
    return chars.join("");
}

function literals(source: string, allowFallbacks: boolean): string[] {
    const text = allowFallbacks ? withoutVariableFallbacks(source) : source;
    const matches = [...text.matchAll(/#[\da-f]{3,8}\b|\b(?:rgba?|hsla?|hwb|lab|lch|oklab|oklch|color|device-cmyk)\s*\(/gi)].map(match => match[0]);
    const properties = /(?:\b(?:color|background(?:-color|Color)?|border(?:-[\w-]+|[A-Z]\w*)?|outline|(?:box|text)-shadow|(?:box|text)Shadow|fill|stroke|caret-color|caretColor)|--[\w-]+)\s*:\s*([^;\n}]+)/gi;
    for (const property of text.matchAll(properties)) {
        for (const word of property[1]!.matchAll(/\b[a-z]+\b/gi)) {
            if (colorNames.has(word[0].toLowerCase())) matches.push(word[0]);
        }
    }
    return matches;
}

function files(directory: string): string[] {
    return readdirSync(directory, { withFileTypes: true }).flatMap(entry => {
        const path = join(directory, entry.name);
        if (entry.isDirectory()) return files(path);
        return /\.(?:ts|tsx|css)$/.test(entry.name) ? [path] : [];
    });
}

test("Notes styling contains no literal colors outside package token fallbacks", () => {
    const violations = directories.flatMap(directory => files(join(root, directory)).flatMap(path => {
        const found = literals(readFileSync(path, "utf8"), directory === "packages/notes/src");
        return found.map(color => `${relative(root, path)}: ${color}`);
    }));
    expect(violations).toEqual([]);
});

test("the Notes color check detects literals and permits only package fallbacks", () => {
    expect(literals("color: #abc; background: rgba(1, 2, 3, .5); border: 1px solid red;", false)).toEqual(["#abc", "rgba(", "red"]);
    expect(literals("color: var(--vera-text, #abc);", false)).toEqual(["#abc"]);
    expect(literals("color: var(--vera-text, rgb(1, 2, 3));", true)).toEqual([]);
    expect(literals("color: #abc; background: var(--vera-text, red);", true)).toEqual(["#abc"]);
    expect(literals("--notes-accent: red; color: color(display-p3 1 0 0);", false)).toEqual(["color(", "red"]);
});
