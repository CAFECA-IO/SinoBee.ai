/**
 * npm run swarm — run the whole SinoBee.ai stack on one port (default 10023):
 *   1. PostgreSQL in docker (`sinobee-postgres`) when .env has no DATABASE_URL and there is no SQLite data yet:
 *      random user and password, DATABASE_URL written to .env (scripts/docker-services.ts)
 *   2. apply database migrations (PostgreSQL if DATABASE_URL is set, otherwise SQLite)
 *   3. settings: move registered variables out of .env into the database (secrets encrypted), and generate
 *      missing keys (skill signing key, Boltchain site wallet and master key) — see /admin → Settings
 *   4. Boltchain: start a local node in docker (`sinobee-boltchain`, RPC on 127.0.0.1:8545 with --rpc-storage)
 *      unless a node RPC is configured
 *   5. Ollama (`sinobee-ollama`) and ComfyUI with MiniMax H3 (`sinobee-h3`, NVIDIA GPU only) for SinoBee.ai:
 *      OLLAMA_URL / COMFYUI_URL written to .env; task containers join the `sinobee` network to reach them
 *   6. seed the official skills (idempotent)
 *   7. build the site if needed (production mode)
 *   8. start the web server on :10023, the task worker and the agent gateway on :10025 (線上使用), with prefixed logs
 * Missing docker images are built (Boltchain node, H3) or pulled (PostgreSQL, Ollama). The SinoBee image that tasks
 * run in is not built at start-up (a missing one is reported); --build builds the latest one.
 *
 * Options:
 *   npm run swarm -- --dev        next dev instead of a production build (hot reload, DEV_LOGIN works)
 *   npm run swarm -- --build      fresh production build; build the latest SinoBee image (task containers, from
 *                                 SINOBEE_SRC); rebuild the Boltchain and H3 images; pull PostgreSQL / Ollama
 *   npm run swarm -- --no-worker  web only
 *   npm run swarm -- --no-agent   do not start the agent gateway (線上使用: each user's own SinoBee container)
 *   npm run swarm -- --no-locutus do not start the Locutus hub (Borg Locutus nodes supplying models; locutus.enabled)
 *   npm run swarm -- --no-boltchain   do not start the Boltchain node (storage stays local/S3)
 *   npm run swarm -- --no-postgres    never start PostgreSQL (SQLite unless DATABASE_URL is set)
 *   npm run swarm -- --postgres       start PostgreSQL even though SQLite data exists (it is not copied)
 *   npm run swarm -- --no-ollama / --no-h3   do not start Ollama / MiniMax H3
 *   npm run swarm -- --rebuild-node   rebuild only the Boltchain node image
 *   BOLT_RPC_URL=https://…   use that node instead of starting one; BOLT_NODE_RPC_PORT, BOLTCHAIN_REF
 *   OLLAMA_URL / COMFYUI_URL pointing to another host: use that server instead of starting one
 *   SWARM_KEEP=1 (or BOLT_NODE_KEEP=1)   leave the containers running when the swarm stops
 *   SWARM_PORT=12345 npm run swarm
 */
import "dotenv/config";
import { spawn, type ChildProcess } from "node:child_process";
import { existsSync, rmSync } from "node:fs";
import path from "node:path";
import { dockerAvailable, isLocalRpc, siteAddress, startNode, stopNode, waitForNode } from "./boltchain-node";
import { NETWORK, SERVICE, minimaxH3, ollama, postgres, sinobeeImage, stopServices } from "./docker-services";

const root = path.resolve(import.meta.dirname, "..");
const args = new Set(process.argv.slice(2));
const dev = args.has("--dev");
const port = Number(process.env.SWARM_PORT ?? 10023);
const bin = (name: string) => path.join(root, "node_modules", ".bin", process.platform === "win32" ? `${name}.cmd` : name);

// The origin users sign in to must match the port we serve on (CAFECA signs the exact origin).
// A local origin on another port (e.g. the :3000 default from .env.example) is moved to this port;
// a public origin (https://sinobee.ai behind a reverse proxy) is kept as is.
if (!process.env.PUBLIC_ORIGIN) process.env.PUBLIC_ORIGIN = `http://localhost:${port}`;
else {
  const u = new URL(process.env.PUBLIC_ORIGIN);
  if (["localhost", "127.0.0.1"].includes(u.hostname) && Number(u.port || 80) !== port) {
    u.port = String(port);
    process.env.PUBLIC_ORIGIN = u.origin;
  }
}

const color = { swarm: "\x1b[33m", web: "\x1b[36m", worker: "\x1b[35m", agent: "\x1b[96m", locutus: "\x1b[92m", bolt: "\x1b[32m", docker: "\x1b[34m" } as const;
const log = (who: keyof typeof color, line: string) => console.log(`${color[who]}[${who}]\x1b[0m ${line}`);

