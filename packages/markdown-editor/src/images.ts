// Inline image previews. A widget below the source line, so the markdown
// text stays visible and editable rather than being replaced by the image.

import {
  Decoration,
  type DecorationSet,
  EditorView,
  WidgetType,
} from "@codemirror/view";
import { RangeSetBuilder, StateField, type EditorState } from "@codemirror/state";
import { syntaxTree } from "@codemirror/language";
import type { AssetHost } from "./assets";
import { keptSource, previewStale } from "./keep-source";
import { isLiteralText } from "./image-place";

const IMAGE_RE = /!\[[^\]]*\]\(([^)\s]+)(?:\s+"[^"]*")?\)/g;

// Options ride in the alt text after pipes, the way Obsidian writes size:
// ![alt|400], ![alt|400x300], ![alt|wide], ![alt|small|left]. Order does
// not matter and either option can be left out. Anything without a size
// is capped by CSS rather than shown at its natural size, so a screenshot
// does not fill the pane.
const PIXELS_RE = /^\d+(?:x\d+)?$/;
const NAMED = new Set(["small", "full", "wide"]);
const ALIGN = new Set(["left", "center", "right"]);

type Parts = { alt: string; size: string; align: string };

function parseAlt(raw: string): Parts {
  const [alt = "", ...rest] = raw.split("|");
  const parts: Parts = { alt, size: "", align: "" };
  for (const token of rest) {
    const value = token.trim();
    if (ALIGN.has(value)) parts.align = value;
    else if (NAMED.has(value) || PIXELS_RE.test(value)) parts.size = value;
  }
  return parts;
}

function writeAlt({ alt, size, align }: Parts) {
  return alt + (size ? `|${size}` : "") + (align ? `|${align}` : "");
}

class ImageWidget extends WidgetType {
  readonly width: string;
  readonly height: string;
  readonly named: string;

  constructor(
    readonly src: string,
    // The address as written in the markdown, which stays the same when the saved version changes.
    readonly ref: string,
    readonly parts: Parts,
    // Where the alt text sits in the document, so the option buttons can
    // rewrite it. Rebuilt on every change, so it never goes stale.
    readonly altFrom: number,
    readonly altTo: number,
  ) {
    super();
    const pixels = PIXELS_RE.test(parts.size) ? parts.size.split("x") : null;
    this.width = pixels?.[0] ?? "";
    this.height = pixels?.[1] ?? "";
    this.named = NAMED.has(parts.size) ? parts.size : "";
  }

  override eq(other: ImageWidget) {
    return (
      other.src === this.src &&
      other.parts.alt === this.parts.alt &&
      other.parts.size === this.parts.size &&
      other.parts.align === this.parts.align &&
      other.altFrom === this.altFrom
    );
  }

  // Every option button is the same move: change one field, write the
  // whole alt back. Undo steps back to the previous option.
  set(view: EditorView, patch: Partial<Parts>) {
    view.dispatch({
      changes: {
        from: this.altFrom,
        to: this.altTo,
        insert: writeAlt({ ...this.parts, ...patch }),
      },
      userEvent: "input",
    });
  }

  toDOM(view: EditorView) {
    const wrap = document.createElement("div");
    const img = document.createElement("img");
    // Listeners go on once, when the picture is created; later updates reuse it.
    img.addEventListener("load", () => {
      wrap.classList.remove("cm-md-image-broken");
      view.requestMeasure();
    });
    // A broken ref should read as broken, not as a blank gap.
    img.addEventListener("error", () => wrap.classList.add("cm-md-image-broken"));
    // The frame shrinks to the picture, so the toolbar and the grip sit
    // on the image's own corners wherever justification puts it.
    const frame = document.createElement("div");
    frame.className = "cm-md-image-frame";
    frame.appendChild(img);
    wrap.appendChild(frame);
    this.fill(wrap, img, view);
    return wrap;
  }

  // The same picture element is kept when only its address or options change,
  // so a new save version does not collapse it while it reloads.
  override updateDOM(dom: HTMLElement, view: EditorView, from: ImageWidget) {
    if (from.ref !== this.ref) return false;
    const img = dom.querySelector("img");
    if (!img) return false;
    this.fill(dom, img, view);
    return true;
  }

  // Brings a picture up to date with this widget. toDOM and updateDOM both end here.
  fill(wrap: HTMLElement, img: HTMLImageElement, view: EditorView) {
    const broken = wrap.classList.contains("cm-md-image-broken");
    const changed = img.getAttribute("src") !== this.src;
    wrap.className = "cm-md-image";
    if (this.named) wrap.classList.add(`cm-md-image-${this.named}`);
    wrap.classList.add(`cm-md-align-${this.parts.align || "center"}`);
    if (broken && !changed) wrap.classList.add("cm-md-image-broken");
    if (changed) img.src = this.src;
    img.alt = this.parts.alt;
    img.style.maxHeight = "";
    img.style.maxWidth = "";
    img.style.width = "";
    img.style.height = "";
    if (this.width || this.height) {
      // An explicit size wins over the CSS cap, in both directions.
      img.style.maxHeight = "none";
      img.style.maxWidth = "none";
    }
    if (this.width) img.style.width = `${this.width}px`;
    if (this.height) img.style.height = `${this.height}px`;
    // The buttons and the grip hold this widget's positions, so they are made again.
    wrap.querySelector(".cm-md-image-bar")?.remove();
    wrap.querySelector(".cm-md-image-grip")?.remove();
    // The bar takes its own row above the picture, so it never covers the source line.
    wrap.prepend(this.bar(view));
    wrap.querySelector(".cm-md-image-frame")?.appendChild(this.handle(view, img));
  }

