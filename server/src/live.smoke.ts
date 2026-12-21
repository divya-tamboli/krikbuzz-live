import { setTimeout as delay } from "node:timers/promises";
import WebSocket from "ws";

interface MatchResponse {
  seq: number;
}

interface DeliveryMessage {
  type: string;
  seq?: number;
}

const apiUrl = process.env.API_URL ?? "http://127.0.0.1:4000";
const wsOrigin = process.env.WS_ORIGIN ?? "ws://127.0.0.1:4000";
const matchId = process.env.MATCH_ID ?? "demo";
const clients: WebSocket[] = [];

function openClient(since: number): Promise<WebSocket> {
  const url = new URL("/ws", wsOrigin);
  url.searchParams.set("matchId", matchId);
  url.searchParams.set("since", String(since));
  return new Promise((resolve, reject) => {
    const client = new WebSocket(url);
    const timeout = setTimeout(() => reject(new Error("Timed out connecting to the live feed.")), 8000);
    client.once("open", () => {
      clearTimeout(timeout);
      clients.push(client);
      resolve(client);
    });
    client.once("error", reject);
  });
}

function nextBall(client: WebSocket, timeoutMs = 10_000): Promise<{ message: DeliveryMessage; at: number }> {
  return new Promise((resolve, reject) => {
    const timeout = setTimeout(() => {
      client.off("message", receive);
      reject(new Error("Timed out waiting for a ball delivery."));
    }, timeoutMs);
    const receive = (raw: WebSocket.RawData): void => {
      const message = JSON.parse(raw.toString()) as DeliveryMessage;
      if (message.type !== "ball") return;
      clearTimeout(timeout);
      client.off("message", receive);
      resolve({ message, at: performance.now() });
    };
    client.on("message", receive);
  });
}

async function main(): Promise<void> {
  const response = await fetch(`${apiUrl}/api/matches/${encodeURIComponent(matchId)}`);
  if (!response.ok) throw new Error(`Could not load match ${matchId}: HTTP ${response.status}`);
  const match = await response.json() as MatchResponse;
  const start = match.seq;
  const group = await Promise.all(Array.from({ length: 50 }, () => openClient(start)));
  const firstDelivery = group.map((client) => nextBall(client));
  const deliveries = await Promise.all(firstDelivery);
  const sequences = new Set(deliveries.map(({ message }) => message.seq));
  if (sequences.size !== 1) throw new Error(`Clients received different sequence numbers: ${[...sequences].join(", ")}`);
  const spreadMs = Math.max(...deliveries.map(({ at }) => at)) - Math.min(...deliveries.map(({ at }) => at));
  if (spreadMs > 1000) throw new Error(`50-client fan-out took ${spreadMs.toFixed(1)} ms; expected under 1000 ms.`);

  const disconnected = group[0];
  const replaySince = deliveries[0]?.message.seq;
  if (typeof replaySince !== "number") throw new Error("Live delivery did not include a sequence number.");
  disconnected?.close();
  const survivor = group[1];
  if (!survivor) throw new Error("Could not keep a survivor connection for the replay test.");
  const recorded = [await nextBall(survivor), await nextBall(survivor)];
  const replayClient = await openClient(replaySince);
  const replayed = [await nextBall(replayClient), await nextBall(replayClient)];
  const expected = recorded.map(({ message }) => message.seq);
  const actual = replayed.map(({ message }) => message.seq);
  if (JSON.stringify(actual) !== JSON.stringify(expected)) {
    throw new Error(`Reconnect replay mismatch. Expected [${expected}], received [${actual}].`);
  }
  console.info(`PASS: 50 clients received ball #${replaySince} within ${spreadMs.toFixed(1)} ms; reconnect replay delivered [${actual}].`);
  await delay(50);
}

main().catch((error: unknown) => {
  console.error("Live-feed smoke test failed:", error);
  process.exitCode = 1;
}).finally(() => {
  for (const client of clients) client.close();
});
