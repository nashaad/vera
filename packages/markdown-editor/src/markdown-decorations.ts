// Live-preview decorations for the CM6 markdown editor. Pure visual
// overlay: never rewrites the text buffer, so vertical whitespace and
// every byte round-trip exactly as typed.
//
// Strategy: a ViewPlugin walks the Lezer markdown syntax tree on each
// viewport / doc / selection change. For each interesting node it emits
// either a Decoration.mark (style a range), Decoration.replace (hide a
// marker), Decoration.widget (insert a virtual element like a
// checkbox), or Decoration.line (style the whole line). Hiding only
// happens when the cursor is not on the same line as the marker.

import {
  Decoration,
  type DecorationSet,
  EditorView,
  ViewPlugin,
  type ViewUpdate,
  WidgetType,
} from "@codemirror/view";
import { syntaxTree } from "@codemirror/language";
import type { SyntaxNodeRef } from "@lezer/common";
import { keptLines, previewStale } from "./keep-source";

const HIDE = Decoration.replace({});

const MARK = {
  bold: Decoration.mark({ class: "cm-md-bold" }),
  italic: Decoration.mark({ class: "cm-md-italic" }),
  strike: Decoration.mark({ class: "cm-md-strike" }),
  codeInline: Decoration.mark({ class: "cm-md-code-inline" }),
  marker: Decoration.mark({ class: "cm-md-marker" }),
  bullet: Decoration.mark({ class: "cm-md-bullet" }),
  blockquote: Decoration.mark({ class: "cm-md-blockquote" }),
  calloutTitle: Decoration.mark({ class: "cm-md-callout-title" }),
  tableDelim: Decoration.mark({ class: "cm-md-table-delim" }),
  tableHeadCell: Decoration.mark({ class: "cm-md-table-head-cell" }),
};

const LINE = {
  h1: Decoration.line({ attributes: { class: "cm-md-h1" } }),
  h2: Decoration.line({ attributes: { class: "cm-md-h2" } }),
  h3: Decoration.line({ attributes: { class: "cm-md-h3" } }),
  h4: Decoration.line({ attributes: { class: "cm-md-h4" } }),
  h5: Decoration.line({ attributes: { class: "cm-md-h5" } }),
  h6: Decoration.line({ attributes: { class: "cm-md-h6" } }),
  blockquote: Decoration.line({ attributes: { class: "cm-md-blockquote" } }),
  hr: Decoration.line({ attributes: { class: "cm-md-hr-line" } }),
  codeBlock: Decoration.line({ attributes: { class: "cm-md-code-block" } }),
  codeBlockFirst: Decoration.line({ attributes: { class: "cm-md-code-block cm-md-code-block-first" } }),
  codeBlockLast: Decoration.line({ attributes: { class: "cm-md-code-block cm-md-code-block-last" } }),
  taskDone: Decoration.line({ attributes: { class: "cm-md-task-done" } }),
  calloutNote: Decoration.line({ attributes: { class: "cm-md-callout cm-md-callout-note" } }),
  calloutTip: Decoration.line({ attributes: { class: "cm-md-callout cm-md-callout-tip" } }),
  calloutWarn: Decoration.line({ attributes: { class: "cm-md-callout cm-md-callout-warning" } }),
  calloutDanger: Decoration.line({ attributes: { class: "cm-md-callout cm-md-callout-danger" } }),
  table: Decoration.line({ attributes: { class: "cm-md-table-row" } }),
  tableFirst: Decoration.line({ attributes: { class: "cm-md-table-row cm-md-table-first" } }),
  tableLast: Decoration.line({ attributes: { class: "cm-md-table-row cm-md-table-last" } }),
  tableSep: Decoration.line({ attributes: { class: "cm-md-table-row cm-md-table-sep" } }),
};

const HEADING_LINE: Record<number, ReturnType<typeof Decoration.line>> = {
  1: LINE.h1, 2: LINE.h2, 3: LINE.h3, 4: LINE.h4, 5: LINE.h5, 6: LINE.h6,
};

class TaskCheckboxWidget extends WidgetType {
  constructor(readonly checked: boolean, readonly pos: number) { super(); }
  override eq(other: TaskCheckboxWidget) { return other.checked === this.checked; }
  toDOM() {
    const el = document.createElement("span");
    el.className = "cm-md-task-checkbox" + (this.checked ? " cm-md-task-checked" : "");
    el.setAttribute("data-pos", String(this.pos));
    el.setAttribute("role", "checkbox");
    el.setAttribute("aria-checked", this.checked ? "true" : "false");
    return el;
  }
  override ignoreEvent() { return false; }
}

