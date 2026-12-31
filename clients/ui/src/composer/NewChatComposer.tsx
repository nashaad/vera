import { useCallback, useEffect, useLayoutEffect, useRef, useState, type KeyboardEvent } from "react";

import { ModelPills } from "../models/ModelPills.tsx";
import { useDraftModels } from "../models/useDraftModels.ts";
import { useRouter } from "../pages/router.tsx";
import { MAX_FOLDER_CHECKS, type CreateSessionResult, type DesktopBridge } from "../protocol/bridge.ts";
import { readNotesOffer } from "../state/notesOffer.ts";
import { approvalDefaultLabel } from "../state/approvalDefault.ts";
import { uiPlatform, windowsPathName } from "../session/windows-paths.ts";
import { MessageAllSummary } from "../session/MessageAllSummary.tsx";
import { useViewEnvironment } from "../views/env.tsx";
import type { NewChatComposerProps } from "./Composer.tsx";
import { ComposerBox } from "./ComposerBox.tsx";
import { useNoteInsert } from "./useNoteInsert.ts";
import { ContextChips } from "./ContextChips.tsx";
import { pathsOfFiles } from "./files.ts";
import { ImageChips } from "./ImageChips.tsx";
import { forgetDroppedImage } from "../images/droppedFiles.ts";
import { ImagesProvider } from "../images/ImagesContext.tsx";
import { PageCaptureChip } from "./PageCaptureChip.tsx";
import { PaneContextChips } from "./PaneContextChips.tsx";
import { appendPaneContexts, usePaneOffers, type PaneTextContext } from "./usePaneOffers.ts";
import { appendPageCaptureText, queuePageCapture, type PageCapture } from "./page-captures.ts";
import { mergeNewChatPrefill, takeNewChatPrefill, useNewChatPrefill } from "./newChatPrefill.ts";
import { IMAGE_LIMIT } from "./images.ts";
import { beginOwnerCreate, failOwnerCreate, observeCreatingDraft, setOwnerCaptureCount, transferOwner } from "./draft-capture-owner.ts";
import { agentToStart, holdFirstTurn, reconcilePick, shownAgent } from "./newAgent.ts";
import { NewAgentPill } from "./NewAgentPill.tsx";
import { publishNewChatAgents } from "./newChatAgents.ts";
import { publishNewChatFolder, rememberedNewChatFolder, rememberNewChatFolder } from "./newChatFolder.ts";
import { publishNewChatModel } from "./newChatModel.ts";
import { ComposerAddMenu, isAttachShortcut, type AddPanel } from "./ComposerAddMenu.tsx";
import { ComposerFooter } from "./ComposerFooter.tsx";
import { FullAccessButton } from "./FullAccessButton.tsx";
import { useNewChatFolders } from "./useNewChatFolders.ts";
import { useNewPermission } from "./useNewPermission.tsx";
import { useSlashMenu } from "./slash/useSlashMenu.ts";
import { enterAction, FOLDER_MENU_LIMIT, folderChoices, sessionTitle } from "./rules.ts";
import { useBranch } from "./useBranch.ts";
import { useFiles } from "./useFiles.ts";
import { useMessageAll } from "./useMessageAll.ts";
import { useExistingFolders } from "./useExistingFolders.ts";
import { useNewSessionAgents } from "./useNewSessionAgents.ts";
import { addDraftImages, type DraftImage } from "./useImages.ts";

const CREATE_FAILED = "Vera could not create the session.";
const NO_FILES = "Could not attach this file.";

