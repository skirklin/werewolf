import { describe, it, expect } from "vitest";
import { onlyRoles } from "./setup.js";
import { castVotes, voteAll, settleVote, settleNight } from "./testutil.js";
import type { GameState, Player, GameConfig } from "./types.js";
import {
  reduce,
  createGame,
  checkWinner,
  living,
  allNightStepsDone,
  allVotesIn,
  validNightTargets,
  MAX_CHAT_TEXT,
  MAX_CHAT_MESSAGES,
} from "./engine.js";
import { projectView, publicPlayers } from "./views.js";
import { toEngineAction } from "./module.js";
import { onWolfTeam } from "./roles.js";
import { maxWolfTeam, recommendedConfig, validateConfig, dealRoles, werewolfRange, deckBalance, dealPreview, possibleRoles, BALANCE_TOLERANCE } from "./setup.js";
import { makeRng } from "@party/core";

const exact = (roleCounts: Record<string, number>): GameConfig => ({
  selection: { mode: "exact", roleCounts },
  revealRoleOnDeath: true,
  nightSummary: "discreet", peacefulFirstNight: false,
});

/** Build a game already in roleReveal with explicit roles (bypasses shuffle). */
function gameWith(roles: string[], config?: Partial<GameConfig>): GameState {
  const players: Player[] = roles.map((roleId, i) => ({
    id: `p${i}`,
    name: `P${i}`,
    roleId,
    alive: true,
    connected: true,
    isHost: i === 0,
  }));
  return {
    ...createGame("TEST", 12345),
    phase: "roleReveal",
    players,
    config: { ...exact({}), ...config },
  };
}

/** Abstain the whole table so the day ends without a lynch. */
function skipDay(s: GameState): GameState {
  let next = reduce(s, { type: "startVote" });
  next = voteAll(next, () => null);
  return settleVote(next);
}

function countRoles(players: Player[]): Record<string, number> {
  return players.reduce<Record<string, number>>((acc, p) => {
    acc[p.roleId!] = (acc[p.roleId!] ?? 0) + 1;
    return acc;
  }, {});
}

