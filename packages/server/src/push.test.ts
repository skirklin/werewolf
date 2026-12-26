import { describe, it, expect } from "vitest";
import { mkdtempSync, rmSync, statSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import type { Nudge, PushSubscriptionInfo } from "@party/core";
import { werewolfModule, type GameConfig, type PlayerView } from "@party/werewolf";
import { loadPushKeys, parseSubscription } from "./push.js";
import { RoomManager, type Client } from "./rooms.js";

const phone = (n: number | string): PushSubscriptionInfo => ({
  endpoint: `https://web.push.apple.com/phone-${n}`,
  keys: { p256dh: "BPubKey", auth: "secret" },
});

const config: GameConfig = {
  selection: { mode: "exact", roleCounts: { werewolf: 1, seer: 1 } },
  revealRoleOnDeath: false, nightSummary: "discreet", peacefulFirstNight: false,
};

/** Five players, all but the last with alerts on, and everything sent to their phones. */
function table(send?: (to: PushSubscriptionInfo, n: Nudge) => Promise<boolean>) {
  const sent: { to: string; nudge: Nudge }[] = [];
  const sender = send ?? (async (to: PushSubscriptionInfo, nudge: Nudge) => (sent.push({ to: to.endpoint, nudge }), true));
  const manager = new RoomManager([werewolfModule], undefined, sender);
  const room = manager.create("werewolf");
  const views = new Map<string, PlayerView>();
  const ids = Array.from({ length: 5 }, (_, i) => {
    const client: Client = { send: (m) => void (m.type === "view" && views.set(id, m.view as PlayerView)) };
    const { playerId: id } = room.addPlayer(`P${i}`, client);
    if (i < 4) room.handle(id, { type: "pushSubscribe", subscription: phone(i) });
    return id;
  });
  const act = (id: string, action: unknown) => room.handle(id, { type: "act", action });
  const start = () => {
    room.handle(ids[0], { type: "startGame", config });
    act(ids[0], { type: "startNight" });
  };
  return { manager, room, ids, views, act, start, sent };
}

describe("alerting phones", () => {
  it("tells every living player night has fallen in the same words, once, whatever their role", () => {
    const { ids, views, act, start, sent } = table();
    start();
    expect(sent.map((s) => s.to)).toEqual([0, 1, 2, 3].map((n) => phone(n).endpoint));
    expect(new Set(sent.map((s) => JSON.stringify(s.nudge))).size).toBe(1);
    // Someone acting is nobody else's business.
    const idler = ids.find((id) => views.get(id)!.idlePrompt)!;
    act(idler, { type: "nightIdle", targetId: views.get(idler)!.idlePrompt!.targetIds[0] });
    expect(sent).toHaveLength(4);
  });

  it("then only whoever is up to vote", () => {
    const { ids, views, act, start, sent } = table();
    start();
    sent.length = 0;
    act(ids[0], { type: "endNight" });
    for (let turn = views.get(ids[0])!.voteTurn; turn; turn = views.get(ids[0])!.voteTurn) {
      const seat = ids.indexOf(turn);
      expect(sent.map((s) => s.to)).toEqual(seat < 4 ? [phone(seat).endpoint] : []);
      sent.length = 0;
      act(turn, { type: "castVote", targetId: null });
    }
    expect(sent).toEqual([]); // the result asks nothing of anyone
  });

  it("stops on request, on leaving, and when the phone's subscription has died", async () => {
    const off = table();
    off.room.handle(off.ids[1], { type: "pushSubscribe", subscription: null });
    off.start();
    expect(off.sent).toHaveLength(3);
    off.room.handle(off.ids[2], { type: "leave" });
    expect(off.room.snapshot().push!.map(([id]) => id)).toEqual([off.ids[0], off.ids[3]]);

    const dead = table(async () => false);
    dead.start();
    await Promise.resolve();
    expect(dead.room.snapshot().push).toEqual([]);
  });

  it("a failing push service never disturbs the game", async () => {
    const error = console.error;
    console.error = () => {};
    try {
      const t = table(async () => { throw new Error("down"); });
      t.start();
      await new Promise((r) => setTimeout(r, 5));
      expect(t.views.get(t.ids[0])!.phase).toBe("night");
    } finally {
      console.error = error;
    }
  });

  it("survives a restart, and a save from before alerts still loads", () => {
    const { room, start } = table();
    start();
    const snap = JSON.parse(JSON.stringify(room.snapshot()));
    const next = new RoomManager([werewolfModule]);
    expect(next.restore([snap])).toEqual({ restored: 1, skipped: 0 });
    expect(next.get(room.code)!.snapshot().push).toHaveLength(4);
    const { push: _push, ...older } = snap;
    expect(new RoomManager([werewolfModule]).restore([older])).toEqual({ restored: 1, skipped: 0 });
  });

  it("never shows one player another's subscription", () => {
    const { room, views, start } = table();
    start();
    expect(JSON.stringify([room.info(), ...views.values()])).not.toMatch(/push\.apple/);
  });
});

describe("subscriptions off the wire", () => {
  it("accepts the push services browsers use, and nothing else", () => {
    const at = (endpoint: string) => parseSubscription({ ...phone(1), endpoint });
    for (const ok of ["https://web.push.apple.com/x", "https://fcm.googleapis.com/fcm/send/x", "https://updates.push.services.mozilla.com/wpush/v2/x"])
      expect(at(ok)).not.toBeNull();
    for (const bad of [
      "http://web.push.apple.com/x", "https://localhost/x", "https://10.0.0.1/x", "https://api.homelab.svc/x",
      "https://web.push.apple.com.evil.com/x", "https://web.push.apple.com:8443/x", "https://u:p@web.push.apple.com/x", "nonsense",
    ])
      expect(at(bad)).toBeNull();
    for (const junk of [null, 3, {}, { endpoint: "https://web.push.apple.com/x" }]) expect(parseSubscription(junk)).toBeNull();
  });
});

describe("the server's push keys", () => {
  it("are made once, kept, and private to the server", () => {
    const dir = mkdtempSync(join(tmpdir(), "push-"));
    try {
      const first = loadPushKeys(dir);
      expect(loadPushKeys(dir)).toEqual(first);
      expect(statSync(join(dir, "push-keys.json")).mode & 0o077).toBe(0);
    } finally {
      rmSync(dir, { recursive: true });
    }
  });
});
