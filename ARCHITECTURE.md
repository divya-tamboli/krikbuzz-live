# Architecture and engineering notes

## System

```mermaid
flowchart LR
  Browser[React + TypeScript PWA] -->|HTTPS JSON / Bearer JWT| API[Express + TypeScript]
  Browser <-->|WebSocket JSON events| Hub[Per-process live hub]
  API --> Mongo[(MongoDB)]
  Hub -->|publish ball / chat / recap| Redis[(Redis Pub/Sub)]
  Redis --> Hub
  API -->|OpenAI-compatible API, optional| AI[LLM provider]
  API -->|VAPID Web Push, optional| Push[Browser push service]
```

The HTTP and WebSocket servers share one Node process. `LiveHub` is a small raw-WebSocket hub (not Socket.IO) so each delivery is a plain JSON message with the required `type: "ball"` and integer `seq`. Redis publication is best-effort for remote fan-out; local subscribers receive committed events even if Redis is unavailable, and a Redis error is logged explicitly.

## Delivery ordering and reconnects

1. A delivery is scored and persisted as a `Ball` with a unique `(matchId, seq)` index and a score snapshot.
2. The hub publishes the event to local sockets and Redis subscribers.
3. Each connection starts in replay mode. It is registered before Mongo is queried, so live arrivals are queued while missed deliveries are read in ascending sequence order.
4. The replay is sent first; queued events whose sequence is already covered are dropped, then newer deliveries are flushed in order.
5. Clients reconnect with their last seen `seq`. The API also supports `GET /api/matches/:id/balls?since=<seq>` for catch-up.

Slow sockets are closed with code `1013` before their write buffer grows without bound; reconnecting clients can replay the missed events. The unique sequence index prevents duplicate stored deliveries for the same match sequence.

For multi-instance deployment, use one MongoDB replica set/managed MongoDB cluster, one Redis service, and exactly one simulator lease holder. Redis Pub/Sub is ephemeral by design; MongoDB is the source of truth for replay. Add a durable queue or Mongo change stream if delivery publication must survive a process crash between database commit and publish.

The current hub is intentionally sized for the brief's 50-client live-link check, not a single-node 100,000-socket deployment. At 100,000 fans and one ball every three seconds, every ball creates roughly 33,000 socket writes/second. Per-process socket memory and outbound network bandwidth are the first constraints; Redis Pub/Sub then becomes the shared fan-out bottleneck. Scale by adding WebSocket nodes behind a WebSocket-capable load balancer, keeping clients distributed, sharding match rooms across Redis channels/brokers, and measuring per-node connection/network budgets. Keep the durable replay path in MongoDB (or a dedicated event log), not in Redis Pub/Sub.

## Data model

- `User`: normalized email, bcrypt hash, server-enforced `fan`/`admin` role.
- `Match`: current innings score, legal-ball count, target, teams, and latest sequence.
- `Ball`: immutable delivery facts, batter/bowler, sequence, and after-ball score snapshot.
- `Prediction`: unique fan / match / innings / over entry with a score applied after the over.
- `ChatMessage`: moderated, rate-limited, persisted fan messages.
- `InningsSummary`: one persistent three-highlight recap per match innings.
- `PushSubscription`: opt-in browser subscription endpoint and key material.

## Scoring and lock rules

Wides and no-balls add the supplied extras but do not advance legal balls. A legal over contains six legal deliveries. At legal-ball count zero, over 1 is open for predictions; during an over, the next over is open; at the boundary, that just-starting over is open until its first delivery. After an over completes, exact bucket matches earn 10, an adjacent bucket earns 3, and the remaining bucket earns 0.

## AI boundaries

- Commentary is generated asynchronously after the ball is broadcast. A verified score-derived line is stored immediately, so slow or unavailable AI never blocks live score updates.
- Q&A uses only persisted match facts. Common score/top-scorer/last-ball requests use deterministic data-derived answers; an optional model is instructed not to infer missing facts. Unknown questions are explicitly declined when no model is configured.
- Chat first applies local safety rules; if an AI provider is configured, a second classification runs before storage. Provider outages are logged and local filters remain active.

## Offline, alerts, and voice

The service worker caches the app shell and score API responses; the client also stores the latest 120 deliveries in local storage and renders them if offline. VAPID Web Push is opt-in, stored per subscriber, and sent on wickets; visible-page notifications also work with browser permission. Speech recognition uses the browser's available `SpeechRecognition` implementation and falls back to typed questions when unsupported.
