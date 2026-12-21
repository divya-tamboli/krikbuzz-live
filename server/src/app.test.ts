import assert from "node:assert/strict";
import test from "node:test";
import jwt from "jsonwebtoken";
import request from "supertest";
import { createApp } from "./app.js";

process.env.JWT_SECRET = "test-secret-with-more-than-thirty-two-characters";

const app = createApp();
const fanToken = jwt.sign(
  { id: "000000000000000000000001", name: "Match Fan", email: "fan@example.com", role: "fan" },
  process.env.JWT_SECRET
);

test("health endpoint returns the required service contract", async () => {
  const response = await request(app).get("/api/health");
  assert.equal(response.status, 200);
  assert.deepEqual(response.body, { status: "ok" });
});

test("protected writes require an authenticated user", async () => {
  const response = await request(app)
    .post("/api/matches/demo/predictions")
    .send({ innings: 1, over: 0, bucket: "0-5" });
  assert.equal(response.status, 401);
});

test("chat blocks abusive content with the required 422 response", async () => {
  const response = await request(app)
    .post("/api/matches/demo/chat")
    .set("authorization", `Bearer ${fanToken}`)
    .send({ text: "you idiot" });
  assert.equal(response.status, 422);
  assert.match(response.body.error, /respectful/);
});

test("only admins may use the delivery simulator", async () => {
  const response = await request(app)
    .post("/api/matches/demo/simulate")
    .set("authorization", `Bearer ${fanToken}`)
    .send({ runs: 4 });
  assert.equal(response.status, 403);
});