describe("role selection", () => {
  it("scales the band of wolf counts with the table, never leaving 7 players with 1 wolf", () => {
    const sel = recommendedConfig(7).selection;
    expect(sel.mode).toBe("pool");
    expect(werewolfRange(sel, 4)).toEqual({ min: 1, max: 1 });
    expect(werewolfRange(sel, 7)).toEqual({ min: 2, max: 2 }); // the exact complaint, fixed
    expect(werewolfRange(sel, 8)).toEqual({ min: 2, max: 2 });
    expect(werewolfRange(sel, 10)).toEqual({ min: 2, max: 3 });
    expect(werewolfRange(sel, 12)).toEqual({ min: 3, max: 4 });
  });

  it("never deals a wolf team one death from winning (strictly under n/2 - 1)", () => {
    expect([5, 6, 7, 8, 9, 10, 12].map(maxWolfTeam)).toEqual([1, 1, 2, 2, 3, 3, 4]);
    expect(validateConfig(exact({ werewolf: 2, henchman: 1 }), 7)).toEqual(
      expect.arrayContaining([expect.objectContaining({ message: expect.stringMatching(/Too many/) })])
    );
    for (let seed = 1; seed <= 30; seed++) {
      const c = countRoles(dealRoles(seats(7), pool(RICH), makeRng(seed)));
      expect((c.werewolf ?? 0) + (c.henchman ?? 0)).toBeLessThanOrEqual(2);
    }
  });

  it("defaults to a peaceful first night", () => {
    expect(recommendedConfig(7).peacefulFirstNight).toBe(true);
  });

  it("never lets wolves start at or past parity", () => {
    for (let n = 3; n <= 20; n++) {
      const { min, max } = werewolfRange(recommendedConfig(n).selection, n);
      expect(min).toBeGreaterThanOrEqual(1);
      expect(max * 2).toBeLessThan(n);
    }
  });

  const seats = (n: number): Player[] =>
    Array.from({ length: n }, (_, i) => ({
      id: `p${i}`, name: `P${i}`, roleId: null, alive: true, connected: true, isHost: false,
    }));
  const pool = (ids: string[], balance?: "wolves" | "even" | "village"): GameConfig => ({
    selection: { mode: "pool", overrides: onlyRoles(ids), balance },
    revealRoleOnDeath: false, nightSummary: "discreet", peacefulFirstNight: false,
  });
  const AUTO: GameConfig = { ...pool([]), selection: { mode: "pool", overrides: {} } };
  const RICH = ["villager", "seer", "auraSeer", "doctor", "hunter", "witch", "detective", "tanner", "henchman"];

  it("pool mode: wolves from the band, specials chosen so the deck lands on its balance", () => {
    for (let seed = 1; seed <= 60; seed++) {
      const config = pool(RICH);
      const deck = dealRoles(seats(9), config, makeRng(seed)).map((p) => p.roleId!);
      const counts = countRoles(dealRoles(seats(9), config, makeRng(seed)));
      expect([2, 3]).toContain(counts.werewolf);
      expect(Math.abs(deckBalance(deck, config))).toBeLessThanOrEqual(BALANCE_TOLERANCE);
      for (const [id, n] of Object.entries(counts)) if (id !== "werewolf" && id !== "villager") expect(n).toBe(1);
    }
  });

  it("balances with specials, not Villagers, when the pool allows", () => {
    // The table that dealt 2 wolves, a Doctor and 4 Villagers: same pool, same size.
    const config = { ...pool(["villager", "seer", "doctor", "witch", "medium", "hunter", "drunk"]), peacefulFirstNight: true };
    for (let seed = 1; seed <= 40; seed++) {
      const c = countRoles(dealRoles(seats(7), config, makeRng(seed)));
      expect(c.villager ?? 0).toBeLessThanOrEqual(1); // a quarter of the table, at most
    }
  });

  it("the balance setting moves the deal toward that side", () => {
    const avg = (b: "wolves" | "even" | "village") => {
      const leaning: GameConfig = { ...AUTO, selection: { mode: "pool", overrides: {}, balance: b } };
      let sum = 0;
      for (let seed = 1; seed <= 40; seed++)
        sum += deckBalance(dealRoles(seats(9), leaning, makeRng(seed)).map((p) => p.roleId!), leaning);
      return sum / 40;
    };
    expect(avg("wolves")).toBeLessThan(avg("even"));
    expect(avg("even")).toBeLessThan(avg("village"));
  });

  it("never repeats a special: without Villagers ticked, Villagers fill what specials can't", () => {
    const config = pool(["seer", "doctor"]);
    const counts = countRoles(dealRoles(seats(7), config, makeRng(7)));
    expect(counts.werewolf).toBe(2);
    expect(counts.seer).toBe(1);
    expect(counts.doctor).toBe(1);
    expect(counts.villager).toBe(3);
    expect(possibleRoles(config, 7)).toContain("villager");
    expect(possibleRoles(pool(["seer", "doctor", "hunter", "witch", "detective"]), 7)).not.toContain("villager");
  });

  describe("with repeats allowed", () => {
    const repeating = (c: GameConfig): GameConfig => ({ ...c, selection: { ...c.selection, repeats: true } as GameConfig["selection"] });

    it("deals some specials twice, never more, keeping the wolf cap and the balance", () => {
      const doubled = new Set<string>();
      for (let n = 5; n <= 16; n++)
        for (let seed = 1; seed <= 40; seed++) {
          const config = repeating(AUTO);
          const deck = dealRoles(seats(n), config, makeRng(seed)).map((p) => p.roleId!);
          expect(deck).toHaveLength(n);
          expect(deck).toContain("werewolf");
          expect(deck.filter(onWolfTeam).length).toBeLessThanOrEqual(maxWolfTeam(n));
          expect(Math.abs(deckBalance(deck, config))).toBeLessThanOrEqual(BALANCE_TOLERANCE);
          for (const [id, c] of Object.entries(countRoles(deck.map((roleId) => ({ roleId }) as Player))))
            if (id !== "werewolf" && id !== "villager") {
              expect(c).toBeLessThanOrEqual(2);
              if (c === 2) doubled.add(id);
            }
        }
      expect(doubled.size).toBeGreaterThan(10);
    });

    it("lists Villagers as possible only if two of everything still can't fill the table", () => {
      expect(possibleRoles(repeating(pool(["seer", "doctor", "hunter"])), 7)).not.toContain("villager");
      expect(possibleRoles(repeating(pool(["seer", "doctor"])), 7)).toContain("villager");
    });

    it("off deals exactly what a setup from before the option did", () => {
      const off: GameConfig = { ...AUTO, selection: { mode: "pool", overrides: {}, repeats: false } };
      for (let seed = 1; seed <= 20; seed++)
        expect(dealRoles(seats(9), off, makeRng(seed))).toEqual(dealRoles(seats(9), AUTO, makeRng(seed)));
    });
  });

  it("pool mode: a pool larger than the table only draws what fits", () => {
    const config = pool(RICH);
    for (let seed = 1; seed <= 20; seed++) {
      const dealt = dealRoles(seats(4), config, makeRng(seed));
      expect(dealt).toHaveLength(4);
      expect(countRoles(dealt).werewolf).toBe(1);
    }
  });

  it("previews what a setup deals as ranges, with its balance", () => {
    const p = dealPreview(AUTO, 9);
    expect(p.werewolves).toEqual({ min: 2, max: 3 });
    expect(p.target).toBe(0);
    expect(p.balance.min).toBeGreaterThanOrEqual(-BALANCE_TOLERANCE);
    expect(p.balance.max).toBeLessThanOrEqual(BALANCE_TOLERANCE);
    const e = dealPreview(exact({ werewolf: 2, seer: 1 }), 6);
    expect(e).toMatchObject({ werewolves: { min: 2, max: 2 }, villagers: { min: 3, max: 3 }, target: null });
    expect(e.balance.min).toBe(-12 + 6 + 3 + 2); // two wolves, a Seer, three Villagers, roles revealed on death
  });

  it("exact mode: deals configured counts, villagers fill, deterministic", () => {
    const players: Player[] = Array.from({ length: 6 }, (_, i) => ({
      id: `p${i}`, name: `P${i}`, roleId: null, alive: true, connected: true, isHost: false,
    }));
    const config = exact({ werewolf: 2, seer: 1 });
    const a = dealRoles(players, config, makeRng(42));
    const b = dealRoles(players, config, makeRng(42));
    expect(a.map((p) => p.roleId)).toEqual(b.map((p) => p.roleId));
    expect(countRoles(a)).toEqual({ werewolf: 2, seer: 1, villager: 3 });
  });

  it("the dealer picks the wolf count from the band, by points, and it varies", () => {
    const seen = new Set<number>();
    for (let seed = 1; seed <= 60; seed++) seen.add(countRoles(dealRoles(seats(10), AUTO, makeRng(seed))).werewolf ?? 0);
    expect([...seen].sort()).toEqual([1, 2, 3]); // 1 when a Henchman or Poisoner takes a wolf seat
  });

  it("picks among acceptable deals at random, rather than always the same one", () => {
    const decks = new Set<string>();
    for (let seed = 1; seed <= 30; seed++)
      decks.add(dealRoles(seats(10), AUTO, makeRng(seed)).map((p) => p.roleId).sort().join(","));
    expect(decks.size).toBeGreaterThan(5);
  });

  it("never tells the table how many wolves there are", () => {
    const s = gameWith(["werewolf", "werewolf", "villager", "villager", "villager", "villager", "villager", "villager"]);
    expect(JSON.stringify(projectView(s, "p2"))).not.toMatch(/wolfCount/);
  });

  it("adds roles automatically as the table grows, unless the host says always or never", () => {
    const auto = { ...pool([]), selection: { mode: "pool" as const, overrides: {} } };
    expect(possibleRoles(auto, 7)).not.toContain("infector"); // automatic from 11
    expect(possibleRoles(auto, 11)).toContain("infector");
    const always = { ...auto, selection: { mode: "pool" as const, overrides: { infector: true } } };
    expect(possibleRoles(always, 7)).toContain("infector");
    const never = { ...auto, selection: { mode: "pool" as const, overrides: { seer: false } } };
    expect(possibleRoles(never, 7)).not.toContain("seer");
    for (let seed = 1; seed <= 30; seed++) expect(countRoles(dealRoles(seats(7), auto, makeRng(seed))).infector ?? 0).toBe(0);
  });



  it("never previews negative counts (e.g. before any players are added)", () => {
    const c = dealPreview(recommendedConfig(0), 0);
    expect(c.specials.min).toBeGreaterThanOrEqual(0);
    expect(c.villagers.min).toBeGreaterThanOrEqual(0);
  });

  it("flags impossible configs", () => {
    expect(validateConfig(exact({ werewolf: 0 }), 5))
      .toEqual(expect.arrayContaining([{ message: "Need at least 1 werewolf." }]));
    expect(validateConfig(exact({ werewolf: 3 }), 5).length).toBeGreaterThan(0);
    expect(validateConfig(exact({ werewolf: 1, seer: 1 }), 6)).toEqual([]);
    expect(validateConfig(recommendedConfig(7), 7)).toEqual([]);
  });

  it("fills with Villagers only when the pool runs out of specials", () => {
    const c = countRoles(dealRoles(seats(8), pool(["seer", "doctor"]), makeRng(1)));
    expect(c.seer).toBe(1);
    expect(c.doctor).toBe(1);
    expect((c.villager ?? 0) + (c.werewolf ?? 0)).toBe(6);
    const rich = countRoles(dealRoles(seats(8), pool(RICH), makeRng(1)));
    expect(rich.villager ?? 0).toBe(0);
  });

});

