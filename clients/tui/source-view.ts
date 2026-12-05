import {
    CodeRenderable,
    LineNumberRenderable,
    pathToFiletype,
    type RenderContext,
    type SyntaxStyle,
} from "@opentui/core";
import type { TuiTheme } from "./theme.ts";

export function createTuiSourceView(
    renderer: RenderContext,
    path: string,
    content: string,
    syntaxStyle: SyntaxStyle,
    theme: TuiTheme,
): LineNumberRenderable {
    const code = new CodeRenderable(renderer, {
        content,
        filetype: pathToFiletype(path),
        syntaxStyle,
        fg: theme.text,
        width: "100%",
        flexGrow: 1,
        flexShrink: 1,
        wrapMode: "word",
        selectable: true,
        conceal: false,
    });
    return new LineNumberRenderable(renderer, {
        target: code,
        width: "100%",
        alignSelf: "stretch",
        marginRight: 1,
        minWidth: 1,
        paddingRight: 2,
        fg: theme.muted,
        bg: theme.background,
    });
}

export function repaintTuiSourceView(
    view: LineNumberRenderable,
    syntaxStyle: SyntaxStyle,
    theme: TuiTheme,
): void {
    view.fg = theme.muted;
    view.bg = theme.background;
    const code = view.getChildren().find((child) => child instanceof CodeRenderable);
    if (code instanceof CodeRenderable) {
        code.fg = theme.text;
        code.syntaxStyle = syntaxStyle;
    }
}
