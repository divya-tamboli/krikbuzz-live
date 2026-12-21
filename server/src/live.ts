import { randomUUID } from "node:crypto";
import type { Server as HttpServer } from "node:http";
import { Redis } from "ioredis";
import { WebSocket, WebSocketServer } from "ws";
import { Ball, type IBall } from "./models.js";

interface BallEvent extends Record<string, unknown> {
  type: "ball";
  matchId: string;
  seq: number;
  innings: number;
  over: number;
  ballInOver: number;
  runs: number;
  extras: number;
  extrasType?: string;
  total: number;
  wicket: boolean;
  batter: string;
  bowler: string;
  commentary: string;
  score: { runs: number; wickets: number; overs: string; legalBalls: number; target?: number };
  createdAt: string;
}

type LiveMessage = BallEvent | (Record<string, unknown> & { type: string; matchId: string; seq?: number });

function isBallEvent(message: LiveMessage): message is BallEvent {
  return message.type === "ball" && typeof message.seq === "number";
}

interface ClientState {
  ws: WebSocket;
  paused: boolean;
  pending: LiveMessage[];
  lastSeq: number;
}

function serializeBall(ball: IBall, score: { runs: number; wickets: number; legalBalls: number; target?: number }): BallEvent {
  return {
    type: "ball",
    matchId: ball.matchId,
    seq: ball.seq,
    innings: ball.innings,
    over: ball.over,
    ballInOver: ball.ballInOver,
    runs: ball.runs,
    extras: ball.extras,
    extrasType: ball.extrasType,
    total: ball.total,
    wicket: ball.wicket,
    batter: ball.batter,
    bowler: ball.bowler,
    commentary: ball.commentary,
    score: {
      runs: score.runs,
      wickets: score.wickets,
      overs: `${Math.floor(score.legalBalls / 6)}.${score.legalBalls % 6}`,
      legalBalls: score.legalBalls,
      target: score.target
    },
    createdAt: ball.createdAt.toISOString()
  };
}

export class LiveHub {
  private readonly rooms = new Map<string, Set<ClientState>>();
  private readonly nodeId = randomUUID();
  private readonly redisPublisher: Redis | null;
  private readonly redisSubscriber: Redis | null;

  constructor(private readonly httpServer: HttpServer) {
    const redisUrl = process.env.REDIS_URL;
    this.redisPublisher = redisUrl ? new Redis(redisUrl) : null;
    this.redisSubscriber = redisUrl ? new Redis(redisUrl) : null;
    if (this.redisSubscriber) {
      this.redisSubscriber.subscribe("krikbuzz:balls").catch((error: unknown) => {
        console.error("Redis live-feed subscription failed:", error);
      });
      this.redisSubscriber.on("message", (_channel, payload) => {
        try {
          const envelope = JSON.parse(payload) as { origin: string; event: LiveMessage };
          if (envelope.origin !== this.nodeId) this.deliver(envelope.event);
        } catch (error) {
          console.error("Ignoring malformed Redis live-feed event:", error);
        }
      });
      this.redisPublisher?.on("error", (error: Error) => console.error("Redis publisher error:", error));
      this.redisSubscriber.on("error", (error: Error) => console.error("Redis subscriber error:", error));
    }
    const wss = new WebSocketServer({ noServer: true, maxPayload: 16 * 1024 });
    httpServer.on("upgrade", (request, socket, head) => {
      const url = new URL(request.url ?? "/", `http://${request.headers.host ?? "localhost"}`);
      if (url.pathname !== "/ws") {
        socket.destroy();
        return;
      }
      const matchId = url.searchParams.get("matchId");
      const sinceText = url.searchParams.get("since") ?? "0";
      const since = Number(sinceText);
      if (!matchId || !Number.isSafeInteger(since) || since < 0) {
        socket.write("HTTP/1.1 400 Bad Request\r\n\r\n");
        socket.destroy();
        return;
      }
      wss.handleUpgrade(request, socket, head, (ws) => {
        this.connect(ws, matchId, since);
      });
    });
  }

  async publish(event: BallEvent): Promise<void> {
    this.deliver(event);
    await this.publishToRedis(event);
  }

  viewerCount(matchId: string): number {
    return this.rooms.get(matchId)?.size ?? 0;
  }

  async publishAuxiliary(matchId: string, event: Record<string, unknown> & { type: string }): Promise<void> {
    const message = { ...event, matchId } as LiveMessage;
    this.deliver(message);
    await this.publishToRedis(message);
  }

  private async publishToRedis(event: LiveMessage): Promise<void> {
    if (this.redisPublisher) {
      try {
        await this.redisPublisher.publish("krikbuzz:balls", JSON.stringify({ origin: this.nodeId, event }));
      } catch (error) {
        console.error("Could not publish event to Redis; this server's connected fans still received it:", error);
      }
    }
  }

  async close(): Promise<void> {
    const clients = [this.redisPublisher, this.redisSubscriber].filter((client): client is Redis => client !== null);
    await Promise.all(clients.map((client) => client.quit()));
  }

  private connect(ws: WebSocket, matchId: string, since: number): void {
    const client: ClientState = { ws, paused: true, pending: [], lastSeq: since };
    const room = this.rooms.get(matchId) ?? new Set<ClientState>();
    room.add(client);
    this.rooms.set(matchId, room);
    ws.on("close", () => {
      room.delete(client);
      if (room.size === 0) this.rooms.delete(matchId);
    });
    ws.on("error", (error) => console.error("WebSocket client error:", error));

    void (async () => {
      try {
        const replay = await Ball.find({ matchId, seq: { $gt: since } }).sort({ seq: 1 }).lean();
        for (const ball of replay) {
          if (ball.seq <= client.lastSeq) continue;
          this.send(client, {
            ...serializeBall(ball as IBall, {
              runs: ball.scoreRuns,
              wickets: ball.scoreWickets,
              legalBalls: ball.scoreLegalBalls,
              target: ball.scoreTarget
            })
          });
          client.lastSeq = ball.seq;
        }
        client.paused = false;
        for (const event of client.pending) {
          if (!isBallEvent(event)) {
            this.send(client, event);
          } else if (event.seq > client.lastSeq) {
            this.send(client, event);
            client.lastSeq = event.seq;
          }
        }
        client.pending = [];
      } catch (error) {
        console.error("Could not replay missed match deliveries:", error);
        if (ws.readyState === WebSocket.OPEN) ws.close(1011, "Could not replay match data");
      }
    })();
  }

  private deliver(event: LiveMessage): void {
    for (const client of this.rooms.get(event.matchId) ?? []) {
      if (client.paused) {
        client.pending.push(event);
      } else if (!isBallEvent(event)) {
        this.send(client, event);
      } else if (event.seq > client.lastSeq) {
        this.send(client, event);
        client.lastSeq = event.seq;
      }
    }
  }

  private send(client: ClientState, event: LiveMessage): void {
    if (client.ws.readyState !== WebSocket.OPEN) return;
    if (client.ws.bufferedAmount > 512 * 1024) {
      client.ws.close(1013, "Client is too slow; reconnect to replay missed balls");
      return;
    }
    client.ws.send(JSON.stringify(event));
  }
}

export function createBallEvent(ball: IBall, score: { runs: number; wickets: number; legalBalls: number; target?: number }): BallEvent {
  return serializeBall(ball, score);
}
