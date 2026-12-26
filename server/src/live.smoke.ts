import WebSocket from "ws";

interface MatchResponse {
  seq: number;
}

interface DeliveryMessage {
  type: string;
  seq?: number;
}

interface ReceivedDelivery {
  message: DeliveryMessage & { seq: number };
  at: number;
}

interface BallWaiter {
  minimumSeq: number;
  resolve: (delivery: ReceivedDelivery) => void;
  reject: (error: Error) => void;
  timeout: NodeJS.Timeout;
}

interface TrackedClient {
  socket: WebSocket;
  deliveries: ReceivedDelivery[];
  waitForBallAtLeast: (seq: number, timeoutMs?: number) => Promise<ReceivedDelivery>;
  waitForBallAfter: (seq: number, timeoutMs?: number) => Promise<ReceivedDelivery>;
}

function isDeliveryMessage(value: unknown): value is DeliveryMessage {
  return typeof value === "object"
    && value !== null
    && "type" in value
    && typeof value.type === "string"
    && (!("seq" in value) || typeof value.seq === "number");
}

function isSafeSequence(value: unknown): value is number {
  return typeof value === "number" && Number.isSafeInteger(value);
}

const apiUrl = process.env.API_URL ?? "http://127.0.0.1:4000";
const wsOrigin = process.env.WS_ORIGIN ?? "ws://127.0.0.1:4000";
const matchId = process.env.MATCH_ID ?? "demo";
const clients: TrackedClient[] = [];

function openClient(since: number): Promise<TrackedClient> {
  const url = new URL("/ws", wsOrigin);
  url.searchParams.set("matchId", matchId);
  url.searchParams.set("since", String(since));

  return new Promise((resolve, reject) => {
    const socket = new WebSocket(url);
    const deliveries: ReceivedDelivery[] = [];
    const waiters = new Set<BallWaiter>();
    const client: TrackedClient = {
      socket,
      deliveries,
      waitForBallAtLeast: (seq, timeoutMs = 10_000) => waitForBall(seq, timeoutMs),
      waitForBallAfter: (seq, timeoutMs = 10_000) => waitForBall(seq + 1, timeoutMs)
    };
    let opened = false;

    const rejectWaiters = (error: Error): void => {
      for (const waiter of waiters) {
        clearTimeout(waiter.timeout);
        waiter.reject(error);
      }
      waiters.clear();
    };

    const waitForBall = (minimumSeq: number, timeoutMs: number): Promise<ReceivedDelivery> => {
      const existing = deliveries.find((delivery) => delivery.message.seq >= minimumSeq);
      if (existing) return Promise.resolve(existing);

      return new Promise((resolveDelivery, rejectDelivery) => {
        const waiter: BallWaiter = {
          minimumSeq,
          resolve: resolveDelivery,
          reject: rejectDelivery,
          timeout: setTimeout(() => {
            waiters.delete(waiter);
            rejectDelivery(new Error(`Timed out waiting for ball sequence ${minimumSeq} or later.`));
          }, timeoutMs)
        };
        waiters.add(waiter);
      });
    };

    clients.push(client);
    const connectTimeout = setTimeout(() => {
      socket.terminate();
      reject(new Error("Timed out connecting to the live feed."));
    }, 8000);

    socket.once("open", () => {
      opened = true;
      clearTimeout(connectTimeout);
      resolve(client);
    });
    socket.on("error", (error) => {
      clearTimeout(connectTimeout);
      if (!opened) reject(error);
      rejectWaiters(error);
    });
    socket.on("close", () => {
      rejectWaiters(new Error("WebSocket closed before the live-feed check completed."));
    });
    socket.on("message", (raw: WebSocket.RawData) => {
      try {
        const parsed: unknown = JSON.parse(raw.toString());
        if (!isDeliveryMessage(parsed)) throw new Error("Live feed sent a malformed message.");
        if (parsed.type !== "ball") return;
        if (!isSafeSequence(parsed.seq)) throw new Error("Live delivery is missing an integer sequence.");

        const delivery: ReceivedDelivery = {
          message: { ...parsed, seq: parsed.seq },
          at: performance.now()
        };
        deliveries.push(delivery);
        for (const waiter of waiters) {
          if (delivery.message.seq >= waiter.minimumSeq) {
            clearTimeout(waiter.timeout);
            waiters.delete(waiter);
            waiter.resolve(delivery);
          }
        }
      } catch (error) {
        const failure = error instanceof Error ? error : new Error("Could not parse a live-feed message.");
        rejectWaiters(failure);
        socket.close(1002, "Malformed live-feed message");
      }
    });
  });
}