describe("night resolution", () => {
  it("werewolves kill their target", () => {
    let s = gameWith(["werewolf", "villager", "villager"]);
    s = reduce(s, { type: "startNight" });
    s = reduce(s, { type: "nightChoice", actorId: "p0", targetId: "p1" });
    expect(allNightStepsDone(s)).toBe(true);
    s = settleNight(s);
    expect(living(s).find((p) => p.id === "p1")).toBeUndefined();
  });

  it("doctor protection cancels the kill", () => {
    let s = gameWith(["werewolf", "doctor", "villager", "villager"]);
    s = reduce(s, { type: "startNight" });
    s = reduce(s, { type: "nightChoice", actorId: "p0", targetId: "p2" }); // wolf targets p2
    s = reduce(s, { type: "nightChoice", actorId: "p1", targetId: "p2" }); // doctor saves p2
    s = settleNight(s);
    expect(living(s).some((p) => p.id === "p2")).toBe(true);
    expect(s.log.some((e) => e.type === "saved")).toBe(true);
  });

  it("seer learns werewolf status and only the seer sees it", () => {
    let s = gameWith(["werewolf", "seer", "villager", "villager"]);
    s = reduce(s, { type: "startNight" });
    s = reduce(s, { type: "nightChoice", actorId: "p1", targetId: "p0" }); // seer inspects wolf
    const seerView = projectView(s, "p1");
    expect(seerView.myInspects.at(-1)).toMatchObject({ targetId: "p0", reveal: "werewolf" });
    const otherView = projectView(s, "p2");
    expect(otherView.myInspects).toHaveLength(0);
  });

  it("wolves cannot target their own pack", () => {
    let s = gameWith(["werewolf", "werewolf", "villager", "villager"]);
    s = reduce(s, { type: "startNight" });
    expect(() =>
      reduce(s, { type: "nightChoice", actorId: "p0", targetId: "p1" })
    ).toThrow();
  });
});

