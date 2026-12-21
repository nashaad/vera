import { Fragment } from "react";

import type { ChainStrip as ChainStripModel } from "./things-to-do.ts";

// The first tasks of a chain in work order. The first step is the one to start.
export function ChainStrip({ strip, openTask }: { readonly strip: ChainStripModel; openTask(id: string): void }) {
    return (
        <div className="arc-home-todo-chain"><div className="arc-home-todo-strip">
            {strip.steps.map((step, index) => (
                <Fragment key={step.taskId}>
                    {index === 0 ? null : <span className="arc-home-todo-link" aria-hidden="true" />}
                    <button type="button" className="arc-home-todo-step" data-first={index === 0 || undefined}
                        onClick={() => openTask(step.taskId)}>
                        <code className="arc-home-todo-step-id">{step.taskId}</code>
                        <span className="arc-home-todo-step-title">{step.title}</span>
                    </button>
                </Fragment>
            ))}
            {strip.more > 0 ? <span className="arc-home-todo-more">+{strip.more} more</span> : null}
        </div></div>
    );
}