function pipe(who: keyof typeof color, p: ChildProcess) {
  for (const s of [p.stdout, p.stderr]) {
    let buf = "";
    s?.on("data", (d: Buffer) => {
      buf += d.toString();
      const lines = buf.split("\n");
      buf = lines.pop() ?? "";
      for (const l of lines) log(who, l);
    });
  }
}

function run(who: keyof typeof color, cmd: string, argv: string[], env: Record<string, string> = {}): Promise<void> {
  return new Promise((resolve, reject) => {
    const p = spawn(cmd, argv, { cwd: root, env: { ...process.env, ...env }, stdio: ["ignore", "pipe", "pipe"] });
    pipe(who, p);
    p.on("exit", (code) => (code === 0 ? resolve() : reject(new Error(`${path.basename(cmd)} ${argv.join(" ")} exited with ${code}`))));
    p.on("error", reject);
  });
}

const children: ChildProcess[] = [];
let nodeStarted = false;

/** Local Boltchain node unless one is configured (see scripts/boltchain-node.ts) */
async function boltchain() {
  const { sv, svBool } = await import("../src/lib/settings/cache");
  const blog = (l: string) => log("bolt", l);
  // storage on Boltchain is paused by default (CAFECA moved to BorgChain); the node is only needed to store, or to
  // bring back objects that are kept on Boltchain alone
  if (!svBool("boltchain.storage")) {
    const { db } = await import("../src/lib/db");
    const left = await db.storageObject.count({ where: { status: "STORED", mirrored: false } }).catch(() => 0);
    if (!left) {
      blog("Boltchain storage is paused: no node needed (notarization runs on BorgChain)");
      return;
    }
    blog(`Boltchain storage is paused; starting the node to bring ${left} object(s) back into the mirror`);
  }
  const rpcPort = Number(process.env.BOLT_NODE_RPC_PORT || 8545);
  const url = sv("boltchain.rpcUrl") || `http://127.0.0.1:${rpcPort}`;
  const addr = siteAddress(sv("boltchain.walletKey"));
  if (addr) blog(`site wallet ${addr}`);
  if (!isLocalRpc(url)) {
    blog(`using the Boltchain node at ${url}`);
    await waitForNode(url, addr, blog, 15_000);
    return;
  }
  if (!dockerAvailable()) {
    blog("docker is not available: Boltchain storage is off for this run (objects stay in local/S3 storage)");
    return;
  }
  await startNode(root, Number(new URL(url).port || rpcPort), blog, { rebuild: args.has("--rebuild-node") || args.has("--build") });
  nodeStarted = true;
  await waitForNode(url, addr, blog);
  // tell the web server and the worker where the node is for this run (not stored: the node lives with the swarm)
  // filled in by swarm, not chosen by the admin: marked so /admin shows them as "由 swarm 帶入" and lets the admin override them
  const mark = (name: string) => (process.env.SINOBEE_SWARM_ENV = [...new Set([...(process.env.SINOBEE_SWARM_ENV ?? "").split(",").filter(Boolean), name])].join(","));
  if (!sv("boltchain.rpcUrl")) (process.env.BOLT_RPC_URL = url), mark("BOLT_RPC_URL");
}

/** Move .env settings into the database and create missing keys */
async function settings() {
  const store = await import("../src/lib/settings/store");
  await store.loadSettings({ refreshEveryMs: 0 });
  await store.importEnvFile(path.join(root, ".env"), (l) => log("swarm", l));
  await store.generateMissing((l) => log("swarm", l));
}

const keep = process.env.SWARM_KEEP === "1" || process.env.BOLT_NODE_KEEP === "1";
const started: string[] = [];

/** Ollama and MiniMax H3 for SinoBee.ai; task containers join their network */
async function aiServices() {
  const dlog = (l: string) => log("docker", l);
  const task: string[] = [];
  for (const [flag, fn, key] of [["--no-ollama", ollama, "OLLAMA_HOST"], ["--no-h3", minimaxH3, "COMFYUI_URL"]] as const) {
    if (args.has(flag)) continue;
    try {
      const inside = await fn(root, dlog, { refresh: args.has("--build"), rebuild: args.has("--build") });
      if (inside) {
        task.push(`${key}=${inside}`);
        started.push(key === "OLLAMA_HOST" ? SERVICE.ollama : SERVICE.h3);
      }
    } catch (e) {
      dlog(`${flag.slice(5)} not started: ${e instanceof Error ? e.message : e}`);
    }
  }
  if (!task.length) return;
  const { sv } = await import("../src/lib/settings/cache");
  // task containers use the services' network unless one is configured (src/lib/config.ts taskServices)
  if ((sv("runner.network") || NETWORK) === NETWORK) {
    // existing user containers join the network too (they get the service URLs when they are next recreated)
    const { spawnSync } = await import("node:child_process");
    const ids = spawnSync("docker", ["ps", "-aq", "--filter", "label=ai.sinobee.user"], { encoding: "utf8" }).stdout.split("\n").filter(Boolean);
    for (const id of ids) spawnSync("docker", ["network", "connect", NETWORK, id]);
  }
  else dlog(`task containers use network ${sv("runner.network")}: connect it to ${NETWORK} for them to reach Ollama / H3`);
}

