import net from "node:net";
import type { PgBoss } from "pg-boss";
import { afterAll, describe, expect, it } from "vitest";
import { createBoss } from "../src/boss.ts";
import { startBossWithRetry } from "../src/start.ts";
import { databaseUrl } from "./helpers.ts";

/** A proxy to the test database that resets new connections while `drop()` says so, as a pooler can. */
async function flakyProxy(drop: () => boolean) {
  const target = new URL(databaseUrl());
  const sockets = new Set<net.Socket>();
  const server = net.createServer((client) => {
    sockets.add(client);
    client.on("error", () => {});
    if (drop()) {
      client.once("data", () => client.resetAndDestroy());
      return;
    }
    const upstream = net.connect(Number(target.port || 5432), target.hostname);
    sockets.add(upstream);
    upstream.on("error", () => client.destroy());
    client.pipe(upstream).pipe(client);
  });
  await new Promise<void>((resolve) => server.listen(0, "127.0.0.1", resolve));
  const url = new URL(target);
  url.hostname = "127.0.0.1";
  url.port = String((server.address() as net.AddressInfo).port);
  return {
    url: url.toString(),
    close() {
      for (const socket of sockets) socket.destroy();
      server.close();
    },
  };
}

const cleanup: (() => unknown)[] = [];
afterAll(async () => {
  for (const close of cleanup) await close();
});

describe("startBossWithRetry", () => {
  it("starts a fresh instance after a connection dropped during setup", async () => {
    const lines: string[] = [];
    const made: PgBoss[] = [];
    // Every connection of the first instance is dropped.
    const proxy = await flakyProxy(() => made.length === 1);
    const boss = await startBossWithRetry(
      () => {
        const instance = createBoss({
          mode: "vercel",
          connectionString: proxy.url,
          onError: () => {},
        });
        made.push(instance);
        return instance;
      },
      { delaysMs: [10, 10], log: (line) => lines.push(line) },
    );
    cleanup.push(async () => {
      await boss.stop();
      proxy.close();
    });
    expect(made).toHaveLength(2);
    expect(lines).toEqual([expect.stringMatching(/dropped during start .*retrying/)]);
    expect(lines[0]).not.toContain("127.0.0.1");
    await expect(boss.getQueues()).resolves.toBeInstanceOf(Array);
  });

  it("gives up after the last delay", async () => {
    const proxy = await flakyProxy(() => true);
    cleanup.push(() => proxy.close());
    let attempts = 0;
    await expect(
      startBossWithRetry(
        () => {
          attempts++;
          return createBoss({ mode: "vercel", connectionString: proxy.url, onError: () => {} });
        },
        { delaysMs: [10], log: () => {} },
      ),
    ).rejects.toThrow(/ECONNRESET|terminated/);
    expect(attempts).toBe(2);
  });

  it("doesn't retry a server's answer", async () => {
    let attempts = 0;
    await expect(
      startBossWithRetry(
        () => {
          attempts++;
          return createBoss({
            mode: "vercel",
            connectionString: databaseUrl(),
            overrides: { schema: "pgboss_does_not_exist" },
            onError: () => {},
          });
        },
        { delaysMs: [10], log: () => {} },
      ),
    ).rejects.toThrow();
    expect(attempts).toBe(1);
  });
});