async function readMatchSequence(): Promise<number> {
  const response = await fetch(`${apiUrl}/api/matches/${encodeURIComponent(matchId)}`);
  if (!response.ok) throw new Error(`Could not load match ${matchId}: HTTP ${response.status}`);
  const match: unknown = await response.json();
  if (typeof match !== "object" || match === null || !("seq" in match) || !isSafeSequence(match.seq)) {
    throw new Error("Match response did not contain a valid sequence number.");
  }
  return match.seq;
}

async function waitUntilAllClientsAreCaughtUp(group: TrackedClient[], startSeq: number): Promise<number> {
  for (let attempt = 0; attempt < 6; attempt += 1) {
    const snapshotSeq = await readMatchSequence();
    if (snapshotSeq < startSeq) throw new Error("Match sequence moved backwards during the live-feed check.");

    if (snapshotSeq > startSeq) {
      await Promise.all(group.map((client) => client.waitForBallAtLeast(snapshotSeq)));
    }

    const confirmedSeq = await readMatchSequence();
    if (confirmedSeq === snapshotSeq) return snapshotSeq;
  }

  throw new Error("Could not synchronize all 50 clients to a stable match sequence.");
}

async function main(): Promise<void> {
  const startSeq = await readMatchSequence();
  const group = await Promise.all(Array.from({ length: 50 }, () => openClient(startSeq)));
  const caughtUpSeq = await waitUntilAllClientsAreCaughtUp(group, startSeq);
  const deliveries = await Promise.all(group.map((client) => client.waitForBallAfter(caughtUpSeq)));
  const sequences = new Set(deliveries.map(({ message }) => message.seq));
  if (sequences.size !== 1) {
    throw new Error(`50 clients received different next-ball sequences: ${[...sequences].join(", ")}.`);
  }

  const fanoutSeq = deliveries[0]?.message.seq;
  if (typeof fanoutSeq !== "number") throw new Error("The live delivery did not include a sequence number.");
  const spreadMs = Math.max(...deliveries.map(({ at }) => at)) - Math.min(...deliveries.map(({ at }) => at));
  if (spreadMs > 1000) throw new Error(`50-client fan-out took ${spreadMs.toFixed(1)} ms; expected under 1000 ms.`);

  for (const client of group) {
    const received = new Set(
      client.deliveries
        .map(({ message }) => message.seq)
        .filter((seq) => seq > startSeq && seq <= fanoutSeq)
    );
    for (let seq = startSeq + 1; seq <= fanoutSeq; seq += 1) {
      if (!received.has(seq)) throw new Error(`A client missed ball sequence ${seq} before reconnect testing.`);
    }
  }

  const survivor = group[1];
  if (!survivor) throw new Error("Could not keep a survivor connection for the replay test.");
  const firstMissed = await survivor.waitForBallAfter(fanoutSeq);
  const secondMissed = await survivor.waitForBallAfter(firstMissed.message.seq);
  const expected = [firstMissed.message.seq, secondMissed.message.seq];
  if (secondMissed.message.seq !== firstMissed.message.seq + 1) {
    throw new Error("The survivor did not receive two consecutive balls.");
  }

  const replayClient = await openClient(fanoutSeq);
  const replayedFirst = await replayClient.waitForBallAfter(fanoutSeq);
  const replayedSecond = await replayClient.waitForBallAfter(replayedFirst.message.seq);
  const actual = [replayedFirst.message.seq, replayedSecond.message.seq];
  if (JSON.stringify(actual) !== JSON.stringify(expected)) {
    throw new Error(`Reconnect replay mismatch. Expected [${expected}], received [${actual}].`);
  }

  console.info(`PASS: 50 clients received ball #${fanoutSeq} within ${spreadMs.toFixed(1)} ms; replay delivered [${actual}].`);
}

main().catch((error: unknown) => {
  console.error("Live-feed smoke test failed:", error);
  process.exitCode = 1;
}).finally(() => {
  for (const client of clients) client.socket.close();
});
