export function createSteps(recordStep, watchFailures, notes, checkWatch) {
    const steps = [];
    const push = steps.push.bind(steps);
    steps.push = (step) => {
        step.start ??= Date.now();
        recordStep(step);
        return push(step);
    };
    async function step(name, fn, options = {}) {
        const start = Date.now();
        const before = watchFailures.length;
        try {
            await fn();
            await new Promise((done) => setTimeout(done, 100));
            await checkWatch();
            if (options.expected) {
                const remaining = [];
                for (const failure of watchFailures.slice(before)) {
                    const expected = typeof options.expected === "function" ? options.expected(failure) : options.expected.test(failure);
                    if (!/\b(?:crash(?:ed)?|fatal|uncaught|unhandled|segmentation fault)\b|The task stopped without answering/i.test(failure) && expected) notes.add(`Expected: ${failure}`);
                    else remaining.push(failure);
                }
                watchFailures.length = before;
                watchFailures.push(...remaining);
            }
            if (watchFailures.length > before) {
                steps.push({ name, start, status: "fail", reason: watchFailures.slice(before).join("; ") });
                return false;
            }
            steps.push({ name, start, status: "pass" });
            return true;
        } catch (error) {
            await new Promise((done) => setTimeout(done, 100));
            await checkWatch();
            const reasons = [error.stack ?? String(error), ...watchFailures.slice(before)];
            steps.push({ name, start, status: "fail", reason: reasons.join("; ") });
            return false;
        }
    }
    return { steps, step };
}
