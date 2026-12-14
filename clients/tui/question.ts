import {
    BoxRenderable,
    fg,
    type Renderable,
    type RenderContext,
    ScrollBoxRenderable,
    StyledText,
    TextRenderable,
} from "@opentui/core";

import { dialogHeaderNode } from "./dialog-header.ts";

import type {
    AgentUpdate,
    UiResponseCommand,
    UserQuestionUiRequestUpdate,
} from "../../src/engine/protocol.ts";
import { isUserQuestionUiRequestUpdate } from "../../src/engine/protocol.ts";
import {
    TUI_ACCENT,
    TUI_ELEMENT,
    TUI_INPUT,
    TUI_MUTED,
    TUI_PANEL,
    TUI_TEXT,
} from "./state.ts";
import {
    attachDialogRowPointer,
    DIALOG_CARD_Z_INDEX,
    DIALOG_GUTTER_WIDTH,
    DIALOG_SHORT_TERMINAL_HEIGHT,
    type DialogRowPointer,
} from "./dialog-chrome.ts";
import { tuiBindingId } from "./keymap.ts";
import { monotonicNow } from "./monotonic-clock.ts";
import {
    createTuiSingleLineTextarea,
    insertTuiSingleLinePaste,
    tuiTextareaKey,
} from "./single-line-editor.ts";

const QUESTION_TWO_COLUMN_WIDTH = 80;

export interface TuiQuestionKey {
    readonly name: string;
    readonly sequence?: string;
    readonly ctrl?: boolean;
    readonly meta?: boolean;
    readonly option?: boolean;
    readonly shift?: boolean;
    readonly super?: boolean;
    readonly hyper?: boolean;
}

export interface TuiQuestionKeyResult {
    readonly handled: boolean;
    readonly response?: UiResponseCommand;
}

export const QUESTION_CHOICE_MAX_WIDTH = 92;

function displayedQuestionChoices(
    update: UserQuestionUiRequestUpdate,
): UserQuestionUiRequestUpdate["request"]["choices"] {
    const choices = update.request.choices;
    const index = choices.findIndex((choice) => choice.recommended === true);
    if (index <= 0) {
        return choices;
    }
    const recommended = choices[index];
    if (recommended === undefined) {
        return choices;
    }
    return [recommended, ...choices.filter((_, i) => i !== index)];
}

export interface TuiQuestionView {
    pointer?: DialogRowPointer;
    readonly box: BoxRenderable;
    readonly bar: BoxRenderable;
    readonly details: ScrollBoxRenderable;
    readonly detailsText: TextRenderable;
    readonly actions: BoxRenderable;
    readonly choiceAction: TextRenderable;
    readonly cancelAction: TextRenderable;
    focus(): void;
    update(update: UserQuestionUiRequestUpdate): void;
    handleKey(
        update: UserQuestionUiRequestUpdate,
        key: TuiQuestionKey,
    ): TuiQuestionKeyResult;
    handlePaste(text: string): boolean;
    repaint(): void;
}