class HrWidget extends WidgetType {
  toDOM() {
    const el = document.createElement("span");
    el.className = "cm-md-hr";
    return el;
  }
}

class IframeWidget extends WidgetType {
  constructor(
    readonly src: string,
    readonly height: number,
    readonly from: number,
  ) { super(); }

  override eq(other: IframeWidget) {
    return other.src === this.src && other.height === this.height;
  }

  toDOM(view: EditorView) {
    const wrapper = document.createElement("div");
    wrapper.className = "cm-md-embed";

    const bar = document.createElement("div");
    bar.className = "cm-md-embed-bar";
    let host = "Embedded content";
    try { host = new URL(this.src).hostname; } catch { /* validated before construction */ }
    bar.append(host);

    const edit = document.createElement("button");
    edit.type = "button";
    edit.textContent = "Edit source";
    edit.addEventListener("click", () => {
      view.dispatch({ selection: { anchor: this.from }, scrollIntoView: true });
      view.focus();
    });
    bar.append(edit);

    const frame = document.createElement("iframe");
    frame.src = this.src;
    frame.height = String(this.height);
    frame.width = "100%";
    frame.loading = "lazy";
    frame.allow = "autoplay; encrypted-media; fullscreen; picture-in-picture";
    frame.sandbox.add("allow-scripts", "allow-same-origin", "allow-popups", "allow-popups-to-escape-sandbox");
    frame.setAttribute("title", `Preview from ${host}`);
    frame.setAttribute("frameborder", "0");

    wrapper.append(bar, frame);
    return wrapper;
  }

  override ignoreEvent() { return false; }
}

