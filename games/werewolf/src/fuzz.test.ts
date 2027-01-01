import { describe, it, expect } from "vitest";
import { GameError, makeRng, type RosterEntry } from "@party/core";
import type { GameConfig, GameState, PlayerId } from "./types.js";
import type { PlayerView } from "./views.js";
import type { WerewolfAction } from "./protocol.js";
import { living, unackedNightResults } from "./engine.js";
import { werewolfModule } from "./module.js";
import { ROLES, onWolfTeam } from "./roles.js";
import { maxWolfTeam } from "./setup.js";

/**
 * Whole games of random legal moves, from random decks, to find combinations of
 * roles nobody thought to write a test for. The seeds are fixed, so a failure
 * repeats: the message names the game, and `play(deck, seed)` replays it.
 *
 * Moves are chosen from each seat's own view, as a phone would, so this also
 * shows that a view always offers a legal move to whoever the game waits for.
 */

/** No game should take anywhere near this many nights. */
const MAX_ROUNDS = 60;

type Rng = () => number;
const int = (r: Rng, n: number) => Math.floor(r() * n);
const pickOne = <T>(r: Rng, xs: readonly T[]): T => xs[int(r, xs.length)];

/** Up to `n` distinct specials, each dealt once. */
function specials(r: Rng, n: number, from = Object.keys(ROLES)): Record<string, number> {
  const ids = from.filter((id) => id !== "villager" && id !== "werewolf");
  return Object.fromEntries(Array.from({ length: n }, () => [pickOne(r, ids), 1]));
}

const exact = (roleCounts: Record<string, number>): GameConfig["selection"] => ({ mode: "exact", roleCounts });

/**
 * Ways to build a table, and how many games of each to play. The last two aim
 * at corners a uniform deck rarely reaches, and even they need many games.
 */
const DECKS: Record<string, { games: number; deal: (r: Rng) => { players: number; selection: GameConfig["selection"] } }> = {
  "a pool deal": {
    games: 80,
    deal: (r) => ({ players: 5 + int(r, 12), selection: { mode: "pool", overrides: {}, repeats: r() < 0.5 } }),
  },
  "any specials at all": {
    games: 120,
    deal: (r) => {
      const players = 6 + int(r, 10);
      const n = int(r, players - 1);
      for (;;) {
        const roleCounts = { werewolf: 1, ...specials(r, n) };
        const wolves = Object.keys(roleCounts).filter(onWolfTeam).length;
        if (wolves <= maxWolfTeam(players)) return { players, selection: exact(roleCounts) };
      }
    },
  },
  // Nothing else here can be mimicked, so the Drunk always thinks it's a wolf.
  "a Drunk Werewolf": {
    games: 600,
    deal: () => ({ players: 9, selection: exact({ werewolf: 1, drunk: 1 }) }),
  },
  // Few enough players that several powers often land on the same one.
  "deaths that set off others": {
    games: 1000,
    deal: (r) => ({
      players: 6,
      selection: exact({ werewolf: 1, cursed: 1, hunter: 1, witch: 1, ...specials(r, 1, ["bodyguard", "toughGuy", "witness", "medium", "troublemaker"]) }),
    }),
  },
};

function freeze<T>(o: T): T {
  if (o && typeof o === "object" && !Object.isFrozen(o)) {
    Object.freeze(o);
    Object.values(o).forEach(freeze);
  }
  return o;
}