describe("day vote", () => {
  it("lynches the plurality target", () => {
    let s = gameWith(["werewolf", "villager", "villager", "villager"]);
    s = reduce(s, { type: "startNight" });
    s = reduce(s, { type: "nightChoice", actorId: "p0", targetId: "p1" });
    s = settleNight(s);
    expect(s.phase).toBe("dayDiscussion");
    s = reduce(s, { type: "startVote" });
    // p2, p3 vote out the wolf p0; p0 votes p2
    s = castVotes(s, { "p0": "p2", "p2": "p0", "p3": "p0" });
    expect(allVotesIn(s)).toBe(true);
    s = settleVote(s);
    expect(s.phase).toBe("gameOver");
    expect(s.winner).toBe("village");
  });

  it("a tie lynches no one", () => {
    let s = gameWith(["werewolf", "villager", "villager", "villager"]);
    s = reduce(s, { type: "startNight" });
    s = reduce(s, { type: "nightChoice", actorId: "p0", targetId: "p1" });
    s = settleNight(s);
    s = reduce(s, { type: "startVote" });
    s = castVotes(s, { "p0": "p2", "p2": "p0", "p3": null });  // skip -> 1v1 tie
    s = settleVote(s);
    expect(s.log.some((e) => e.type === "voteTie")).toBe(true);
    expect(living(s)).toHaveLength(3);
    expect(s.phase).toBe("night"); // continues to next night
    expect(s.round).toBe(2);
  });
});

describe("win conditions", () => {
  it("werewolves win at parity", () => {
    const s = gameWith(["werewolf", "villager"]);
    expect(checkWinner(s)).toBe("werewolf"); // 1 wolf, 1 villager -> parity
  });

  it("village wins with no wolves left", () => {
    let s = gameWith(["werewolf", "villager", "villager"]);
    s = { ...s, players: s.players.map((p) => (p.id === "p0" ? { ...p, alive: false } : p)) };
    expect(checkWinner(s)).toBe("village");
  });

  it("game undecided mid-game", () => {
    const s = gameWith(["werewolf", "villager", "villager", "villager"]);
    expect(checkWinner(s)).toBeNull();
  });
});

describe("night edge cases", () => {
  it("multiple werewolves agreeing kill that target", () => {
    let s = gameWith(["werewolf", "werewolf", "villager", "villager", "villager"]);
    s = reduce(s, { type: "startNight" });
    s = reduce(s, { type: "nightChoice", actorId: "p0", targetId: "p2" });
    s = reduce(s, { type: "nightChoice", actorId: "p1", targetId: "p2" });
    s = settleNight(s);
    expect(living(s).some((p) => p.id === "p2")).toBe(false);
  });

  it("split werewolf votes still kill exactly one player (seeded tiebreak)", () => {
    let s = gameWith(["werewolf", "werewolf", "villager", "villager", "villager"]);
    s = reduce(s, { type: "startNight" });
    s = reduce(s, { type: "nightChoice", actorId: "p0", targetId: "p2" });
    s = reduce(s, { type: "nightChoice", actorId: "p1", targetId: "p3" });
    s = settleNight(s);
    const deaths = s.players.filter((p) => !p.alive);
    expect(deaths).toHaveLength(1);
    expect(["p2", "p3"]).toContain(deaths[0].id);
  });

  it("doctor may protect themselves", () => {
    let s = gameWith(["werewolf", "doctor", "villager", "villager"]);
    s = reduce(s, { type: "startNight" });
    s = reduce(s, { type: "nightChoice", actorId: "p0", targetId: "p1" }); // wolf targets doctor
    s = reduce(s, { type: "nightChoice", actorId: "p1", targetId: "p1" }); // doctor self-protects
    s = settleNight(s);
    expect(living(s).some((p) => p.id === "p1")).toBe(true);
  });

  it("the Seer learns a target's exact role", () => {
    let s = gameWith(["werewolf", "seer", "doctor", "villager"]);
    s = reduce(s, { type: "startNight" });
    s = reduce(s, { type: "nightChoice", actorId: "p1", targetId: "p2" }); // seer -> doctor
    expect(projectView(s, "p1").myInspects.at(-1)!.reveal).toBe("doctor");
  });

  it("the Aura Seer learns only werewolf-or-not (one inspect per night)", () => {
    const inspect = (targetId: string) => {
      let s = gameWith(["werewolf", "auraSeer", "doctor", "villager"]);
      s = reduce(s, { type: "startNight" });
      s = reduce(s, { type: "nightChoice", actorId: "p1", targetId });
      return projectView(s, "p1").myInspects.at(-1)!.reveal;
    };
    expect(inspect("p0")).toBe("werewolf"); // the wolf
    expect(inspect("p2")).toBe("not-werewolf"); // the doctor — not "doctor"
  });

  it("a role may only act once per night (the step locks when done)", () => {
    let s = gameWith(["werewolf", "seer", "villager", "villager"]);
    s = reduce(s, { type: "startNight" });
    s = reduce(s, { type: "nightChoice", actorId: "p1", targetId: "p0" });
    expect(() => reduce(s, { type: "nightChoice", actorId: "p1", targetId: "p2" })).toThrow();
  });

  it("a Seer and an Aura Seer act as independent, differently-revealing steps", () => {
    let s = gameWith(["werewolf", "seer", "auraSeer", "villager", "villager"]);
    s = reduce(s, { type: "startNight" });
    s = reduce(s, { type: "nightChoice", actorId: "p1", targetId: "p3" }); // seer -> villager
    s = reduce(s, { type: "nightChoice", actorId: "p2", targetId: "p3" }); // aura -> same villager
    expect(projectView(s, "p1").myInspects.at(-1)!.reveal).toBe("villager");
    expect(projectView(s, "p2").myInspects.at(-1)!.reveal).toBe("not-werewolf");
    expect(projectView(s, "p1").myInspects).toHaveLength(1); // can't see the other's vision
  });
});