export function NewChatComposer({ bridge, folder: startFolder, active = true, captureOwner, draftRoute }: NewChatComposerProps) {
    const { connection, listAgents } = useViewEnvironment();
    const { navigate, route } = useRouter();
    const rows = connection.sessionRows ?? [];
    const existing = useExistingFolders(bridge, active ? folderChoices(rows, MAX_FOLDER_CHECKS).map((choice) => choice.folder) : []);
    const choices = folderChoices(rows, FOLDER_MENU_LIMIT, existing);
    // With no folder picked the session is a chat.
    const [folder, setFolder] = useState<string | undefined>(() => rememberedNewChatFolder(draftRoute, startFolder));
    const [approvalMode, setApprovalMode] = useState<string | undefined>(undefined);
    // The agent picked for the new session; undefined leaves the one the host starts it on.
    const [pick, setPick] = useState<string | undefined>(undefined);
    const [text, setText] = useState("");
    const input = useRef<HTMLTextAreaElement>(null);
    const prefill = useNewChatPrefill();
    const [contextItems, setContextItems] = useState<readonly PaneTextContext[]>([]);
    const contextCount = useRef(0);
    contextCount.current = contextItems.length;
    const [images, setImages] = useState<readonly DraftImage[]>([]);
    const imageRef = useRef<readonly DraftImage[]>([]);
    const [captures, setCaptures] = useState<readonly PageCapture[]>([]);
    const capturesRef = useRef<readonly PageCapture[]>([]);
    const fileCount = useRef(0);
    // A refusal or a failed create; the typed text stays in the box.
    const [problem, setProblem] = useState<string | undefined>(undefined);
    // What a slash command said; the typed text stays or clears as that command needs.
    const [notice, setNotice] = useState<string | undefined>(undefined);
    const [busy, setBusy] = useState(false);
    const [addPanel, setAddPanel] = useState<AddPanel>("closed");
    const added = useNewChatFolders(bridge, folder, active && connection.phase === "attached", setProblem);
    const permission = useNewPermission({
        mode: approvalMode,
        defaultLabel: approvalDefaultLabel(connection),
        defaultMode: connection.identity?.approval_default,
        onPick: setApprovalMode,
        disabled: busy,
        onOpen: () => setAddPanel("permission"),
        onClose: () => setAddPanel("closed"),
    });
    const insertNote = useNoteInsert({ input, text, setText, previewNote: (id) => bridge.previewNote(id), setNotice });
    const setBroadcastNotice = useCallback((message: string | undefined) => {
        setProblem(undefined);
        setNotice(message);
    }, []);
    const messageAll = useMessageAll({ bridge, listAgents, rows: connection.sessionRows, active: active && connection.phase === "attached", origin: { type: "new_chat" }, text, setText, setNotice: setBroadcastNotice, setBusy });
    const empty = appendPaneContexts(appendPageCaptureText(text.trim(), captures), contextItems).trim().length === 0 && images.length === 0;
    const branch = useBranch(active ? bridge : undefined, folder);
    const { controls: models, draft } = useDraftModels(bridge, folder, active && connection.phase === "attached", !busy && active);
    const mounted = useRef(true);
    const stopCreatingObserver = useRef<(() => void) | undefined>(undefined);
    const addImages = useCallback((paths: readonly string[]) => {
        const next = addDraftImages(imageRef.current, paths.slice(0, Math.max(0, IMAGE_LIMIT - fileCount.current - imageRef.current.length - contextCount.current)));
        imageRef.current = next;
        setImages(next);
    }, []);
    const { files, add: addPaths, addAtomic, remove: removeFile, clear: clearFiles, busy: checkingFiles, isBusy: filesBusy } = useFiles(bridge, folder, folder === undefined, images.length + contextItems.length, addImages, setProblem);
    fileCount.current = files.length;
    usePaneOffers({
        target: "new",
        active: active && route.kind === "home" && !busy,
        items: contextItems,
        setItems: setContextItems,
        otherCount: images.length + files.length,
        fileBusy: checkingFiles,
        addFilesAtomic: addAtomic,
        onDraft: (value) => setText((current) => current.length === 0 ? value : `${current}\n${value}`),
        onNotice: setProblem,
    });
    const slash = useSlashMenu({
        text,
        setText,
        session: undefined,
        hostBridge: bridge,
        onNewChatExtension: (line) => {
            if (contextItems.length > 0) {
                setProblem("Remove the attached context before running this command.");
                return;
            }
            void startSession(line, true);
        },
        notify: setNotice,
    });
    const listing = useNewSessionAgents(bridge, folder, active && connection.phase === "attached");
    const activeRoute = route.kind === "home" ? route : undefined;
    const pickDraftModel = models.actions.pick;
    useLayoutEffect(() => {
        rememberNewChatFolder(draftRoute, folder);
        if (!active || activeRoute === undefined) return undefined;
        return publishNewChatFolder({ bridge, folder, route: activeRoute });
    }, [active, activeRoute, bridge, draftRoute, folder]);
    const draftChoice = models.choice;
    useLayoutEffect(() => {
        if (!active || draftRoute === undefined) return undefined;
        return publishNewChatModel({ route: draftRoute, ...(draftChoice === undefined ? {} : { choice: draftChoice }), pick: pickDraftModel });
    }, [active, draftRoute, pickDraftModel, draftChoice?.provider, draftChoice?.model, draftChoice?.effort]);
    useEffect(() => {
        if (captureOwner === undefined) return undefined;
        return captureOwner.recipient.subscribe((capture) => {
            if (filesBusy()) { setProblem("Wait for files to finish attaching."); return; }
            if (imageRef.current.length + fileCount.current + contextCount.current >= IMAGE_LIMIT) {
                setProblem(`A message can have up to ${IMAGE_LIMIT} attachments.`);
                return;
            }
            if (!imageRef.current.some((image) => image.path === capture.path)) {
                const next = addDraftImages(imageRef.current, [capture.path]);
                imageRef.current = next;
                setImages(next);
                capturesRef.current = [...capturesRef.current, capture];
                setCaptures(capturesRef.current);
            }
            setOwnerCaptureCount(captureOwner, capturesRef.current.length);
        });
    }, [captureOwner, filesBusy]);
    useEffect(() => {
        if (!active || prefill === undefined) return;
        const value = takeNewChatPrefill(prefill.id);
        if (value !== undefined) setText((draft) => mergeNewChatPrefill(draft, value));
    }, [active, prefill]);

    const choosePick = useCallback((name: string) => {
        setPick(name);
        setNotice(undefined);
    }, []);

    // The list is read again for each folder; a pick the new folder does not offer goes back to the default.
    useEffect(() => {
        if (listing === undefined) return;
        const outcome = reconcilePick(pick, listing);
        if (outcome.notice === undefined) return;
        setPick(outcome.pick);
        setNotice(outcome.notice);
    }, [listing, pick]);

    // The Choose Agent sheet and /agent sit outside this composer and read the list from here.
    useEffect(() => {
        if (!active || listing === undefined) return undefined;
        return publishNewChatAgents({ agents: listing.agents, selected: shownAgent(pick, listing), pick: choosePick });
    }, [listing, pick, choosePick, active]);

    useEffect(() => {
        mounted.current = true;
        return () => {
            mounted.current = false;
            stopCreatingObserver.current?.();
            stopCreatingObserver.current = undefined;
        };
    }, []);

    async function startSession(content: string, slashCommand = false): Promise<void> {
        if (busy || checkingFiles || messageAll.isSending()) return;
        messageAll.clearReport();
        setNotice(undefined);
        setBusy(true);
        setProblem(undefined);
        const agent = agentToStart(pick, listing);
        const snapshot = capturesRef.current;
        let owner = captureOwner;
        const attachmentCount = imageRef.current.length + files.length + contextItems.length;
        const firstPrompt = appendPaneContexts(appendPageCaptureText(content, snapshot), contextItems);
        if (owner !== undefined) beginOwnerCreate(owner, attachmentCount);
        else stopCreatingObserver.current = observeCreatingDraft((created) => {
            owner = created;
            beginOwnerCreate(created, attachmentCount);
        });
        const result = await createSession(bridge, folder, approvalMode, readNotesOffer());
        stopCreatingObserver.current?.();
        stopCreatingObserver.current = undefined;
        if (!mounted.current) return;
        if (!result.ok) {
            if (owner !== undefined) failOwnerCreate(owner);
            setProblem(result.reason);
            setBusy(false);
            return;
        }
        if (owner !== undefined) {
            owner.recipient.created(result.agentId, queuePageCapture);
        }
        holdFirstTurn(result.agentId, agent, {
            text: firstPrompt,
            ...(owner === undefined ? {} : { captureRecipient: owner.recipient }),
            images: images.map((image) => image.path),
            files,
            ...(draft === undefined ? {} : { model: draft }),
            ...(added.folders.length === 0 ? {} : { addedFolders: added.folders }),
            ...(slashCommand ? { slashCommand: true } : {}),
            ...(contextItems.length === 0 ? {} : { hasPaneContexts: true }),
        });
        if (owner !== undefined) transferOwner(owner);
        setText("");
        setContextItems([]);
        for (const image of imageRef.current) forgetDroppedImage(image.path);
        imageRef.current = [];
        capturesRef.current = [];
        setImages([]);
        setCaptures([]);
        clearFiles();
        added.clear();
        setPick(undefined);
        setApprovalMode(undefined);
        setBusy(false);
        navigate({
            kind: "session",
            agentId: result.agentId,
            title: sessionTitle(content.length > 0 ? content : contextItems[0]?.label ?? firstPrompt),
            workspace: result.workspace,
            ...(folder === undefined ? { chat: true } : {}),
        });
    }

    const submit = async (): Promise<void> => {
        if (busy || messageAll.isSending()) return;
        if (messageAll.isBroadcast) {
            await messageAll.submit({
                files: files.length,
                images: imageRef.current.length,
                pageCaptures: capturesRef.current.length,
                reviewComments: 0,
                paneContexts: contextItems.length,
                preparingFiles: checkingFiles,
            });
            return;
        }
        const content = text.trim();
        if ((appendPaneContexts(appendPageCaptureText(content, capturesRef.current), contextItems).trim().length === 0 && imageRef.current.length === 0) || busy || checkingFiles) return;
        if (content.length > 0 && slash.runLine(content)) return;
        await startSession(content);
    };

    const attachFiles = (): void => {
        void bridge.chooseImages().then((paths) => addPaths(paths));
    };

    const onKeyDown = (event: KeyboardEvent<HTMLTextAreaElement>): void => {
        if (slash.onKeyDown(event)) return;
        if (isAttachShortcut(event)) {
            event.preventDefault();
            if (!busy) attachFiles();
            return;
        }
        if (event.key !== "Enter") return;
        const action = enterAction({
            shift: event.shiftKey,
            composing: event.nativeEvent.isComposing,
            empty,
            running: false,
            queued: false,
        });
        if (action === "passthrough") return;
        event.preventDefault();
        if (action === "send") void submit();
    };

    const addFiles = (files: readonly File[]): void => {
        void pathsOfFiles(bridge, files).then(({ paths, refused }) => {
            if (!mounted.current) return;
            if (refused || paths.length === 0) setProblem(NO_FILES);
            if (paths.length > 0) void addPaths(paths);
        });
    };
    const selectFolder = (next: string): void => {
        rememberNewChatFolder(draftRoute, next);
        setFolder(next);
    };
    const capturePaths = new Set(captures.map((capture) => capture.path));
    const fileChips = uiPlatform() === "win32"
        ? files.map((path) => ({ key: path, label: windowsPathName(path, "win32")!, name: path, attaching: false }))
        : files.map((path) => ({ key: path, label: path.split("/").at(-1) ?? path, name: path, attaching: false }));
    const chips = [...images.filter((image) => !capturePaths.has(image.path)).map((image) => ({
        key: image.path,
        label: `Image ${image.number}`,
        name: image.name,
        attaching: false,
        image: { path: image.path },
    })), ...fileChips];

    return (
        <div className="composer-inner">
            <PaneContextChips items={contextItems} onRemove={(id) => setContextItems((items) => items.filter((item) => item.id !== id))} />
            {/* No session yet, so the large view shows only the images in the box. */}
            <ImagesProvider>
                <ImageChips chips={chips} onRemove={(path) => { removeFile(path); imageRef.current = imageRef.current.filter((image) => image.path !== path); setImages(imageRef.current); }} />
            </ImagesProvider>
            {captures.length === 0 ? null : <div className="context-chips attached">
                {captures.map((capture) => {
                    const image = images.find((item) => item.path === capture.path);
                    if (image === undefined) return null;
                    return <PageCaptureChip key={capture.path} item={{ key: capture.path, number: image.number, capture, attaching: false }} onRemove={(path) => {
                        imageRef.current = imageRef.current.filter((item) => item.path !== path);
                        capturesRef.current = capturesRef.current.filter((item) => item.path !== path);
                        setImages(imageRef.current);
                        setCaptures(capturesRef.current);
                        if (captureOwner !== undefined) setOwnerCaptureCount(captureOwner, capturesRef.current.length);
                    }} />;
                })}
            </div>}
            {problem === undefined ? null : <p className="composer-notice" data-tone="danger" role="alert">{problem}</p>}
            {notice === undefined ? null : <p className="composer-notice" role="status">{notice}</p>}
            {messageAll.hint === undefined ? null : <p className="composer-notice">{messageAll.hint}</p>}
            {messageAll.report === undefined ? null : <MessageAllSummary report={messageAll.report} />}
            <ComposerBox
                text={text}
                onText={setText}
                inputRef={input}
                placeholder="Describe a task or ask a question, or type / for commands"
                disabled={busy}
                onKeyDown={onKeyDown}
                slash={slash.view}
                onBlur={slash.onBlur}
                buttonMode="send"
                buttonEnabled={!empty && !busy && (messageAll.isBroadcast || !checkingFiles)}
                onPress={() => void submit()}
                onFiles={addFiles}
                onNote={insertNote}
                onPaths={(paths) => void addPaths(paths)}
                attachEnabled={!busy}
                autoFocus={active}
                addMenu={(
                    <ComposerAddMenu
                        panel={addPanel}
                        onPanel={setAddPanel}
                        input={input}
                        onAttach={attachFiles}
                        attachDisabled={busy}
                        folder={added.supported ? {
                            onAdd: added.pick,
                            disabled: busy || folder === undefined,
                            title: folder === undefined ? "Choose a folder first" : undefined,
                        } : undefined}
                        slash={{
                            disabled: busy || (text.trim().length > 0 && !/^\/\S*$/.test(text)),
                            onStart: () => { slash.start(); input.current?.focus(); },
                        }}
                        plugins={{
                            bridge,
                            folder,
                            onManage: () => navigate({ kind: "customize" }),
                        }}
                        permission={permission}
                    />
                )}
            />
            <ComposerFooter>
                <ContextChips
                    folder={folder}
                    branch={branch}
                    picker={{
                        choices,
                        onPick: selectFolder,
                        onOpen: () => {
                            void bridge.chooseFolder().then((chosen) => {
                                if (chosen !== undefined) selectFolder(chosen);
                            });
                        },
                        extra: { folders: added.folders, onAdd: added.supported ? added.pick : undefined, onRemove: added.remove },
                    }}
                />
                <span className="grow" />
                <FullAccessButton permission={permission} onOpen={() => setAddPanel("permission")} />
                {listing === undefined ? null : <NewAgentPill agent={shownAgent(pick, listing)} disabled={busy} />}
                <ModelPills controls={models} originRoute={draftRoute ?? { kind: "home" }} />
            </ComposerFooter>
        </div>
    );
}

async function createSession(
    bridge: DesktopBridge,
    folder: string | undefined,
    approvalMode: string | undefined,
    notesOffer: boolean,
): Promise<CreateSessionResult> {
    try {
        return await bridge.createSession(folder, approvalMode, notesOffer);
    } catch {
        return { ok: false, reason: CREATE_FAILED };
    }
}
