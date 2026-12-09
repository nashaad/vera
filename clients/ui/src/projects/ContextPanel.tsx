import { useEffect, useState } from "react";

import { ARTIFACTS_PAGE } from "../overlays/search-open.ts";
import type { ArtifactListing } from "../protocol/palette-sources.ts";
import { parseProjectDescription } from "../protocol/projects.ts";
import type { ProjectSummary } from "../protocol/projects.ts";
import { relativeTime } from "../protocol/sessions.ts";
import { Markdown } from "../session/Markdown.tsx";
import { openAnnexPath } from "../pagepane/open.ts";
import { usePageLinks } from "../pagepane/PageLinks.tsx";
import { useWorkbench } from "../workbench/context.tsx";
import { clearProjectPanel } from "./selection.ts";

const MAX_LISTED_ARTIFACTS = 50;
const RELATIVE_TICK_MS = 60_000;

export function ContextPanel({ project }: { readonly project: ProjectSummary }) {
    const workbench = useWorkbench();
    const links = usePageLinks();
    const [description, setDescription] = useState<string>();
    const [descriptionFailure, setDescriptionFailure] = useState<string>();
    const [artifacts, setArtifacts] = useState<readonly ArtifactListing[]>([]);
    const [artifactFailure, setArtifactFailure] = useState<string>();
    const [now, setNow] = useState(() => Date.now());
    useEffect(() => {
        setDescription(undefined);
        setDescriptionFailure(undefined);
        const bridge = window.veraDesktop;
        if (bridge?.projects === undefined) {
            setDescriptionFailure("Projects are not available in this window.");
            return;
        }
        let active = true;
        void bridge.projects("get-description", { project_id: project.id }).then((reply) => {
            if (!active) return;
            if (!reply.ok) {
                setDescriptionFailure(reply.reason);
                return;
            }
            const parsed = parseProjectDescription(reply.value);
            if (parsed === undefined) {
                setDescriptionFailure("The project description could not be read.");
                return;
            }
            setDescription(parsed.text);
        }).catch(() => {
            if (active) setDescriptionFailure("The project description could not be read.");
        });
        return () => { active = false; };
    }, [project.id]);
    useEffect(() => {
        setArtifacts([]);
        setArtifactFailure(undefined);
        const bridge = window.veraDesktop;
        if (bridge === undefined) return;
        let active = true;
        const ids = new Set<string>([...(project.sessions ?? []).map((session) => session.id)]);
        void bridge.listArtifacts().then((reply) => {
            if (!active) return;
            if (!reply.ok) {
                setArtifactFailure(reply.reason);
                return;
            }
            const listed = reply.artifacts
                .filter((artifact) => ids.has(artifact.sessionId))
                .sort((left, right) => right.updatedAt - left.updatedAt)
                .slice(0, MAX_LISTED_ARTIFACTS);
            setArtifacts(listed);
        }).catch(() => {
            if (active) setArtifactFailure("Artifacts could not be read.");
        });
        return () => { active = false; };
    }, [project.id, project.sessions]);
    useEffect(() => {
        const timer = window.setInterval(() => setNow(Date.now()), RELATIVE_TICK_MS);
        return () => window.clearInterval(timer);
    }, []);
    const artifactsPage = links.annex?.pages.find((page) => page.path === ARTIFACTS_PAGE);
    const openArtifact = (artifact: ArtifactListing): void => {
        if (artifactsPage === undefined) return;
        clearProjectPanel();
        const query = new URLSearchParams({ session: artifact.sessionId, artifact: artifact.name });
        openAnnexPath(workbench, artifactsPage, `${ARTIFACTS_PAGE}?${query.toString()}`, "rightPane", "rightPane");
    };
    return <div className="context-panel">
        <div className="context-scroll">
            <section className="project-instructions" data-context-section="instructions">
                <h3 className="context-section-title">Instructions</h3>
                {description === undefined
                    ? <p className="context-muted">{descriptionFailure ?? "Loading instructions."}</p>
                    : <div className="project-instructions-text"><Markdown text={description} document /></div>}
            </section>
            <section className="project-pinned" data-context-section="pinned">
                <h3 className="context-section-title">Pinned</h3>
                <div className="project-pinned-drop" aria-disabled="true" title="Pinning files is not available yet">
                    Drop files to pin
                </div>
            </section>
            <section className="project-files" data-context-section="files">
                <div className="project-files-head">
                    <span>Name</span>
                    <span>Edited</span>
                </div>
                {artifacts.length === 0 ? (
                    <p className="context-muted">{artifactFailure ?? "No files yet."}</p>
                ) : (
                    <ul className="project-file-list">
                        {artifacts.map((artifact) => <li key={`${artifact.sessionId}/${artifact.name}`}>
                            <button type="button" className="project-file-row" onClick={() => openArtifact(artifact)}
                                disabled={artifactsPage === undefined} title={artifact.title}>
                                <span className="project-file-name">
                                    <span className="project-file-title">{artifact.title}</span>
                                    <span className="project-file-kind">Artifact</span>
                                </span>
                                <span className="project-file-edited">{relativeTime(artifact.updatedAt, now)}</span>
                            </button>
                        </li>)}
                    </ul>
                )}
            </section>
        </div>
    </div>;
}

