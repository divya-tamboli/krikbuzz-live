import dotenv from "dotenv";
import { fileURLToPath } from "node:url";
import { randomUUID } from "node:crypto";
import { createServer } from "node:http";
import mongoose from "mongoose";
import { Redis } from "ioredis";
import { attachLiveHub, createApp, seedDemoMatch, simulateDelivery } from "./app.js";
import { LiveHub } from "./live.js";
import { seedAdmin } from "./seedAdmin.js";

dotenv.config({ path: fileURLToPath(new URL("../../.env", import.meta.url)) });

async function main(): Promise<void> {
  const secret = process.env.JWT_SECRET;
  if (!secret || secret.length < 32) {
    throw new Error("Set JWT_SECRET to a random secret with at least 32 characters in the root .env file.");
  }
  const mongoUri = process.env.MONGODB_URI;
  if (!mongoUri) throw new Error("MONGODB_URI is required.");
  await mongoose.connect(mongoUri);
  await seedAdmin();
  await seedDemoMatch();

  const app = createApp();
  const server = createServer(app);
  const hub = new LiveHub(server);
  attachLiveHub(hub);
  const simulatorRedis = process.env.REDIS_URL ? new Redis(process.env.REDIS_URL) : null;
  simulatorRedis?.on("error", (error: Error) => console.error("Simulator lease Redis error:", error));
  const simulatorOwner = randomUUID();
  const port = Number(process.env.PORT ?? 4000);
  server.listen(port, () => {
    console.info(`Krikbuzz API listening on http://localhost:${port}`);
  });

  let stopping = false;
  const stop = (): void => {
    if (stopping) return;
    stopping = true;
    clearTimeout(simulationTimer);
    server.close(() => {
      void Promise.all([
        hub.close(),
        simulatorRedis?.quit(),
        mongoose.disconnect()
      ]).catch((error: unknown) => {
        console.error("Could not close cleanly:", error);
        process.exitCode = 1;
      });
    });
  };
  process.once("SIGINT", stop);
  process.once("SIGTERM", stop);

  let simulationTimer: NodeJS.Timeout;
  const simulate = async (): Promise<void> => {
    if (stopping) return;
    try {
      let isSimulatorOwner = simulatorRedis === null;
      if (simulatorRedis) {
        const lease = await simulatorRedis.eval(
          "if redis.call('GET', KEYS[1]) == ARGV[1] then return redis.call('EXPIRE', KEYS[1], ARGV[2]) end; return redis.call('SET', KEYS[1], ARGV[1], 'EX', ARGV[2], 'NX') and 1 or 0",
          1,
          "krikbuzz:simulator:leader",
          simulatorOwner,
          "9"
        );
        isSimulatorOwner = lease === 1 || lease === "OK";
      }
      if (isSimulatorOwner) await simulateDelivery("demo");
    } catch (error) {
      console.error("Demo ball simulator failed:", error);
    }
    if (!stopping) simulationTimer = setTimeout(() => void simulate(), 3000);
  };
  simulationTimer = setTimeout(() => void simulate(), 3000);
}

main().catch((error: unknown) => {
  console.error("Krikbuzz server could not start:", error);
  process.exitCode = 1;
});
