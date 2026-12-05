import { describe, expect, test } from 'bun:test';
import { AutosaveScheduler } from './autosave';

class FakeClock {
    current = 0;
    next = 0;
    jobs = new Map<number, { at: number; callback: () => void }>();

    now() { return this.current; }
    setTimeout(callback: () => void, delay: number): ReturnType<typeof setTimeout> {
        const id = ++this.next;
        this.jobs.set(id, { at: this.current + delay, callback });
        return id as unknown as ReturnType<typeof setTimeout>;
    }
    clearTimeout(timer: ReturnType<typeof setTimeout>) {
        this.jobs.delete(timer as unknown as number);
    }
    advance(ms: number) {
        const end = this.current + ms;
        while (true) {
            const next = [...this.jobs.entries()].sort((a, b) => a[1].at - b[1].at)[0];
            if (!next || next[1].at > end) break;
            this.current = next[1].at;
            this.jobs.delete(next[0]);
            next[1].callback();
        }
        this.current = end;
    }
}

function setup() {
    const time = new FakeClock();
    let saves = 0;
    const scheduler = new AutosaveScheduler(() => {
        saves++;
        scheduler.saving();
    }, time);
    scheduler.update(true, false, false);
    return { time, scheduler, saves: () => saves };
}

describe('autosave scheduling', () => {
    test('debounces changes and cancels a reverted draft', () => {
        const { time, scheduler, saves } = setup();
        scheduler.changed(true);
        time.advance(400);
        scheduler.changed(true);
        time.advance(799);
        expect(saves()).toBe(0);
        time.advance(1);
        expect(saves()).toBe(1);
        scheduler.update(true, false, false);
        scheduler.changed(true);
        scheduler.changed(false);
        time.advance(5000);
        expect(saves()).toBe(1);
        expect(time.jobs.size).toBe(0);
    });

    test('saves after at most five seconds of continuous changes', () => {
        const { time, scheduler, saves } = setup();
        scheduler.changed(true);
        for (let i = 0; i < 8; i++) {
            time.advance(600);
            scheduler.changed(true);
        }
        time.advance(199);
        expect(saves()).toBe(0);
        time.advance(1);
        expect(saves()).toBe(1);
        time.advance(5000);
        expect(saves()).toBe(1);
    });

    test('pauses while blocked or disabled and resumes when allowed', () => {
        const { time, scheduler, saves } = setup();
        scheduler.changed(true);
        scheduler.update(true, true, true);
        time.advance(6000);
        expect(saves()).toBe(0);
        scheduler.update(true, false, true);
        time.advance(0);
        expect(saves()).toBe(1);
        scheduler.update(false, false, true);
        scheduler.changed(true);
        time.advance(6000);
        expect(saves()).toBe(1);
        scheduler.update(true, false, true);
        time.advance(0);
        expect(saves()).toBe(2);
    });

    test('does not retry a failed attempt until another change', () => {
        const { time, scheduler, saves } = setup();
        scheduler.changed(true);
        time.advance(800);
        expect(saves()).toBe(1);
        scheduler.update(true, true, true);
        scheduler.update(true, false, true);
        time.advance(10000);
        expect(saves()).toBe(1);
        scheduler.changed(true);
        time.advance(800);
        expect(saves()).toBe(2);
        scheduler.dispose();
        expect(time.jobs.size).toBe(0);
    });
});