let stopping = false;
function stopAll(code = 0) {
  if (stopping) return;
  stopping = true;
  log("swarm", "stopping…");
  for (const c of children) c.kill("SIGTERM");
  if (nodeStarted && !keep) stopNode((l) => log("bolt", l));
  if (started.length && !keep) stopServices(started, (l) => log("docker", l));
  setTimeout(() => process.exit(code), 3000).unref();
}
process.on("SIGINT", () => stopAll(0));
process.on("SIGTERM", () => stopAll(0));

function start(who: "web" | "worker" | "agent" | "locutus", cmd: string, argv: string[], env: Record<string, string> = {}) {
  const p = spawn(cmd, argv, { cwd: root, env: { ...process.env, ...env }, stdio: ["ignore", "pipe", "pipe"] });
  pipe(who, p);
  children.push(p);
  p.on("exit", (code) => {
    if (stopping) return;
    log("swarm", `${who} exited (${code}); shutting down`);
    stopAll(code ?? 1);
  });
}

async function main() {
  if (!args.has("--no-postgres")) {
    if (dockerAvailable()) {
      await postgres(root, (l) => log("docker", l), { refresh: args.has("--build"), force: args.has("--postgres") });
      if (/^postgres/.test(process.env.DATABASE_URL ?? "") && new URL(process.env.DATABASE_URL!).port === String(Number(process.env.SINOBEE_POSTGRES_PORT || 15432))) started.push(SERVICE.postgres);
    } else if (!process.env.DATABASE_URL) log("docker", "docker is not available: using SQLite");
  }
  const db = /^postgres(ql)?:\/\//.test(process.env.DATABASE_URL ?? "") ? "PostgreSQL" : `SQLite (${process.env.SQLITE_PATH || "./data/sinobee.db"})`;
  log("swarm", `database: ${db}`);

  await run("swarm", bin("prisma"), ["generate", "--schema", "prisma/schema.prisma"]);
  await run("swarm", bin("prisma"), ["generate", "--schema", "prisma/sqlite/schema.prisma"]);
  await run("swarm", bin("prisma"), ["migrate", "deploy"]);
  await settings();

  if (!args.has("--no-boltchain")) {
    try {
      await boltchain();
    } catch (e) {
      log("bolt", `Boltchain node not started: ${e instanceof Error ? e.message : e} — storage stays local/S3 for this run`);
      delete process.env.BOLT_RPC_URL;
    }
  }
  if (dockerAvailable()) {
    await aiServices();
    const { sv } = await import("../src/lib/settings/cache");
    if (sv("runner.mode") !== "mock")
      await sinobeeImage(sv("runner.image") || "sinobee:latest", (l) => log("docker", l), { build: args.has("--build") }).catch((e) =>
        log("docker", `SinoBee image not built: ${e instanceof Error ? e.message : e}`),
      );
  }
  await run("swarm", bin("tsx"), ["prisma/seed.ts"]);

  if (!dev && (args.has("--build") || !existsSync(path.join(root, ".next", "BUILD_ID")))) {
    log("swarm", "building the site (production)…");
    // stale route types from an earlier `next dev` break type checking after a route is removed
    rmSync(path.join(root, ".next", "dev", "types"), { recursive: true, force: true });
    await run("swarm", bin("next"), ["build"]);
  }

  // the web server hands users to the agent gateway's origin
  if (!process.env.AGENT_ORIGIN) process.env.AGENT_ORIGIN = `http://localhost:${process.env.AGENT_PORT || 10025}`;
  start("web", bin("next"), [dev ? "dev" : "start", "-p", String(port)], { PORT: String(port) });
  if (!args.has("--no-worker")) start("worker", bin("tsx"), ["worker/index.ts"]);
  // 線上使用: each user's own SinoBee container behind the agent gateway (needs docker)
  if (!args.has("--no-agent") && dockerAvailable()) {
    start("agent", bin("tsx"), ["scripts/agent-gateway.ts"]);
    log("swarm", `線上使用 (agent gateway) → ${process.env.AGENT_ORIGIN}`);
  }
  // Borg Locutus nodes supplying models (locutus.enabled): the hub they link to
  const { svBool } = await import("../src/lib/settings/cache");
  if (!args.has("--no-locutus") && svBool("locutus.enabled")) {
    start("locutus", bin("tsx"), ["scripts/locutus-hub.ts"]);
    log("swarm", "Locutus hub started (locutus.enabled)");
  }
  log("swarm", `SinoBee.ai → ${process.env.PUBLIC_ORIGIN}  (${dev ? "dev" : "production"}${args.has("--no-worker") ? ", no worker" : " + worker"})  Ctrl-C to stop`);
}

main().catch((e) => {
  log("swarm", String(e instanceof Error ? e.message : e));
  stopAll(1);
});