/** A legal answer to whatever this view is asking for at night. */
function nightMove(r: Rng, view: PlayerView): WerewolfAction | null {
  if (view.nightAwaitingAck) return { type: "nightAck" };
  if (view.idlePrompt) return { type: "nightIdle", targetId: pickOne(r, view.idlePrompt.targetIds) };
  const p = view.nightPrompt;
  if (!p) return null;
  if (p.canSkip && r() < 0.6) return { type: "nightSkip" };
  const a = pickOne(r, p.targetIds);
  const b = pickOne(r, p.targetIds.filter((id) => id !== a));
  switch (p.kind) {
    case "witch":
      return {
        type: "witchAction",
        heal: p.witch!.healAvailable && r() < 0.3,
        poisonTargetId: p.witch!.poisonAvailable && r() < 0.4 ? a : null,
      };
    case "swap":
      return { type: "swapAction", aId: a, bId: b };
    case "detect":
      return { type: "detectAction", aId: a, bId: b };
    case "raise":
      return { type: "raiseAction", targetId: r() < 0.3 ? a : null };
    default:
      return { type: "nightChoice", targetId: a };
  }
}

/** The night that just ended must add up: everything that changed was announced. */
function checkDawn(before: GameState, after: GameState) {
  const events = after.announcement!.events;
  const died = events.flatMap((e) => (e.t === "killed" || e.t === "poisoned" || e.t === "shot" || e.t === "died" ? [e.playerId] : []));
  const raised = events.flatMap((e) => (e.t === "raised" ? [e.playerId] : []));
  const now = new Map(after.players.map((p) => [p.id, p]));
  const ids = (ps: { id: PlayerId }[]) => ps.map((p) => p.id).sort();
  expect([...died].sort(), "deaths, each announced once").toEqual(ids(before.players.filter((p) => p.alive && !now.get(p.id)!.alive)));
  expect([...raised].sort(), "raises, each announced once").toEqual(ids(before.players.filter((p) => !p.alive && now.get(p.id)!.alive)));
  for (const p of before.players)
    if (!now.get(p.id)!.alive) expect(now.get(p.id)!.roleId, "the dead keep the role they died with").toBe(p.roleId);
}

/** Play one game to the end, checking it all the way. */
function play(deck: string, seed: number): GameState {
  const r = makeRng(seed);
  const { players, selection } = DECKS[deck].deal(r);
  const seats: RosterEntry[] = Array.from({ length: players }, (_, i) => ({ id: `p${i}`, name: `P${i}`, isHost: i === 0, connected: true }));
  const config = werewolfModule.parseConfig(
    { selection, revealRoleOnDeath: false, nightSummary: "detailed", peacefulFirstNight: r() < 0.3 } satisfies GameConfig,
    players
  );
  let s = freeze(werewolfModule.start(seats, config, { seed, code: "FUZZ" }));
  // Frozen, so a move that changes the old state in place throws.
  const act = (id: PlayerId, action: WerewolfAction) => {
    s = freeze(werewolfModule.act(s, id, action, { isHost: id === "p0" }));
  };
  act("p0", { type: "startNight" });

  while (s.phase !== "gameOver") {
    expect(s.round, "the game should have ended by now").toBeLessThan(MAX_ROUNDS);
    for (const p of s.players) expect(werewolfModule.view(s, p.id).you.roleId, "a Drunk never learns it").not.toBe("drunk");
    if (s.phase === "night") {
      const before = s;
      // Everyone does what their phone asks; the night must then end by itself.
      for (const { id } of before.players)
        for (let asks = 0; asks < 2 && s.phase === "night"; asks++) {
          const move = nightMove(r, werewolfModule.view(s, id));
          if (move) act(id, move);
        }
      expect(s.phase, `the night is stuck waiting for ${stuckOn(s)}`).not.toBe("night");
      checkDawn(before, s);
      expect(JSON.parse(JSON.stringify(s)), "survives being saved").toEqual(s);
    } else if (s.phase === "announce") act(werewolfModule.view(s, "p0").leaderId!, { type: "proceed" });
    else {
      const voter = werewolfModule.view(s, "p0").voteTurn;
      const others = living(s).filter((p) => p.id !== voter);
      if (voter) act(voter, { type: "castVote", targetId: r() < 0.2 ? null : pickOne(r, others).id });
      else act("p0", { type: "startVote" }); // everyone left is silenced
    }
  }
  return s;
}