describe("reading role cards", () => {
  it("night falls once every player says they've read their card", () => {
    let s = gameWith(["werewolf", "villager", "villager"]);
    s = reduce(s, { type: "ready", actorId: "p0" });
    s = reduce(s, { type: "ready", actorId: "p0" }); // twice is still once
    s = reduce(s, { type: "ready", actorId: "p1" });
    expect(s.phase).toBe("roleReveal");
    expect(projectView(s, "p2").ready).toEqual(["p0", "p1"]);
    s = reduce(s, { type: "ready", actorId: "p2" });
    expect(s.phase).toBe("night");
    expect(projectView(s, "p2").ready).toEqual([]);
  });

  it("the host can still start without someone who's gone quiet", () => {
    let s = gameWith(["werewolf", "villager", "villager"]);
    s = reduce(s, { type: "ready", actorId: "p0" });
    s = reduce(s, { type: "startNight" });
    expect(s.phase).toBe("night");
    expect(() => reduce(s, { type: "ready", actorId: "p1" })).toThrow();
  });
});

describe("illegal moves are rejected", () => {
  it("cannot act at night out of phase", () => {
    const s = gameWith(["werewolf", "villager", "villager"]); // still roleReveal
    expect(() => reduce(s, { type: "nightChoice", actorId: "p0", targetId: "p1" })).toThrow();
  });

  it("dead players cannot vote", () => {
    let s = gameWith(["werewolf", "villager", "villager", "villager"]);
    s = reduce(s, { type: "startNight" });
    s = reduce(s, { type: "nightChoice", actorId: "p0", targetId: "p1" });
    s = settleNight(s);
    s = reduce(s, { type: "startVote" });
    expect(() => reduce(s, { type: "castVote", voterId: "p1", targetId: "p0" })).toThrow();
  });

  it("cannot vote for yourself", () => {
    let s = gameWith(["werewolf", "villager", "villager", "villager"]);
    s = reduce(s, { type: "startNight" });
    s = reduce(s, { type: "nightChoice", actorId: "p0", targetId: "p1" });
    s = settleNight(s);
    s = reduce(s, { type: "startVote" });
    expect(() => reduce(s, { type: "castVote", voterId: "p2", targetId: "p2" })).toThrow();
  });

  it("cannot vote for a dead player", () => {
    let s = gameWith(["werewolf", "villager", "villager", "villager"]);
    s = reduce(s, { type: "startNight" });
    s = reduce(s, { type: "nightChoice", actorId: "p0", targetId: "p1" });
    s = settleNight(s);
    s = reduce(s, { type: "startVote" });
    expect(() => reduce(s, { type: "castVote", voterId: "p2", targetId: "p1" })).toThrow();
  });
});

describe("multi-round games", () => {
  it("werewolves grind down the village across rounds", () => {
    // 2 wolves, 4 villagers. Wolves eat one each night; town misfires.
    let s = gameWith(["werewolf", "werewolf", "villager", "villager", "villager", "villager"]);
    const wolfKill = (target: string) => {
      s = reduce(s, { type: "startNight" });
      s = reduce(s, { type: "nightChoice", actorId: "p0", targetId: target });
      s = reduce(s, { type: "nightChoice", actorId: "p1", targetId: target });
      s = settleNight(s);
    };
    wolfKill("p2");
    expect(s.phase).toBe("dayDiscussion");
    // Town abstains (no lynch).
    s = reduce(s, { type: "startVote" });
    s = voteAll(s, () => null);
    s = settleVote(s);
    expect(s.phase).toBe("night"); // continues
    // Second kill reaches parity -> wolves win.
    s = reduce(s, { type: "nightChoice", actorId: "p0", targetId: "p3" });
    s = reduce(s, { type: "nightChoice", actorId: "p1", targetId: "p3" });
    s = settleNight(s);
    expect(s.phase).toBe("gameOver");
    expect(s.winner).toBe("werewolf");
  });

  it("a whole game is deterministic given the same seed", () => {
    const play = (seed: number) => {
      let s: GameState = {
        ...createGame("SEED", seed),
        phase: "roleReveal",
        players: ["werewolf", "villager", "villager", "villager"].map((roleId, i) => ({
          id: `p${i}`, name: `P${i}`, roleId, alive: true, connected: true, isHost: i === 0,
        })),
        config: exact({}),
      };
      s = reduce(s, { type: "startNight" });
      // Wolf splits nothing (single wolf); vote ties deterministically.
      s = reduce(s, { type: "nightChoice", actorId: "p0", targetId: "p1" });
      s = settleNight(s);
      return s.players.filter((p) => !p.alive).map((p) => p.id);
    };
    expect(play(777)).toEqual(play(777));
  });
});