const CALLOUT_RE = /^\s*>\s*\[!(note|tip|warning|danger)\]\s*(.*)$/i;
const TASK_RE = /^(\s*(?:[-*+]|\d+\.)\s+)\[([ xX])\]\s/;
const ESCAPABLE_PUNCTUATION = /[!"#$%&'()*+,\-.\/:;<=>?@[\\\]^_`{|}~]/;

function escapedMarkers(text: string) {
  const offsets: number[] = [];
  for (let i = 0; i < text.length - 1; i++) {
    if (text[i] === "\\" && ESCAPABLE_PUNCTUATION.test(text[i + 1] ?? "")) {
      offsets.push(i);
      i++;
    }
  }
  return offsets;
}

function iframePreview(html: string, from: number) {
  const opening = html.match(/<iframe\b([^>]*)>/i);
  if (!opening) return null;

  const attributes = opening[1] ?? "";
  const src = attributes.match(/\bsrc\s*=\s*["']([^"']+)["']/i)?.[1];
  if (!src) return null;

  let url: URL;
  try { url = new URL(src.replaceAll("&amp;", "&")); } catch { return null; }
  if (url.protocol !== "https:") return null;

  const requestedHeight = Number(attributes.match(/\bheight\s*=\s*["']?(\d+)/i)?.[1] ?? 300);
  const height = Math.max(120, Math.min(requestedHeight, 600));
  return new IframeWidget(url.toString(), height, from);
}

function calloutLine(type: string) {
  const t = type.toLowerCase();
  if (t === "tip") return LINE.calloutTip;
  if (t === "warning") return LINE.calloutWarn;
  if (t === "danger") return LINE.calloutDanger;
  return LINE.calloutNote;
}

function buildDecorations(view: EditorView): DecorationSet {
  const doc = view.state.doc;
  const sel = view.state.selection;
  // Cursor line set: any line touched by any selection range counts as
  // "active" so multi-cursor edits don't flash markers in and out.
  const activeLines = new Set<number>();
  for (const r of sel.ranges) {
    const from = doc.lineAt(r.from).number;
    const to = doc.lineAt(r.to).number;
    for (let n = from; n <= to; n++) activeLines.add(n);
  }
  for (const { from, to } of view.visibleRanges) keptLines(view.state, from, to, activeLines);

  // Collect line-level decorations first (need to be sorted by `from`).
  // Then collect mark/replace decorations. Finally emit in order via the
  // sorted range set.
  type Entry = { from: number; to: number; deco: Decoration; sortPri: number };
  const entries: Entry[] = [];

  const push = (from: number, to: number, deco: Decoration, sortPri = 0) => {
    if (from > to) return;
    entries.push({ from, to, deco, sortPri });
  };

  // Track code-block line ranges so we don't apply inline decorations
  // inside fenced code (Lezer already stops descending into the body,
  // but we want to mark the lines themselves).
  const codeBlockRanges: Array<{ from: number; to: number }> = [];

  // Fence lines hide only when the cursor is outside the whole block.
  // Hiding them per-line means that typing on the body line makes the
  // ```lang line vanish under the cursor, which reads as the block
  // having disappeared.
  const activeCodeBlocks: Array<{ from: number; to: number }> = [];
  const insideActiveCodeBlock = (pos: number) =>
    activeCodeBlocks.some((r) => pos >= r.from && pos <= r.to);

  // Walk syntax tree across visible ranges only, for perf.
  for (const { from: vFrom, to: vTo } of view.visibleRanges) {
    syntaxTree(view.state).iterate({
      from: vFrom,
      to: vTo,
      enter: (node: SyntaxNodeRef) => {
        const name = node.type.name;
        const from = node.from;
        const to = node.to;
        const line = doc.lineAt(from);
        const lineActive = activeLines.has(line.number);

        if (name === "HTMLBlock") {
          const endLine = doc.lineAt(to);
          let blockActive = false;
          for (let n = line.number; n <= endLine.number; n++) {
            if (activeLines.has(n)) {
              blockActive = true;
              break;
            }
          }
          if (!blockActive) {
            const widget = iframePreview(doc.sliceString(from, to), from);
            if (widget) push(from, to, Decoration.replace({ widget, block: true }), 20);
          }
          return;
        }

        // ATXHeading1..6 (and SetextHeading1/2). We handle ATX which is
        // by far the common case. The mark child is HeaderMark.
        if (/^ATXHeading[1-6]$/.test(name)) {
          const level = Number(name.slice(-1));
          push(line.from, line.from, HEADING_LINE[level] ?? LINE.h6, -10);
          return;
        }

        if (name === "HeaderMark") {
          // The "# " marker. Hide trailing space too if present.
          if (!lineActive) {
            const end = Math.min(to + 1, doc.length);
            const after = doc.sliceString(to, end);
            const hideTo = after === " " ? end : to;
            push(from, hideTo, HIDE, 5);
          } else {
            push(from, to, MARK.marker, 5);
          }
          return;
        }

        if (name === "StrongEmphasis") {
          push(from, to, MARK.bold, 1);
          if (!lineActive) {
            push(from, from + 2, HIDE, 5);
            push(to - 2, to, HIDE, 5);
          } else {
            push(from, from + 2, MARK.marker, 5);
            push(to - 2, to, MARK.marker, 5);
          }
          return;
        }

        if (name === "Emphasis") {
          push(from, to, MARK.italic, 1);
          if (!lineActive) {
            push(from, from + 1, HIDE, 5);
            push(to - 1, to, HIDE, 5);
          } else {
            push(from, from + 1, MARK.marker, 5);
            push(to - 1, to, MARK.marker, 5);
          }
          return;
        }

        if (name === "Strikethrough") {
          push(from, to, MARK.strike, 1);
          if (!lineActive) {
            push(from, from + 2, HIDE, 5);
            push(to - 2, to, HIDE, 5);
          } else {
            push(from, from + 2, MARK.marker, 5);
            push(to - 2, to, MARK.marker, 5);
          }
          return;
        }

        if (name === "InlineCode") {
          push(from, to, MARK.codeInline, 1);
          // The backticks are at from and to-1 (single-tick form).
          if (!lineActive) {
            // Find leading + trailing backticks.
            const text = doc.sliceString(from, to);
            const m = text.match(/^`+/);
            const n = m ? m[0].length : 1;
            push(from, from + n, HIDE, 5);
            push(to - n, to, HIDE, 5);
          }
          return;
        }

        if (name === "Link") {
          // Lezer markdown Link node: [text](url). Find the parts via
          // text scan; the children are LinkMark + URL but pattern
          // matching the slice is simpler and robust.
          const text = doc.sliceString(from, to);
          const m = text.match(/^\[([^\]]*)\]\(([^)]*)\)$/);
          if (m) {
            const labelStart = from + 1;
            const labelEnd = labelStart + (m[1] ?? "").length;
            const urlStart = labelEnd + 2; // ](
            const urlEnd = to - 1; // )
            push(labelStart, labelEnd, Decoration.mark({
              class: "cm-md-link cm-md-link-clickable",
              attributes: { "data-md-link": m[2] ?? "" },
            }), 2);
            // A backslash can escape punctuation in a link label, as in
            // `[\<ins>](url)`. It belongs in the source but not in the
            // rendered label. Keep it visible on the active line so the
            // escape remains discoverable and editable.
            for (const offset of escapedMarkers(m[1] ?? "")) {
              const markerFrom = labelStart + offset;
              push(markerFrom, markerFrom + 1, lineActive ? MARK.marker : HIDE, 6);
            }
            if (!lineActive) {
              push(from, labelStart, HIDE, 5);          // [
              push(labelEnd, to, HIDE, 5);              // ](url)
            } else {
              push(from, labelStart, MARK.marker, 5);
              push(labelEnd, urlStart, MARK.marker, 5);
              push(urlStart, urlEnd, MARK.marker, 5);
              push(urlEnd, to, MARK.marker, 5);
            }
          }
          return;
        }

        if (name === "Blockquote") {
          // A blockquote spans multiple lines. Check for callout on
          // the first line, otherwise standard blockquote styling.
          const firstLine = doc.lineAt(from);
          const calloutMatch = firstLine.text.match(CALLOUT_RE);
          if (calloutMatch) {
            const type = calloutMatch[1] ?? "note";
            const lineClass = calloutLine(type);
            // Style every line in the blockquote with the callout class.
            let pos = firstLine.from;
            const endLine = doc.lineAt(to);
            for (let n = firstLine.number; n <= endLine.number; n++) {
              const ln = doc.line(n);
              push(ln.from, ln.from, lineClass, -10);
              pos = ln.to + 1;
              void pos;
            }
            // Mark the "[!type]" portion as the title.
            const tagStart = firstLine.text.indexOf("[!");
            const tagEnd = firstLine.text.indexOf("]", tagStart);
            if (tagStart >= 0 && tagEnd > tagStart) {
              push(
                firstLine.from + tagStart,
                firstLine.from + tagEnd + 1,
                MARK.calloutTitle,
                2,
              );
            }
          } else {
            const endLine = doc.lineAt(to);
            for (let n = firstLine.number; n <= endLine.number; n++) {
              const ln = doc.line(n);
              push(ln.from, ln.from, LINE.blockquote, -10);
            }
          }
          return;
        }

        if (name === "QuoteMark") {
          // "> " marker at line start. Hide unless cursor on this line.
          if (!lineActive) {
            const end = Math.min(to + 1, doc.length);
            const after = doc.sliceString(to, end);
            const hideTo = after === " " ? end : to;
            push(from, hideTo, HIDE, 5);
          } else {
            push(from, to, MARK.marker, 5);
          }
          return;
        }

        if (name === "HorizontalRule") {
          push(line.from, line.from, LINE.hr, -10);
          if (!lineActive) {
            push(from, to, Decoration.replace({ widget: new HrWidget() }), 5);
          }
          return;
        }

        if (name === "FencedCode") {
          const startLine = doc.lineAt(from);
          const endLine = doc.lineAt(to);
          codeBlockRanges.push({ from: startLine.from, to: endLine.to });
          for (let n = startLine.number; n <= endLine.number; n++) {
            if (activeLines.has(n)) {
              activeCodeBlocks.push({ from: startLine.from, to: endLine.to });
              break;
            }
          }
          for (let n = startLine.number; n <= endLine.number; n++) {
            const ln = doc.line(n);
            const cls =
              n === startLine.number ? LINE.codeBlockFirst :
              n === endLine.number ? LINE.codeBlockLast :
              LINE.codeBlock;
            push(ln.from, ln.from, cls, -10);
          }
          return;
        }

        if (name === "CodeMark") {
          // The ``` fence line marker. Hide the whole line when cursor
          // is not on it. The CodeMark node only covers the backticks;
          // we hide the entire line for cleanliness.
          if (!lineActive && !insideActiveCodeBlock(from)) {
            const ln = doc.lineAt(from);
            // Only hide if this CodeMark is at the start of its line
            // (i.e. it's a fence, not inline backticks).
            if (ln.text.trimStart().startsWith("```") || ln.text.trimStart().startsWith("~~~")) {
              push(ln.from, ln.to, HIDE, 5);
            }
          }
          return;
        }

        // Task list items: handle the [ ] / [x] portion. The Lezer
        // grammar emits Task / TaskMarker depending on extensions; we
        // also fall back to a regex scan on the line for safety.
        if (name === "Task" || name === "TaskMarker") {
          // Handled at the ListItem level below to keep one source of truth.
          return;
        }

        if (name === "ListItem") {
          const itemLine = doc.lineAt(from);
          const taskMatch = itemLine.text.match(TASK_RE);
          if (taskMatch) {
            const bulletAndSpace = taskMatch[1] ?? "";
            const checked = (taskMatch[2] ?? "").toLowerCase() === "x";
            const cbStart = itemLine.from + bulletAndSpace.length;
            const cbEnd = cbStart + 3; // "[x]" or "[ ]"
            // Hide the bullet marker too (e.g. "- ") when not active,
            // since the widget takes its place visually.
            const bulletStart = itemLine.from + (bulletAndSpace.length - bulletAndSpace.trimStart().length);
            push(
              cbStart,
              cbEnd,
              Decoration.replace({ widget: new TaskCheckboxWidget(checked, cbStart) }),
              5,
            );
            // Hide the space after [x]
            const afterCb = Math.min(cbEnd + 1, doc.length);
            if (doc.sliceString(cbEnd, afterCb) === " ") {
              push(cbEnd, afterCb, HIDE, 5);
            }
            if (checked) {
              push(itemLine.from, itemLine.from, LINE.taskDone, -10);
            }
            push(bulletStart, cbStart, activeLines.has(itemLine.number) ? MARK.bullet : HIDE, 5);
          }
          return;
        }

        if (name === "Table") {
          // Columns can only line up if every cell shares a character
          // width, so the whole table goes monospace and the pipes fade
          // to rules. The delimiter row collapses to a hairline unless
          // the cursor is in the table and you need to edit it.
          const first = doc.lineAt(from);
          const last = doc.lineAt(to);
          for (let n = first.number; n <= last.number; n++) {
            const row = doc.line(n);
            let deco = LINE.table;
            if (n === first.number) deco = LINE.tableFirst;
            else if (n === last.number) deco = LINE.tableLast;
            push(row.from, row.from, deco, -10);
          }
          return;
        }

        if (name === "TableDelimiter") {
          const row = doc.lineAt(from);
          // The whole-row delimiter (the "|---|---|" separator).
          if (from === row.from && to === row.to) {
            if (!activeLines.has(row.number)) {
              push(row.from, row.from, LINE.tableSep, -9);
            }
            return;
          }
          push(from, to, MARK.tableDelim, 4);
          return;
        }

        if (name === "TableCell" && node.node.parent?.name === "TableHeader") {
          push(from, to, MARK.tableHeadCell, 4);
          return;
        }

        if (name === "ListMark") {
          // "- " / "* " / "1. " marker. Tint it but don't hide.
          push(from, to, MARK.bullet, 4);
          return;
        }

        if (name === "EmphasisMark" || name === "CodeMark" || name === "LinkMark") {
          // Already handled at parent level; suppress noise.
          return;
        }
      },
    });
  }

  // Decoration.set with sort=true orders by `from` and by CodeMirror's own
  // startSide rules, which a hand-rolled comparator gets wrong: line
  // decorations and the marks starting at the same offset have to interleave
  // in a specific order or the range set rejects them.
  return Decoration.set(
    entries.map((e) => e.deco.range(e.from, e.to)),
    true,
  );
}

export const markdownDecorations = ViewPlugin.fromClass(
  class {
    decorations: DecorationSet;
    constructor(view: EditorView) {
      this.decorations = buildDecorations(view);
    }
    update(u: ViewUpdate) {
      if (u.docChanged || u.viewportChanged || u.selectionSet || u.transactions.some(previewStale)) {
        this.decorations = buildDecorations(u.view);
      }
    }
  },
  {
    decorations: (v) => v.decorations,
    provide: (plugin) =>
      EditorView.atomicRanges.of((view) => {
        return view.plugin(plugin)?.decorations ?? Decoration.none;
      }),
  },
);

// Click handlers: link open + task checkbox toggle. Returned as a
// separate extension so callers can omit it in read-only mode if needed.
export const markdownInteractions = EditorView.domEventHandlers({
  mousedown(event, view) {
    const target = event.target as HTMLElement | null;
    if (!target) return false;

    // Task checkbox toggle.
    const cb = target.closest(".cm-md-task-checkbox") as HTMLElement | null;
    if (cb) {
      const pos = Number(cb.getAttribute("data-pos"));
      if (!Number.isFinite(pos)) return false;
      const cur = view.state.doc.sliceString(pos, pos + 3);
      const next = cur === "[ ]" ? "[x]" : "[ ]";
      view.dispatch({ changes: { from: pos, to: pos + 3, insert: next } });
      event.preventDefault();
      return true;
    }

    // Link open: cmd / ctrl click.
    const link = target.closest("[data-md-link]") as HTMLElement | null;
    if (link) {
      const isMod = event.metaKey || event.ctrlKey;
      if (isMod) {
        const href = link.getAttribute("data-md-link");
        if (href) {
          window.open(href, "_blank", "noopener,noreferrer");
          event.preventDefault();
          return true;
        }
      }
    }
    return false;
  },
});