function stuckOn(s: GameState): string {
  const open = s.night?.steps.flatMap((st) => st.actorIds.filter((id) => !(id in st.subs)).map((id) => `${id} (${st.roleId})`)) ?? [];
  return [...open, ...unackedNightResults(s)].join(", ");
}

describe("random games", () => {
  for (const [deck, { games }] of Object.entries(DECKS))
    it(`always play through to a winner: ${deck}`, () => {
      for (let seed = 1; seed <= games; seed++) {
        try {
          expect(play(deck, seed).winner).not.toBeNull();
        } catch (err) {
          throw new Error(`play(${JSON.stringify(deck)}, ${seed}): ${(err as Error).message}`, { cause: err });
        }
      }
    }, 30_000);
});

describe("junk off the wire", () => {
  const junk = [undefined, null, 7, "", "p1", "nobody", "__proto__", {}, [], ["p1"], true];
  const types = [
    "startNight", "ready", "nightChoice", "witchAction", "nightSkip", "swapAction", "detectAction", "raiseAction", "nightAck",
    "nightIdle", "endNight", "startVote", "castVote", "skipVoter", "resolveVote", "proceed", "say", "nonsense",
  ];

  it("is refused politely in every phase, never a crash", () => {
    const seats: RosterEntry[] = Array.from({ length: 8 }, (_, i) => ({ id: `p${i}`, name: `P${i}`, isHost: i === 0, connected: true }));
    const config: GameConfig = {
      selection: exact({ werewolf: 1, witch: 1, detective: 1, troublemaker: 1, seer: 1, silencer: 1 }),
      revealRoleOnDeath: false, nightSummary: "discreet", peacefulFirstNight: false, chat: true,
    };
    const host = { isHost: true };
    const dealt = werewolfModule.start(seats, config, { seed: 1, code: "FUZZ" });
    const night = werewolfModule.act(dealt, "p0", { type: "startNight" }, host);
    const day = werewolfModule.act(night, "p0", { type: "endNight" }, host);
    const vote = werewolfModule.act(day, "p0", { type: "startVote" }, host);
    expect([dealt, night, day, vote].map((s) => s.phase)).toEqual(["roleReveal", "night", "dayDiscussion", "dayVote"]);
    for (const s of [dealt, night, day, vote])
      for (const { id } of seats)
        for (const x of junk)
          for (const action of [x, ...types.map((type) => ({ type, targetId: x, aId: x, bId: x, heal: x, poisonTargetId: x, voterId: x, text: x }))])
            try {
              const next = werewolfModule.act(s, id, action, host);
              for (const seat of seats) werewolfModule.view(next, seat.id); // still readable
            } catch (err) {
              if (!(err instanceof GameError)) throw new Error(`${s.phase}: ${id} sent ${JSON.stringify(action)}`, { cause: err });
            }
  });

  it("a one-pick move can't use up a power that works another way", () => {
    for (const roleId of ["witch", "detective", "troublemaker"]) {
      let s = werewolfModule.start(
        Array.from({ length: 5 }, (_, i) => ({ id: `p${i}`, name: `P${i}`, isHost: i === 0, connected: true })),
        { selection: exact({ werewolf: 1, [roleId]: 1 }), revealRoleOnDeath: false, nightSummary: "discreet", peacefulFirstNight: false },
        { seed: 1, code: "FUZZ" }
      );
      s = werewolfModule.act(s, "p0", { type: "startNight" }, { isHost: true });
      const actor = s.players.find((p) => p.roleId === roleId)!.id;
      const targetId = s.players.find((p) => p.id !== actor)!.id;
      expect(() => werewolfModule.act(s, actor, { type: "nightChoice", targetId }, { isHost: false })).toThrow(GameError);
      expect(werewolfModule.view(s, actor).nightPrompt).not.toBeNull(); // still theirs to use
    }
  });
});
