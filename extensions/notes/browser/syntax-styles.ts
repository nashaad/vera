export function installSyntaxStyles(doc: Document): void {
    const id = "notes-syntax-colors";
    if (doc.getElementById(id)) return;
    const style = doc.createElement("style");
    style.id = id;
    style.textContent = `
        :root {
            --notes-syntax-comment: var(--vera-syntax-comment);
            --notes-syntax-string: var(--vera-syntax-string);
            --notes-syntax-number: var(--vera-syntax-number);
            --notes-syntax-keyword: var(--vera-syntax-keyword);
            --notes-syntax-function: var(--vera-syntax-function);
            --notes-syntax-type: var(--vera-syntax-type);
            --notes-syntax-property: var(--vera-syntax-property);
            --notes-syntax-tag: var(--vera-syntax-tag);
        }
    `;
    doc.head.append(style);
}