describe("view redaction", () => {
  it("hides other players' roles from a villager", () => {
    const s = gameWith(["werewolf", "villager", "seer"]);
    const v = projectView(s, "p1");
    expect(v.you.roleId).toBe("villager");
    expect(v.players.find((p) => p.id === "p0")!.roleId).toBeNull(); // wolf hidden
    expect(v.players.find((p) => p.id === "p2")!.roleId).toBeNull(); // seer hidden
    expect(v.packmates).toEqual([]);
  });

  it("shows werewolves their packmates", () => {
    const s = gameWith(["werewolf", "werewolf", "villager"]);
    const v = projectView(s, "p0");
    expect(v.packmates).toEqual(["p1"]);
    expect(v.players.find((p) => p.id === "p1")!.roleId).toBe("werewolf");
  });

  it("reveals a dead player's role only when configured", () => {
    const dead = (revealRoleOnDeath: boolean) => {
      let s = gameWith(["werewolf", "seer", "villager", "villager"], {
        selection: { mode: "exact", roleCounts: {} },
        revealRoleOnDeath,
      });
      s = reduce(s, { type: "startNight" });
      s = reduce(s, { type: "nightChoice", actorId: "p0", targetId: "p1" }); // kill seer
      s = settleNight(s);
      return projectView(s, "p2").players.find((p) => p.id === "p1")!.roleId;
    };
    expect(dead(true)).toBe("seer");
    expect(dead(false)).toBeNull();
  });

  it("publicPlayers never reveals a living role, even a wolf's pack", () => {
    const s = gameWith(["werewolf", "werewolf", "seer", "villager"]);
    const pub = publicPlayers(s);
    expect(pub.every((p) => p.roleId === null)).toBe(true); // all alive, nothing revealed
  });

  it("publicPlayers reveals everyone at game over", () => {
    let s = gameWith(["werewolf", "villager"]);
    s = { ...s, phase: "gameOver", winner: "werewolf" };
    expect(publicPlayers(s).every((p) => p.roleId !== null)).toBe(true);
  });

  it("a protected kill leaks nothing in discreet mode, but is shown in detailed", () => {
    const play = (nightSummary: "discreet" | "detailed") => {
      let s = gameWith(["werewolf", "doctor", "villager", "villager"], {
        selection: { mode: "exact", roleCounts: {} },
        nightSummary,
      });
      s = reduce(s, { type: "startNight" });
      s = reduce(s, { type: "nightChoice", actorId: "p0", targetId: "p2" }); // wolf targets p2
      s = reduce(s, { type: "nightChoice", actorId: "p1", targetId: "p2" }); // doctor saves p2
      s = settleNight(s);
      return projectView(s, "p3"); // a plain villager's view
    };
    const discreet = play("discreet");
    // No "saved" entry reaches the client, and no player id points at the target.
    expect(discreet.log.some((e) => e.type === "saved")).toBe(false);
    expect(JSON.stringify(discreet.log)).not.toContain("p2");
    const detailed = play("detailed");
    expect(detailed.log.some((e) => e.type === "saved")).toBe(true);
  });
});

describe("peaceful first night", () => {
  it("is off by default — night 1 is lethal", () => {
    const s = reduce(gameWith(["werewolf", "villager", "villager", "villager"]), { type: "startNight" });
    expect(s.night!.steps.some((st) => st.kind === "kill")).toBe(true);
  });

  it("gives the wolves no hunt on night 1, then hunts as normal on night 2", () => {
    let s = gameWith(["werewolf", "villager", "villager", "villager"], { peacefulFirstNight: true });
    s = reduce(s, { type: "startNight" });
    expect(s.night!.steps.some((st) => st.kind === "kill")).toBe(false);
    expect(allNightStepsDone(s)).toBe(true); // nothing to wait on
    s = settleNight(s);
    expect(living(s)).toHaveLength(4);
    expect(s.log.some((e) => e.type === "noDeath" && e.round === 1)).toBe(true);

    s = skipDay(s);
    expect(s.phase).toBe("night");
    expect(s.round).toBe(2);
    expect(s.night!.steps.some((st) => st.kind === "kill")).toBe(true);
    s = reduce(s, { type: "nightChoice", actorId: "p0", targetId: "p1" });
    s = settleNight(s);
    expect(living(s)).toHaveLength(3);
  });

  it("leaves the other night roles awake on the peaceful night", () => {
    let s = gameWith(["werewolf", "seer", "villager", "villager"], { peacefulFirstNight: true });
    s = reduce(s, { type: "startNight" });
    s = reduce(s, { type: "nightChoice", actorId: "p1", targetId: "p0" });
    expect(projectView(s, "p1").myInspects.at(-1)).toMatchObject({ targetId: "p0", reveal: "werewolf" });
  });
});