export function createTuiQuestionView(
    renderer: RenderContext,
    now: () => number = monotonicNow,
): TuiQuestionView {
    let currentRequestId: string | undefined;
    let openedAt = 0;
    let lastUpdate: UserQuestionUiRequestUpdate | undefined;
    let selectedIndex = 0;
    let enteringCustom = false;
    let enteringNotes = false;
    let choiceRows: Renderable[] = [];

    const detailsText = new TextRenderable(renderer, {
        id: "question-details-text",
        content: "",
        fg: TUI_ACCENT,
        attributes: 1,
        marginLeft: DIALOG_GUTTER_WIDTH,
        height: "auto",
        wrapMode: "word",
        selectable: true,
    });
    const choicesColumn = new BoxRenderable(renderer, {
        id: "question-choices",
        width: "100%",
        maxWidth: QUESTION_CHOICE_MAX_WIDTH,
        height: "auto",
        marginTop: 1,
        flexDirection: "column",
        flexShrink: 0,
    });
    const customEditor = createTuiSingleLineTextarea(renderer, {
        id: "question-custom-answer",
        placeholder: "Type another answer",
    });
    const customEditorBox = new BoxRenderable(renderer, {
        id: "question-custom-answer-box",
        width: "auto",
        height: 1,
        flexGrow: 1,
        flexShrink: 1,
        backgroundColor: TUI_INPUT,
        paddingLeft: 1,
        paddingRight: 1,
    });
    customEditorBox.add(customEditor);
    const details = new ScrollBoxRenderable(renderer, {
        id: "question-details",
        width: "100%",
        flexGrow: 1,
        minHeight: 1,
        scrollY: true,
        scrollX: false,
        viewportCulling: true,
        contentOptions: {
            flexDirection: "column",
        },
    });
    const previewText = new TextRenderable(renderer, {
        id: "question-preview-text",
        content: "",
        fg: TUI_MUTED,
        width: "100%",
        height: "auto",
        wrapMode: "none",
        selectable: true,
    });
    const preview = new BoxRenderable(renderer, {
        id: "question-preview",
        height: "auto",
        flexGrow: 1,
        flexShrink: 1,
        marginLeft: 2,
        border: false,
        alignItems: "center",
        justifyContent: "center",
        visible: false,
    });
    const previewContent = new BoxRenderable(renderer, {
        id: "question-preview-content",
        width: 1,
        height: "auto",
        flexShrink: 0,
    });
    previewContent.add(previewText);
    preview.add(previewContent);
    const choicesRow = new BoxRenderable(renderer, {
        id: "question-choices-row",
        width: "100%",
        height: "auto",
        flexShrink: 0,
        flexDirection: "row",
    });
    choicesRow.add(choicesColumn);
    choicesRow.add(preview);

    const notesLabel = new TextRenderable(renderer, {
        id: "question-notes",
        content: "Notes:",
        fg: TUI_MUTED,
        width: 7,
        height: 1,
        flexShrink: 0,
    });
    const notesEditor = createTuiSingleLineTextarea(renderer, {
        id: "question-notes-entry",
        placeholder: "Optional context",
    });
    const notes = new BoxRenderable(renderer, {
        id: "question-notes-box",
        backgroundColor: TUI_INPUT,
        marginLeft: DIALOG_GUTTER_WIDTH,
        width: "100%",
        height: 1,
        marginTop: 1,
        flexShrink: 0,
        flexDirection: "row",
        paddingLeft: 1,
        paddingRight: 1,
        visible: false,
    });
    notes.add(notesLabel);
    notes.add(notesEditor);

    details.add(choicesRow);
    details.add(notes);

    const choiceAction = new TextRenderable(renderer, {
        id: "question-choice-action",
        content: "",
        fg: TUI_MUTED,
        width: "auto",
        height: 1,
        flexShrink: 0,
    });
    const cancelAction = new TextRenderable(renderer, {
        id: "question-cancel-action",
        content: "· esc dismiss",
        fg: TUI_MUTED,
        width: "auto",
        height: 1,
        flexShrink: 0,
    });
    const actions = new BoxRenderable(renderer, {
        id: "question-actions",
        width: "100%",
        height: "auto",
        maxHeight: 2,
        flexShrink: 0,
        marginTop: questionBottomPadding(renderer),
        flexDirection: "row",
        flexWrap: "wrap",
    });
    actions.add(choiceAction);
    actions.add(cancelAction);
    const bar = new BoxRenderable(renderer, {
        id: "question-bar",
        width: 1,
        border: ["left"],
        borderStyle: "heavy",
        borderColor: TUI_ACCENT,
        flexShrink: 0,
        visible: questionChromeVisible(renderer),
    });
    const panel = new BoxRenderable(renderer, {
        id: "question-panel",
        width: "100%",
        height: "auto",
        flexGrow: 1,
        flexDirection: "column",
        paddingLeft: 2,
        paddingRight: 2,
        paddingTop: questionBottomPadding(renderer),
        paddingBottom: questionBottomPadding(renderer),
    });
    panel.add(dialogHeaderNode(renderer, detailsText, ""));
    panel.add(details);
    panel.add(actions);
    const box = new BoxRenderable(renderer, {
        id: "question-box",
        border: false,
        backgroundColor: TUI_PANEL,
        position: "absolute",
        bottom: 0,
        left: questionSideInset(renderer),
        right: questionSideInset(renderer),
        height: "auto",
        maxHeight: questionMaxHeight(renderer),
        zIndex: DIALOG_CARD_Z_INDEX,
        flexDirection: "row",
        gap: 0,
        visible: false,
    });
    box.add(bar);
    box.add(panel);

    function renderChoices(update: UserQuestionUiRequestUpdate): void {
        customEditorBox.parent?.remove(customEditorBox);
        for (const row of choiceRows) {
            row.destroyRecursively();
        }
        choiceRows = [];
        const choices = displayedQuestionChoices(update);
        if (!enteringCustom && !enteringNotes) {
            choiceAction.content = update.request.allowCustom !== false && selectedIndex === choices.length
                ? "↑↓ select · enter to type your answer "
                : questionChoiceHint(update.request.allowNotes !== false);
        }
        choices.forEach((choice, index) => {
            const row = questionChoiceRow(renderer, {
                number: index + 1,
                label: choice.label,
                description: choice.description,
                recommended: choice.recommended,
                active: index === selectedIndex,
                pointer: view.pointer,
            });
            choicesColumn.add(row);
            choiceRows.push(row);
        });
        if (update.request.allowCustom !== false) {
            const otherIndex = choices.length;
            const other = questionChoiceRow(renderer, {
                number: otherIndex + 1,
                label: update.request.customLabel ?? "Other",
                ...(enteringCustom ? { answerEditor: customEditorBox } : {}),
                active: otherIndex === selectedIndex,
                pointer: view.pointer,
            });
            choicesColumn.add(other);
            choiceRows.push(other);
        }
        renderPreview(update);
        renderNotes();
    }

    function renderPreview(update: UserQuestionUiRequestUpdate): void {
        const content = displayedQuestionChoices(update)[selectedIndex]?.preview;
        const ownPane = previewWantsOwnPane(content);
        preview.visible = ownPane;
        previewText.content = ownPane ? content ?? "" : "";
        previewContent.width = ownPane ? previewWidth(content ?? "") : 1;
        previewContent.height = ownPane ? previewHeight(content ?? "") : 1;
    }

    function renderNotes(): void {
        notes.visible = enteringNotes || notesEditor.plainText.length > 0;
    }

    function applyLayout(): void {
        const stacked = renderer.width < QUESTION_TWO_COLUMN_WIDTH;
        choicesRow.flexDirection = stacked ? "column" : "row";
        choicesColumn.width = stacked || lastUpdate?.request.customLabel !== undefined ? "100%" : "50%";
        preview.marginLeft = stacked ? 0 : 2;
        preview.marginTop = stacked ? 1 : 0;
        preview.alignItems = stacked ? "flex-start" : "center";
        preview.justifyContent = stacked ? "flex-start" : "center";
    }

    const view: TuiQuestionView = {
        box,
        bar,
        details,
        detailsText,
        actions,
        choiceAction,
        cancelAction,
        focus(): void {
            if (enteringCustom) customEditor.focus();
            else if (enteringNotes) notesEditor.focus();
            else details.focus();
        },
        update(update): void {
            const previousQuestion = lastUpdate?.request.question;
            lastUpdate = update;
            box.maxHeight = questionMaxHeight(renderer);
            box.left = questionSideInset(renderer);
            box.right = questionSideInset(renderer);
            bar.visible = questionChromeVisible(renderer);
            panel.paddingTop = questionBottomPadding(renderer);
            panel.paddingBottom = questionBottomPadding(renderer);
            actions.marginTop = questionBottomPadding(renderer);
            applyLayout();
            if (previousQuestion !== update.request.question) detailsText.content = update.request.question;
            if (currentRequestId === update.requestId) {
                return;
            }
            currentRequestId = update.requestId;
            openedAt = now();
            selectedIndex = 0;
            enteringCustom = false;
            customEditor.setText("");
            const namedInput = update.request.customLabel !== undefined;
            customEditor.placeholder = namedInput ? "" : "Type another answer";
            customEditorBox.width = namedInput ? 8 : "auto";
            customEditorBox.flexGrow = namedInput ? 0 : 1;
            customEditorBox.flexShrink = namedInput ? 0 : 1;
            enteringNotes = false;
            notesEditor.setText("");
            choiceAction.content = questionChoiceHint(update.request.allowNotes !== false);
            renderChoices(update);
            details.scrollTo(0);
        },
        handleKey(update, key): TuiQuestionKeyResult {
            if (!hasModifier(key) && now() - openedAt < 400 && (
                key.name === "return" || key.name === "enter" || key.name === "escape"
                || /^[0-9]$/.test(key.name) || /^[0-9]$/.test(key.sequence ?? "")
            )) return { handled: true };
            if (update.request.allowNotes === false && notesBinding(key)) return { handled: true };
            const choices = displayedQuestionChoices(update);
            const allowCustom = update.request.allowCustom !== false;
            const count = choices.length + (allowCustom ? 1 : 0);
            if (enteringNotes) {
                if (key.name === "escape" || notesBinding(key)) {
                    enteringNotes = false;
                    details.focus();
                    choiceAction.content = questionChoiceHint(update.request.allowNotes !== false);
                    renderNotes();
                    return { handled: true };
                }
                if (key.name === "return" || key.name === "enter") {
                    const choice = choices[selectedIndex];
                    return choice === undefined
                        ? { handled: true }
                        : {
                            handled: true,
                            response: selectedResponse(
                                update,
                                choice.id,
                                notesEditor.plainText.trim(),
                            ),
                        };
                }
                if (notesEditor.handleKeyPress(tuiTextareaKey(key))) {
                    renderNotes();
                    return { handled: true };
                }
                return { handled: false };
            }
            if (notesBinding(key) && !enteringCustom) {
                if (allowCustom && selectedIndex === choices.length) return { handled: true };
                enteringNotes = true;
                notesEditor.focus();
                choiceAction.content = "type notes · ⏎ answer · esc back ";
                renderNotes();
                return { handled: true };
            }
            if (enteringCustom) {
                if (key.name === "escape") {
                    enteringCustom = false;
                    customEditor.setText("");
                    details.focus();
                    renderChoices(update);
                    return { handled: true };
                }
                if (key.name === "return" || key.name === "enter") {
                    const text = customEditor.plainText.trim();
                    return text.length === 0
                        ? { handled: true }
                        : { handled: true, response: customResponse(update, text) };
                }
                if (customEditor.handleKeyPress(tuiTextareaKey(key))) {
                    renderChoices(update);
                    return { handled: true };
                }
                return { handled: false };
            }
            if (hasModifier(key)) {
                return { handled: false };
            }
            if (key.name === "up" || key.name === "down") {
                const next = key.name === "up"
                    ? Math.max(0, selectedIndex - 1)
                    : Math.min(count - 1, selectedIndex + 1);
                if (next !== selectedIndex) {
                    selectedIndex = next;
                    renderChoices(update);
                }
                return { handled: true };
            }
            if (key.name === "left" || key.name === "right") {
                return { handled: true };
            }
            if (key.name === "return" || key.name === "enter") {
                const choice = choices[selectedIndex];
                if (allowCustom && choice === undefined && selectedIndex === count - 1) {
                    enteringCustom = true;
                    customEditor.focus();
                    choiceAction.content = "type answer · ⏎ submit · esc back ";
                    renderChoices(update);
                    return { handled: true };
                }
                return choice === undefined
                    ? { handled: false }
                    : { handled: true, response: selectedResponse(update, choice.id) };
            }
            const directValue = key.sequence?.length === 1
                ? key.sequence
                : key.name;
            if (allowCustom && Number(directValue) - 1 === count - 1) {
                selectedIndex = count - 1;
                enteringCustom = true;
                customEditor.focus();
                choiceAction.content = "type answer · ⏎ submit · esc back ";
                renderChoices(update);
                return { handled: true };
            }
            const response = createTuiQuestionResponse(update, key);
            return response === undefined
                ? { handled: false }
                : { handled: true, response };
        },
        handlePaste(text): boolean {
            if (enteringNotes) {
                insertTuiSingleLinePaste(notesEditor, text);
                renderNotes();
                return true;
            }
            if (enteringCustom && lastUpdate !== undefined) {
                insertTuiSingleLinePaste(customEditor, text);
                renderChoices(lastUpdate);
                return true;
            }
            return false;
        },
        repaint(): void {
            bar.borderColor = TUI_ACCENT;
            box.backgroundColor = TUI_PANEL;
            customEditorBox.backgroundColor = TUI_INPUT;
            notes.backgroundColor = TUI_INPUT;
            detailsText.fg = TUI_ACCENT;
            previewText.fg = TUI_MUTED;
            notesLabel.fg = TUI_MUTED;
            for (const editor of [customEditor, notesEditor]) {
                editor.textColor = TUI_TEXT;
                editor.focusedTextColor = TUI_TEXT;
                editor.backgroundColor = TUI_INPUT;
                editor.focusedBackgroundColor = TUI_INPUT;
                editor.cursorColor = TUI_ACCENT;
                editor.placeholderColor = TUI_MUTED;
            }
            choiceAction.fg = TUI_MUTED;
            cancelAction.fg = TUI_MUTED;
            if (lastUpdate !== undefined) {
                renderChoices(lastUpdate);
            }
        },
    };
    return view;
}

