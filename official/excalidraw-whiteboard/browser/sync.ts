import type { BoardElement } from "../core/types";
import { BoardSession, sceneChanged } from "../core/session";
import type { Batch } from "../core/session";
import { BoardGoneError } from "./api";
import type { BoardApi, ChangesAnswer, ConflictView } from "./api";

const RETRY_MS = 2000;

export type SyncHost = {
  readScene(): BoardElement[];
  busyIds(): Set<string>;
  pointerDown(): boolean;
  applyScene(elements: BoardElement[]): void;
  showConflicts(conflicts: ConflictView[], ownIds: ReadonlySet<number>): void;
  showSaveState(saved: boolean): void;
  showGone(): void;
};

export class BoardSync {
  private running = false;
  private again = false;
  private current: Promise<void> = Promise.resolve();
  private pendingPull = false;
  private stopped = false;
  private unanswered: Batch[] = [];
  private retryTimer: ReturnType<typeof setTimeout> | undefined;
  private readonly seenConflictIds = new Set<number>();
  private readonly ownConflictIds = new Set<number>();

  constructor(
    private readonly session: BoardSession,
    private readonly api: BoardApi,
    private readonly host: SyncHost,
    initialConflicts: ConflictView[],
  ) {
    for (const conflict of initialConflicts) {
      this.seenConflictIds.add(conflict.id);
    }
    this.host.showConflicts(initialConflicts, this.ownConflictIds);
  }

  request(): void {
    if (this.stopped) {
      return;
    }
    if (this.running) {
      this.again = true;
      return;
    }
    this.current = this.run();
  }

  done(): Promise<void> {
    return this.current;
  }

  // The drawing is gone for good: nothing more is sent or pulled, and the page is told.
  markGone(): void {
    this.stopped = true;
    clearTimeout(this.retryTimer);
    this.host.showGone();
  }

  announce(rev: number): void {
    if (rev > this.session.rev) {
      this.pendingPull = true;
      this.request();
    }
  }

  pullSoon(): void {
    this.pendingPull = true;
    this.request();
  }

  private async run(): Promise<void> {
    this.running = true;
    do {
      this.again = false;
      await this.pass();
    } while (this.again);
    this.running = false;
  }

  private async pass(): Promise<void> {
    try {
      if (!this.host.pointerDown()) {
        await this.sendOutgoing();
      }
      if (this.pendingPull || this.session.held.size > 0) {
        await this.pull();
      }
      this.host.showSaveState(true);
    } catch (error) {
      if (error instanceof BoardGoneError) {
        this.markGone();
        return;
      }
      this.host.showSaveState(false);
      this.scheduleRetry();
    }
  }

  private scheduleRetry(): void {
    clearTimeout(this.retryTimer);
    this.retryTimer = setTimeout(() => this.request(), RETRY_MS);
  }

  // A batch whose answer was lost is sent again unchanged, with the same key,
  // before anything newer goes out.
  private async sendOutgoing(): Promise<void> {
    if (this.unanswered.length === 0) {
      this.unanswered = this.session.outgoing(this.host.readScene(), this.host.busyIds());
    }
    while (this.unanswered.length > 0) {
      const batch = this.unanswered[0];
      const answer = await this.api.save(batch.key, batch.baseRev, batch.changed, batch.base);
      this.unanswered.shift();
      this.session.sent(batch);
      this.markOwnConflicts(answer, new Set(batch.changed.map((element) => element.id)));
      this.applyAnswer(answer);
    }
  }

  private async pull(): Promise<void> {
    this.pendingPull = false;
    let answer: ChangesAnswer;
    try {
      answer = await this.api.changes(this.session.pullFrom());
    } catch (error) {
      this.pendingPull = true;
      throw error;
    }
    this.applyAnswer(answer);
  }

  private applyAnswer(answer: ChangesAnswer): void {
    const scene = this.host.readScene();
    const next = this.session.receive(answer, scene, this.host.busyIds());
    if (sceneChanged(scene, next)) {
      this.host.applyScene(next);
    }
    this.host.showConflicts(answer.conflicts, this.ownConflictIds);
  }

  private markOwnConflicts(answer: ChangesAnswer, sentIds: ReadonlySet<string>): void {
    for (const conflict of answer.conflicts) {
      if (!this.seenConflictIds.has(conflict.id) && sentIds.has(conflict.elementId)) {
        this.ownConflictIds.add(conflict.id);
      }
      this.seenConflictIds.add(conflict.id);
    }
  }
}
