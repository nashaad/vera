import { memo, useRef } from "react";
import { marked, type Token } from "marked";

import { renderBlock } from "./MarkdownBlocks.tsx";
import { inlineTokens } from "./MarkdownInline.tsx";
import { lexMarkdown, MARKDOWN_OPTIONS, type MarkdownLexState } from "./MarkdownLexer.ts";

export { isClosedFence } from "./MarkdownBlocks.tsx";

export function Inline({ text }: { readonly text: string }) {
    return <>{inlineTokens(marked.Lexer.lexInline(text, MARKDOWN_OPTIONS), "i", { fade: false, links: true })}</>;
}

export interface MarkdownProps {
    readonly text: string;
    readonly entryId?: string;
    readonly document?: boolean;
    // Fades in the words of the last block as they arrive; for text that is still streaming.
    readonly fade?: boolean;
}

interface MarkdownBlockProps {
    readonly token: Token;
    readonly index: number;
    readonly fade: boolean;
    readonly headingOffset: number;
}

const MarkdownBlock = memo(function MarkdownBlock({ token, index, fade, headingOffset }: MarkdownBlockProps) {
    return renderBlock(token, String(index), fade, headingOffset);
});

export const Markdown = memo(function Markdown({ text, entryId, document = false, fade = false }: MarkdownProps) {
    const state = useRef<MarkdownLexState | undefined>(undefined);
    state.current = lexMarkdown(text, state.current);
    const blocks = state.current.tokens.filter((token) => token.type !== "space" && token.type !== "def");
    return (
        <div className="assistant-text" data-find-entry={entryId}>
            {blocks.map((token, i) => <MarkdownBlock key={i} token={token} index={i} fade={fade && i === blocks.length - 1} headingOffset={document ? 0 : 2} />)}
        </div>
    );
});