export function createTuiQuestionResponse(
    update: UserQuestionUiRequestUpdate,
    key: TuiQuestionKey,
): UiResponseCommand | undefined {
    if (hasModifier(key)) {
        return undefined;
    }
    if (key.name === "escape") {
        return {
            type: "ui_response",
            requestId: update.requestId,
            response: {
                type: "user_question",
                outcome: "cancelled",
            },
        };
    }
    const value = key.sequence?.length === 1 ? key.sequence : key.name;
    const index = Number(value) - 1;
    const choice = Number.isInteger(index)
        ? displayedQuestionChoices(update)[index]
        : undefined;
    if (choice === undefined) {
        return undefined;
    }
    return selectedResponse(update, choice.id);
}

export function applyTuiQuestionUpdate(
    current: UserQuestionUiRequestUpdate | undefined,
    update: AgentUpdate,
): UserQuestionUiRequestUpdate | undefined {
    if (
        update.type === "ui_request"
        && isUserQuestionUiRequestUpdate(update)
    ) {
        return update;
    }
    if (
        update.type === "ui_request_closed"
        && current?.requestId === update.requestId
    ) {
        return undefined;
    }
    return current;
}

function selectedResponse(
    update: UserQuestionUiRequestUpdate,
    choiceId: string,
    notes?: string,
): UiResponseCommand {
    return {
        type: "ui_response",
        requestId: update.requestId,
        response: {
            type: "user_question",
            outcome: "selected",
            choiceId,
            ...(notes === undefined || notes.length === 0 ? {} : { notes }),
        },
    };
}

