import { cssLanguage } from "@codemirror/lang-css";
import { htmlLanguage } from "@codemirror/lang-html";
import { javascriptLanguage, jsxLanguage, tsxLanguage, typescriptLanguage } from "@codemirror/lang-javascript";
import { jsonLanguage } from "@codemirror/lang-json";
import { pythonLanguage } from "@codemirror/lang-python";
import { StandardSQL } from "@codemirror/lang-sql";
import { yamlLanguage } from "@codemirror/lang-yaml";
import { StreamLanguage, type Language } from "@codemirror/language";
import { diff } from "@codemirror/legacy-modes/mode/diff";
import { go } from "@codemirror/legacy-modes/mode/go";
import { rust } from "@codemirror/legacy-modes/mode/rust";
import { shell } from "@codemirror/legacy-modes/mode/shell";
import { tags } from "@lezer/highlight";

const shellLanguage = StreamLanguage.define(shell);
const diffLanguage = StreamLanguage.define(diff);
const goLanguage = StreamLanguage.define(go);
const rustLanguage = StreamLanguage.define({ ...rust, tokenTable: { atom: tags.typeName } });

const languages: Readonly<Record<string, Language>> = {
    js: javascriptLanguage,
    mjs: javascriptLanguage,
    cjs: javascriptLanguage,
    javascript: javascriptLanguage,
    jsx: jsxLanguage,
    ts: typescriptLanguage,
    mts: typescriptLanguage,
    cts: typescriptLanguage,
    typescript: typescriptLanguage,
    tsx: tsxLanguage,
    json: jsonLanguage,
    jsonc: jsonLanguage,
    html: htmlLanguage,
    xml: htmlLanguage,
    css: cssLanguage,
    py: pythonLanguage,
    python: pythonLanguage,
    sh: shellLanguage,
    bash: shellLanguage,
    zsh: shellLanguage,
    shell: shellLanguage,
    console: shellLanguage,
    yaml: yamlLanguage,
    yml: yamlLanguage,
    sql: StandardSQL.language,
    go: goLanguage,
    golang: goLanguage,
    rs: rustLanguage,
    rust: rustLanguage,
    diff: diffLanguage,
    patch: diffLanguage,
};

export function codeLanguage(info: string): Language | null {
    return Object.hasOwn(languages, info.toLowerCase()) ? languages[info.toLowerCase()]! : null;
}
