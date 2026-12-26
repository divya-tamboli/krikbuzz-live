# Krikbuzz Live

A mobile-first live cricket match room built for the India AI Open Round 2 brief. The UI, API, and shared contracts use TypeScript; the only JavaScript file is the browser service worker, which must be served as JavaScript by browsers.

## What is included

- **M1 — Auth and roles:** bcrypt password hashing, bearer JWTs, fan/admin roles, and server-checked admin-only simulation.
- **M2 — Live feed and score:** persisted, strictly increasing delivery sequences; legal-ball cricket overs; score, wickets, and run rate.
- **M3 — Realtime:** raw JSON WebSocket messages at `/ws?matchId=<id>&since=<seq>`, ordered replay on reconnect, and a Redis Pub/Sub fan-out adapter.
- **M4 — Predictions:** one prediction per fan per over, lock at the over's first ball, 10 points for an exact bucket and 3 for a neighboring bucket, with a live leaderboard.
- **M5 — Fan chat:** persisted match chat, five-message/10-second rate limit, and 422 moderation responses.
- **M6 — Match AI:** ball-data-only commentary that never blocks the live delivery; scorecard-grounded Q&A; configurable OpenAI-compatible provider; local factual answers and commentary when no provider is configured.
- **M7 — Product quality:** responsive UI, accessible controls, explicit empty/error states, installable PWA, offline scorecard cache, and keyboard-friendly forms.
- **G1 — Redis scaling:** publish/subscribe across API instances. With Redis configured, the demo simulator uses a short Redis leader lease so multiple API instances do not create duplicate deliveries.
- **G2 — Innings recap:** persistent, three-highlight recap emitted when an innings ends.
- **Bonus:** VAPID Web Push wicket alerts, offline scorecard, and browser speech-to-text for “Ask the match”.

## Run locally

Requirements: Node.js 20.19+, npm, and Docker Desktop (or a MongoDB-compatible URI).

```powershell
Copy-Item .env.example .env
```

Set `JWT_SECRET` to a random string of at least 32 characters and set `ADMIN_EMAIL` / `ADMIN_PASSWORD` if you want to test the admin simulator. The seed admin password must be at least 12 characters. For example, generate a secret with:

```powershell
node -e "console.log(require('crypto').randomBytes(32).toString('hex'))"
```

Start MongoDB and Redis:

```powershell
docker compose up -d mongo redis
npm install
npm run dev
```

Open `http://localhost:5173`. The API listens on port `4000`; the demo match (`demo`) starts automatically and produces a ball every three seconds. Register from the website to predict, ask questions, and chat. Configure the admin credentials before starting if you want to submit admin-only simulated deliveries at `POST /api/matches/demo/simulate`.

### Optional AI and push setup

Set `AI_BASE_URL`, `AI_API_KEY`, and `AI_MODEL` to an OpenAI-compatible chat-completions provider. Without them, the scorecard still works: commentary is generated from verified delivery facts, common questions get deterministic scorecard answers, local abuse filters remain active, and unknown questions are explicitly declined.

Generate VAPID keys with `npx web-push generate-vapid-keys`; place the public/private keys in `VAPID_PUBLIC_KEY` / `VAPID_PRIVATE_KEY`, and set `VAPID_SUBJECT` to a contact URI. Web Push requires HTTPS outside localhost. Browser permission is opt-in from the bell or wicket-alert card.

### Checks and build

```powershell
npm test
npm run typecheck
npm run build
```

To check the 50-client/one-second fan-out and reconnect replay against a running local demo, run:

```powershell
npm --workspace server run smoke:live
```

The smoke check waits for the next demo deliveries (up to about 10 seconds per ball). It verifies all 50 clients receive the same sequence within 1 second, then disconnects and verifies two missed balls replay in order.

## Submission handoff

### Feature status

| Brief area | Status | Notes |
|---|---|---|
| M1 Auth and roles | Implemented | Password hashing, bearer tokens, server-enforced fan/admin roles |
| M2 Live feed and score | Implemented | Persisted sequence, legal-ball overs, score and run rate |
| M3 Realtime and replay | Implemented | WebSocket fan-out and ordered reconnect replay |
| M4 Predictions and leaderboard | Implemented | Per-over lock, scoring and leaderboard |
| M5 Fan chat | Implemented | Persistence, rate limit and moderation response |
| M6 Grounded match AI | Implemented | Factual local fallback; optional provider configured through environment variables |
| M7 Product quality | Implemented | Responsive UI, accessibility basics, error/empty states and offline scorecard |
| G1 Redis scaling | Implemented; configure Redis | Set `REDIS_URL` and verify the deployed multi-instance setup |
| G2 Innings recap | Implemented | Persistent three-highlight recap |
| Bonus: PWA and offline scorecard | Implemented | Verify install and offline behaviour on the deployed HTTPS site |
| Bonus: voice questions | Implemented where supported | Depends on browser speech-recognition support |
| Bonus: wicket push notifications | Implemented; configure before demo | Requires HTTPS and VAPID keys |