function customResponse(
    update: UserQuestionUiRequestUpdate,
    text: string,
): UiResponseCommand {
    return {
        type: "ui_response",
        requestId: update.requestId,
        response: { type: "user_question", outcome: "custom", text },
    };
}

function questionChoiceHint(allowNotes: boolean): string {
    return `↑↓ select · enter submit${allowNotes ? " · tab notes" : ""} `;
}

interface QuestionChoiceRow {
    readonly number: number;
    readonly label: string;
    readonly answerEditor?: BoxRenderable;
    readonly description?: string;
    readonly recommended?: true;
    readonly active: boolean;
    readonly pointer?: DialogRowPointer;
}

function questionChoiceRow(
    renderer: RenderContext,
    content: QuestionChoiceRow,
): BoxRenderable {
    const row = new BoxRenderable(renderer, {
        width: "100%",
        height: "auto",
        flexDirection: "column",
    });
    attachDialogRowPointer(row, content.pointer, content.number);
    const line = new BoxRenderable(renderer, {
        width: "100%",
        height: "auto",
        flexDirection: "row",
    });
    line.add(new TextRenderable(renderer, {
        content: new StyledText([fg(TUI_MUTED)(`${content.number}. `)]),
        flexShrink: 0,
    }));
    line.add(new TextRenderable(renderer, {
        content: new StyledText([fg(TUI_ACCENT)(content.label)]),
        bg: content.active ? TUI_ELEMENT : TUI_PANEL,
        attributes: content.active ? 1 : 0,
        // The node takes the row's remaining width, which is what gives a long label a boundary to wrap on; shrinking it to its own text instead leaves the wrap nothing to measure.
        flexGrow: content.answerEditor === undefined ? 1 : 0,
        flexShrink: content.answerEditor === undefined ? 1 : 0,
        height: "auto",
        wrapMode: "word",
    }));
    if (content.answerEditor !== undefined) {
        line.add(new TextRenderable(renderer, {
            content: ":",
            fg: TUI_TEXT,
            flexShrink: 0,
        }));
        line.add(content.answerEditor);
    }
    row.add(line);
    if (content.recommended === true) {
        row.add(new TextRenderable(renderer, {
            content: new StyledText([fg(TUI_MUTED)("recommended")]),
            marginLeft: QUESTION_NUMBER_WIDTH,
            flexShrink: 0,
        }));
    }
    if (content.description !== undefined) {
        row.add(new TextRenderable(renderer, {
            content: new StyledText([fg(TUI_MUTED)(content.description)]),
            marginLeft: QUESTION_NUMBER_WIDTH,
            width: "100%",
            height: "auto",
            wrapMode: "word",
        }));
    }
    return row;
}

