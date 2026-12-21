export type FaultStats = { delays: number; dropped: number; lost: number; streamDrops: number };
export type FaultPlan = { enabled: boolean };

const DROP_RATE = 0.1;
const LOSS_RATE = 0.1;
const MAX_DELAY_MS = 30;
const STREAM_LIFE_MIN_MS = 300;
const STREAM_LIFE_SPAN_MS = 900;

export function newFaultStats(): FaultStats {
  return { delays: 0, dropped: 0, lost: 0, streamDrops: 0 };
}

export function mulberry32(seed: number): () => number {
  let state = seed >>> 0;
  return () => {
    state = (state + 0x6d2b79f5) >>> 0;
    let mixed = state;
    mixed = Math.imul(mixed ^ (mixed >>> 15), mixed | 1);
    mixed ^= mixed + Math.imul(mixed ^ (mixed >>> 7), mixed | 61);
    return ((mixed ^ (mixed >>> 14)) >>> 0) / 4294967296;
  };
}

// Requests may arrive late, never arrive, or arrive with the answer lost.
// The event stream is cut after a random lifetime, so the page must reconnect.
export function faultyFetch(random: () => number, stats: FaultStats, plan: FaultPlan): typeof fetch {
  const real = globalThis.fetch;
  const faulty = async (input: string | URL | Request, init?: RequestInit): Promise<Response> => {
    if (!plan.enabled) {
      return real(input, init);
    }
    stats.delays += 1;
    await Bun.sleep(Math.floor(random() * (MAX_DELAY_MS + 1)));
    if (random() < DROP_RATE) {
      stats.dropped += 1;
      throw new TypeError("fetch failed: the request never arrived");
    }
    const response = await real(input, init);
    if (String(input).includes("/events")) {
      return cutAfter(response, STREAM_LIFE_MIN_MS + random() * STREAM_LIFE_SPAN_MS, stats, plan);
    }
    if (random() < LOSS_RATE) {
      stats.lost += 1;
      await response.body?.cancel();
      throw new TypeError("fetch failed: the answer was lost");
    }
    return response;
  };
  return faulty as typeof fetch;
}

function cutAfter(response: Response, lifeMs: number, stats: FaultStats, plan: FaultPlan): Response {
  if (!response.ok || response.body === null) {
    return response;
  }
  const reader = response.body.getReader();
  let timer: ReturnType<typeof setTimeout> | undefined;
  const body = new ReadableStream<Uint8Array>({
    async pull(controller) {
      try {
        const { done, value } = await reader.read();
        if (done) {
          clearTimeout(timer);
          controller.close();
        } else {
          controller.enqueue(value);
        }
      } catch {
        controller.error(new TypeError("event stream dropped"));
      }
    },
    cancel(reason) {
      clearTimeout(timer);
      return reader.cancel(reason);
    },
  });
  timer = setTimeout(() => {
    if (plan.enabled) {
      stats.streamDrops += 1;
    }
    reader.cancel("dropped").catch(() => undefined);
  }, lifeMs);
  return new Response(body, { status: response.status, headers: response.headers });
}