### Verification log

Last local verification: 2026-12-21.

| Command/check | Result |
|---|---|
| `npm test` | Pass: 11 tests |
| `npm run typecheck` | Pass |
| `npm run build` | Pass |
| `npm audit --omit=dev` | Pass: 0 production vulnerabilities |
| `npm --workspace server run smoke:live` | Pass: 50 clients; delivery spread 3.3 ms; reconnect replay delivered both missed balls in order |

These are local results, not a claim that a public deployment has been tested. Repeat the smoke check against the live deployment before submission.

### AI usage log

- Development: Copilot-assisted implementation, debugging, testing and documentation. Review the project and be ready to explain its code and design; make only truthful authorship declarations.
- Runtime: match answers and fallback commentary use stored match facts. The optional model provider is configured with `AI_BASE_URL`, `AI_API_KEY` and `AI_MODEL`. Do not claim provider-backed behaviour in a demo until a provider is configured and tested. Keep API keys in the host's secret settings, never in the repository.

### Final checks before submitting

- Publish this project in a public GitHub repository and provide its URL.
- Deploy the client and WebSocket-capable API over HTTPS; provide a public live URL that works without a developer session and remains available through the judging period.
- Configure managed MongoDB. Configure Redis for multi-instance scaling, and configure AI/VAPID secrets for those optional live features.
- Test signup, prediction, chat, Ask the Match, offline behaviour, push permission, and the 50-client/reconnect check on the deployed URL.
- Check that `.env` and all credentials are absent from the repository and its history. `.env.example` contains placeholders only.
- Add the actual repository and live URLs to the submission form. Only accept the authorship/understanding declaration if it is true.

### Render deployment

The root `render.yaml` defines a static client and a WebSocket-capable Node API. In Render, create a Blueprint from the public GitHub repository and provide a MongoDB Atlas connection string for `MONGODB_URI`. The API creates a `JWT_SECRET`; `CLIENT_ORIGIN` and the client's `VITE_API_URL` use the Blueprint service URLs.

`plan: free` is for a no-cost preview only: Render free web services sleep after 15 minutes without traffic and can take about a minute to wake. Upgrade the API to an always-on paid plan before judging if the live link must stay responsive. MongoDB Atlas, Redis, and any AI provider have their own account/plan requirements. Set optional `REDIS_URL`, AI, admin, and VAPID values through Render's secret settings, never in this file.

## Required API

| Method | Route | Auth | Purpose |
|---|---|---|---|
| `GET` | `/api/health` | — | `{ "status": "ok" }` |
| `POST` | `/api/auth/signup` | — | `{ email, password, name }` |
| `POST` | `/api/auth/login` | — | `{ email, password }` |
| `GET` | `/api/matches` | — | Match list |
| `GET` | `/api/matches/:id/balls?since=<seq>` | — | Every stored ball after `seq`, in order |
| `GET` | `/ws?matchId=<id>&since=<seq>` | — | JSON ball stream and ordered replay |
| `POST` | `/api/matches/:id/predictions` | Fan | `{ innings, over, bucket }` |
| `GET` | `/api/matches/:id/leaderboard` | — | Prediction points |
| `POST` | `/api/matches/:id/chat` | Fan | `{ text }`; abusive chat returns HTTP 422 |
| `POST` | `/api/matches/:id/ask` | Fan | `{ question }` |
| `POST` | `/api/matches/:id/simulate` | Admin | Add one simulated delivery |

`GET /api/matches/:id` provides the match score, overs, run rate, and sequence. Every live delivery includes `type: "ball"` and an increasing integer `seq`.

## Latest verification — 2026-12-26

- `npm test`: all 11 backend tests passed.
- `npm run typecheck` and `npm run build`: passed for both workspaces.
- `npm audit --omit=dev`: zero production vulnerabilities.
- Live Render check: API health returned `{"status":"ok"}` and CORS allowed the active frontend origin.
- Live WebSocket smoke: 50 clients received ball `#1253` within 28.4 ms; reconnect replay returned balls `[1254, 1255]` in order.

The live smoke tracker records messages from the moment each WebSocket is created, then synchronizes clients before measuring a new broadcast. This keeps connection-time replay from being mistaken for a fan-out failure.