describe("doctor cooldown", () => {
  it("can't shield the same patient two nights running, but can the night after", () => {
    let s = gameWith(["werewolf", "doctor", "villager", "villager", "villager"]);
    s = reduce(s, { type: "startNight" });
    s = reduce(s, { type: "nightChoice", actorId: "p0", targetId: "p2" });
    s = reduce(s, { type: "nightChoice", actorId: "p1", targetId: "p2" }); // doctor shields p2
    s = settleNight(s);
    expect(living(s)).toHaveLength(5);

    s = skipDay(s);
    expect(s.round).toBe(2);
    expect(validNightTargets(s, "p1").map((p) => p.id)).not.toContain("p2");
    expect(() => reduce(s, { type: "nightChoice", actorId: "p1", targetId: "p2" })).toThrow();
    s = reduce(s, { type: "nightChoice", actorId: "p1", targetId: "p3" }); // someone else is fine
    s = reduce(s, { type: "nightChoice", actorId: "p0", targetId: "p4" });
    s = settleNight(s);

    s = skipDay(s);
    expect(s.round).toBe(3);
    expect(validNightTargets(s, "p1").map((p) => p.id)).toContain("p2"); // free again
    expect(validNightTargets(s, "p1").map((p) => p.id)).not.toContain("p3");
  });

  it("a doctor who sat a night out is unrestricted the next one", () => {
    let s = gameWith(["werewolf", "doctor", "villager", "villager", "villager"]);
    s = reduce(s, { type: "startNight" });
    s = reduce(s, { type: "nightChoice", actorId: "p1", targetId: "p2" });
    s = reduce(s, { type: "nightChoice", actorId: "p0", targetId: "p3" });
    s = settleNight(s);
    s = skipDay(s);
    // Night 2: the doctor is AFK and the host forces the night to end.
    s = reduce(s, { type: "nightChoice", actorId: "p0", targetId: "p4" });
    s = settleNight(s);
    s = skipDay(s);
    expect(validNightTargets(s, "p1").map((p) => p.id)).toContain("p2");
  });

  it("would rather allow a repeat than leave a protector with nobody to pick", () => {
    const s: GameState = {
      ...gameWith(["doctor", "villager"]),
      players: gameWith(["doctor", "villager"]).players.map((p) =>
        p.id === "p1" ? { ...p, alive: false } : p
      ),
      lastTarget: { p0: "p0" },
    };
    expect(validNightTargets(s, "p0").map((p) => p.id)).toEqual(["p0"]);
  });
});

describe("rematch", () => {
  /** Play a 4-player game through to a village win. */
  function finishedGame(config?: Partial<GameConfig>): GameState {
    let s = gameWith(["werewolf", "villager", "villager", "villager"], config);
    s = reduce(s, { type: "startNight" });
    s = reduce(s, { type: "nightChoice", actorId: "p0", targetId: "p1" });
    s = settleNight(s);
    s = reduce(s, { type: "startVote" });
    s = castVotes(s, { "p0": "p2", "p2": "p0", "p3": "p0" });
    s = settleVote(s);
    expect(s.phase).toBe("gameOver");
    return s;
  }

  it("keeps the room, its players and its setup, but deals a fresh game", () => {
    const done = finishedGame({ nightSummary: "detailed" });
    const s = reduce(done, { type: "playAgain" });
    expect(s.phase).toBe("lobby");
    expect(s.code).toBe(done.code);
    expect(s.config).toEqual(done.config); // no re-toggling the role setup
    expect(s.players.map((p) => p.id)).toEqual(["p0", "p1", "p2", "p3"]);
    expect(s.players.every((p) => p.alive && p.roleId === null)).toBe(true);
    expect(s.players.filter((p) => p.isHost)).toHaveLength(1);
    expect(s.seed).not.toBe(done.seed); // a different deal next time
    expect(s.log).toEqual([]);
    expect(s.winner).toBeNull();
    expect(s.night).toBeNull();
  });

  it("leaves behind players whose device is gone, and hands on the crown", () => {
    const done = finishedGame();
    const s = reduce(
      { ...done, players: done.players.map((p) => (p.id === "p0" ? { ...p, connected: false } : p)) },
      { type: "playAgain" }
    );
    expect(s.players.map((p) => p.id)).toEqual(["p1", "p2", "p3"]);
    expect(s.players.filter((p) => p.isHost)).toHaveLength(1);
    expect(s.players[0].isHost).toBe(true);
  });

  it("refuses to restart a game that is still running", () => {
    expect(() => reduce(gameWith(["werewolf", "villager", "villager"]), { type: "playAgain" })).toThrow();
  });
});

describe("redeal", () => {
  /** A pooled game for 8, freshly dealt. */
  function dealt(): GameState {
    const players: Player[] = Array.from({ length: 8 }, (_, i) => ({
      id: `p${i}`, name: `P${i}`, roleId: null, alive: true, connected: true, isHost: i === 0,
    }));
    return reduce({ ...createGame("TEST", 7), players }, { type: "startGame", config: recommendedConfig(8) });
  }
  const deck = (s: GameState) => s.players.map((p) => p.roleId!).sort().join();

  it("starts over with a whole new draw, back at the role cards", () => {
    let s = reduce(dealt(), { type: "ready", actorId: "p1" });
    const decks = new Set([deck(s)]);
    for (let i = 0; i < 8; i++) {
      s = reduce(s, { type: "redeal" });
      decks.add(deck(s));
      expect(s.phase).toBe("roleReveal");
      expect(s.ready).toEqual([]);
    }
    expect(decks.size).toBeGreaterThan(2); // different roles, not just a reshuffle
    expect(s.redeals).toBe(8);
    expect(projectView(s, "p3").redeals).toBe(8);
  });

  it("works at any point in the game, and brings everyone back", () => {
    let s = settleNight(reduce(gameWith(["werewolf", "seer", "villager", "villager", "villager"]), { type: "startNight" }));
    s = settleVote(voteAll(reduce(s, { type: "startVote" }), (v) => (v === "p2" ? "p3" : "p2")));
    expect(s.players.some((p) => !p.alive)).toBe(true);
    s = reduce(s, { type: "redeal" });
    expect(s.phase).toBe("roleReveal");
    expect(s.round).toBe(0);
    expect(s.players.every((p) => p.alive)).toBe(true);
    expect(s.log).toEqual([{ type: "gameStart", round: 0 }]);
  });

  it("is the host's call", () => {
    expect(() => toEngineAction("p1", { type: "redeal" }, false)).toThrow("Only the host");
  });
});