  bar(view: EditorView) {
    const bar = document.createElement("div");
    bar.className = "cm-md-image-bar";
    const current = this.named || this.width || "fit";
    for (const [label, value] of SIZE_CHOICES) {
      bar.appendChild(
        this.button(label, value === current, () =>
          this.set(view, { size: value === "fit" ? "" : value }),
        ),
      );
    }
    const gap = document.createElement("span");
    gap.className = "cm-md-image-bar-gap";
    bar.appendChild(gap);
    for (const [label, value] of ALIGN_CHOICES) {
      bar.appendChild(
        this.button(label, value === (this.parts.align || "center"), () =>
          this.set(view, { align: value }),
        ),
      );
    }
    return bar;
  }

  button(label: string, active: boolean, run: () => void) {
    const button = document.createElement("button");
    button.type = "button";
    button.textContent = label;
    button.className = active ? "active" : "";
    button.addEventListener("mousedown", (event) => {
      event.preventDefault();
      run();
    });
    return button;
  }

  // Drag the corner to set an exact pixel width. The image follows the
  // pointer live; the document only changes once, on release, so undo
  // steps back to the width you started from.
  handle(view: EditorView, img: HTMLImageElement) {
    const grip = document.createElement("div");
    grip.className = "cm-md-image-grip";
    grip.addEventListener("mousedown", (event) => {
      event.preventDefault();
      event.stopPropagation();
      const startX = event.clientX;
      const startWidth = img.getBoundingClientRect().width;
      // A right-aligned image has its grip on the side that grows the
      // wrong way, so the drag direction flips with it.
      const sign = this.parts.align === "right" ? -1 : 1;
      let next = startWidth;
      const move = (moveEvent: MouseEvent) => {
        const delta = (moveEvent.clientX - startX) * sign;
        next = Math.max(40, Math.round(startWidth + delta));
        img.style.maxWidth = "none";
        img.style.maxHeight = "none";
        img.style.width = `${next}px`;
        img.style.height = "auto";
      };
      const up = () => {
        window.removeEventListener("mousemove", move);
        window.removeEventListener("mouseup", up);
        if (Math.round(next) === Math.round(startWidth)) return;
        this.set(view, { size: `${Math.round(next)}` });
      };
      window.addEventListener("mousemove", move);
      window.addEventListener("mouseup", up);
    });
    return grip;
  }
}

const SIZE_CHOICES: Array<[string, string]> = [
  ["small", "small"],
  ["fit", "fit"],
  ["full", "full"],
  ["wide", "wide"],
];

const ALIGN_CHOICES: Array<[string, string]> = [
  ["left", "left"],
  ["center", "center"],
  ["right", "right"],
];

const HIDE = Decoration.replace({});

function build(state: EditorState, host: AssetHost): DecorationSet {
  const builder = new RangeSetBuilder<Decoration>();
  const doc = state.doc;
  // Lines holding a cursor keep their source visible; everywhere else the
  // picture stands in for the markdown that produced it.
  const active = new Set<number>();
  for (const range of state.selection.ranges) {
    const first = doc.lineAt(range.from).number;
    const last = doc.lineAt(range.to).number;
    for (let n = first; n <= last; n += 1) active.add(n);
  }

  for (let n = 1; n <= doc.lines; n += 1) {
    const line = doc.line(n);
    const pictures: ImageWidget[] = [];
    for (const match of line.text.matchAll(IMAGE_RE)) {
      const ref = match[1] ?? "";
      const altRaw = match[0].slice(2, match[0].indexOf("]"));
      const matchFrom = line.from + match.index;
      const matchTo = matchFrom + match[0].length;
      const altFrom = matchFrom + 2;
      const src = host.resolve ? host.resolve(ref) : ref;
      // Inside code the reference is text, not an image, so it gets no picture.
      if (isLiteralText(state, matchFrom, matchTo)) continue;
      if (!src || keptSource(state, line.from, line.to)) continue;
      if (!active.has(n)) builder.add(matchFrom, matchTo, HIDE);
      pictures.push(new ImageWidget(src, ref, parseAlt(altRaw), altFrom, altFrom + altRaw.length));
    }
    // The builder takes ranges in document order, so the pictures follow every hidden reference of the line.
    for (const widget of pictures) {
      builder.add(line.to, line.to, Decoration.widget({ widget, block: true, side: 1 }));
    }
  }

  return builder.finish();
}

// Block widgets have to come from a state field: CodeMirror rejects them
// when a view plugin supplies them.
export function imagePreview(host: AssetHost) {
  const field = StateField.define<DecorationSet>({
    create: (state) => build(state, host),
    // A tree that arrives after the first build changes which matches are code, so it rebuilds too.
    update: (value, tr) =>
      previewStale(tr) || syntaxTree(tr.startState) !== syntaxTree(tr.state) ? build(tr.state, host) : value,
    provide: (f) => EditorView.decorations.from(f),
  });
  return [field];
}
