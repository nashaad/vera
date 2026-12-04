import {Strikethrough, Table, TaskList, type MarkdownConfig} from "@lezer/markdown";

export const notesFlavor: MarkdownConfig[] = [Strikethrough, Table, TaskList];