describe("the town square", () => {
  /** A game sitting in day discussion, with p1 already eaten. */
  function daytime(): GameState {
    let s = gameWith(["werewolf", "villager", "villager", "villager"]);
    s = reduce(s, { type: "startNight" });
    s = reduce(s, { type: "nightChoice", actorId: "p0", targetId: "p1" });
    return settleNight(s);
  }

  it("carries what was said to everyone, tagged with the round", () => {
    let s = daytime();
    s = reduce(s, { type: "say", speakerId: "p2", text: "p0 has been very quiet." });
    expect(s.chat).toEqual([{ round: 1, playerId: "p2", text: "p0 has been very quiet." }]);
    // Public: every seat sees it, including the wolf who was accused.
    for (const id of ["p0", "p2", "p3"])
      expect(projectView(s, id).chat.at(-1)!.text).toBe("p0 has been very quiet.");
  });

  it("keeps the dead and the night quiet", () => {
    const day = daytime();
    expect(() => reduce(day, { type: "say", speakerId: "p1", text: "I was framed!" })).toThrow(
      /dead/i
    );
    const night = reduce(gameWith(["werewolf", "villager", "villager"]), { type: "startNight" });
    expect(() => reduce(night, { type: "say", speakerId: "p1", text: "psst" })).toThrow(/day/i);
  });

  it("still lets the town argue while the vote is open", () => {
    let s = reduce(daytime(), { type: "startVote" });
    s = reduce(s, { type: "say", speakerId: "p2", text: "Last chance to change your mind." });
    expect(s.chat).toHaveLength(1);
  });

  it("tidies up what it stores, and stops listening eventually", () => {
    let s = daytime();
    s = reduce(s, { type: "say", speakerId: "p2", text: `  spaced out  ` });
    expect(s.chat[0].text).toBe("spaced out");
    expect(() => reduce(s, { type: "say", speakerId: "p2", text: "   " })).toThrow(/say something/i);

    s = reduce(s, { type: "say", speakerId: "p2", text: "x".repeat(MAX_CHAT_TEXT + 50) });
    expect(s.chat[1].text).toHaveLength(MAX_CHAT_TEXT);

    const flooded = { ...s, chat: Array(MAX_CHAT_MESSAGES).fill(s.chat[0]) };
    expect(() => reduce(flooded, { type: "say", speakerId: "p2", text: "one more" })).toThrow(
      /hoarse/i
    );
  });

  it("starts every game with an empty room", () => {
    expect(createGame("TEST", 1).chat).toEqual([]);
    const rematch = reduce(
      { ...gameWith(["werewolf", "villager", "villager"]), phase: "gameOver", winner: "village", chat: [{ round: 1, playerId: "p0", text: "gg" }] },
      { type: "playAgain" }
    );
    expect(rematch.chat).toEqual([]);
  });
});


describe("opening the vote and moving on", () => {
  /** Day 1 discussion, with p1 eaten in the night. */
  function daytime(): GameState {
    let s = gameWith(["werewolf", "villager", "villager", "villager", "villager"]);
    s = reduce(s, { type: "startNight" });
    s = reduce(s, { type: "nightChoice", actorId: "p0", targetId: "p1" });
    return settleNight(s);
  }

  it("lets whoever votes first open the vote by voting — nobody has to call it", () => {
    const s = daytime();
    expect(s.phase).toBe("dayDiscussion");
    const view = projectView(s, "p2");
    const first = view.voteTurn!;
    expect(first).toBe(view.voteOrder[0]);
    const other = view.voteOrder.find((id) => id !== first)!;
    expect(() => reduce(s, { type: "castVote", voterId: other, targetId: null })).toThrow(/voting/i);
    const opened = reduce(s, { type: "castVote", voterId: first, targetId: null });
    expect(opened.phase).toBe("dayVote");
    expect(opened.votes).toEqual({ [first]: null });
    expect(opened.voteOrder).toEqual(view.voteOrder);
  });

  it("hands the host's 'move on' to the first living player once the host is dead", () => {
    // The wolves eat the host (p0 is a villager here; p1 the wolf).
    let s = gameWith(["villager", "werewolf", "villager", "villager", "villager"]);
    s = reduce(s, { type: "startNight" });
    s = reduce(s, { type: "nightChoice", actorId: "p1", targetId: "p0" });
    s = reduce(s, { type: "endNight" });
    expect(s.phase).toBe("announce");
    expect(projectView(s, "p2").leaderId).toBe("p1");
    expect(() => toEngineAction("p2", { type: "proceed" }, false, false)).toThrow("Only the host");
    expect(toEngineAction("p1", { type: "proceed" }, false, true)).toEqual({ type: "proceed" });
    expect(toEngineAction("p0", { type: "proceed" }, true, false)).toEqual({ type: "proceed" });
  });

  it("starts with the chat off", () => {
    expect(recommendedConfig(6).chat).toBe(false);
  });
});
