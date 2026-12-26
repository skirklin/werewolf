import { it, expect } from "vitest";
import { spawn } from "node:child_process";
import { fileURLToPath } from "node:url";
import { dirname, join } from "node:path";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { createServer } from "node:net";

/**
 * Start the server the way the container does. Tests load modules through
 * vitest, which forgives imports that plain Node refuses, so without this a
 * server that can't even start passes every other test.
 */
it("starts under plain Node, answers, and stops cleanly", async () => {
  const port = await new Promise<number>((res) => {
    const probe = createServer().listen(0, "127.0.0.1", () => {
      const { port } = probe.address() as { port: number };
      probe.close(() => res(port));
    });
  });
  const dir = mkdtempSync(join(tmpdir(), "boot-"));
  const server = spawn(process.execPath, ["--import", "tsx", join(dirname(fileURLToPath(import.meta.url)), "index.ts")], {
    env: { ...process.env, PORT: String(port), HOST: "127.0.0.1", WEREWOLF_DATA_DIR: dir },
  });
  let output = "";
  server.stdout.on("data", (b) => (output += b));
  server.stderr.on("data", (b) => (output += b));
  const exited = new Promise<number | null>((res) => server.on("exit", res));
  try {
    let key: string | undefined;
    for (let i = 0; i < 100 && !key && server.exitCode === null; i++) {
      key = await fetch(`http://127.0.0.1:${port}/api/push-key`).then((r) => r.json()).then((v) => (v as { key: string }).key).catch(() => undefined);
      if (!key) await new Promise((r) => setTimeout(r, 100));
    }
    expect(key, output).toMatch(/^[\w-]{87}$/);
    server.kill("SIGTERM");
    expect(await exited).toBe(0);
  } finally {
    server.kill("SIGKILL");
    rmSync(dir, { recursive: true, force: true });
  }
}, 20_000);