function previewWantsOwnPane(content: string | undefined): boolean {
    if (content === undefined) {
        return false;
    }
    const lines = content.split("\n").filter((line) => line.trim().length > 0);
    if (lines.length < 2) {
        return false;
    }
    return !isFencedOneLine(lines);
}

function isFencedOneLine(lines: readonly string[]): boolean {
    if (lines.length !== 3) {
        return false;
    }
    const opening = lines[0]?.trimStart() ?? "";
    const marker = /^(`{3,}|~{3,})/.exec(opening)?.[1];
    const closing = lines[2]?.trim() ?? "";
    if (marker === undefined || closing.length < marker.length) {
        return false;
    }
    return [...closing].every((character) => character === marker[0]);
}

function previewWidth(content: string): number {
    return Math.max(
        1,
        ...content.split("\n").map((line) => Bun.stringWidth(line)),
    );
}

function previewHeight(content: string): number {
    return Math.max(1, content.split("\n").length);
}

const QUESTION_NUMBER_WIDTH = 3;

function notesBinding(key: TuiQuestionKey): boolean {
    return tuiBindingId("question", key) === "write_notes";
}

function questionMaxHeight(renderer: RenderContext): number | `${number}%` {
    return renderer.height <= DIALOG_SHORT_TERMINAL_HEIGHT
        ? renderer.height - QUESTION_BOTTOM_OFFSET
        : "90%";
}

const QUESTION_BOTTOM_OFFSET = 0;

function questionBottomPadding(renderer: RenderContext): number {
    return questionChromeVisible(renderer) ? 1 : 0;
}

function questionChromeVisible(renderer: RenderContext): boolean {
    return renderer.height > DIALOG_SHORT_TERMINAL_HEIGHT;
}

function questionSideInset(_renderer: RenderContext): number {
    return 0;
}

function hasModifier(key: TuiQuestionKey): boolean {
    return key.ctrl === true
        || key.meta === true
        || key.option === true
        || key.shift === true
        || key.super === true
        || key.hyper === true;
}
