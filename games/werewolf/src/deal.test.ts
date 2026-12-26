import { describe, it, expect } from "vitest";
import { makeRng } from "@party/core";
import { dealRoles, onlyRoles, recommendedConfig, rolePool } from "./setup.js";
import { getRole, isWolf, poolEligibleRoles } from "./roles.js";
import type { Balance, GameConfig, Player } from "./types.js";

/**
 * Reachability: every role the pool offers must actually turn up in deals, at
 * every table size and balance. A role can sit in the pool and still never be
 * dealt if no balanced deck can afford it, which no one would notice for days.
 */
const DEALS = 150;
const MIN_SHARE = 0.03; // dealt in at least 3% of games
/**
 * Roles known and accepted to be undealable, by balance and table size, as
 * "seer at 6". None at present; anything that goes missing fails the test.
 */
const UNREACHABLE: Partial<Record<Balance, string[]>> = {};

const seats = (n: number): Player[] =>
  Array.from({ length: n }, (_, i) => ({ id: `p${i}`, name: `P${i}`, roleId: null, alive: true, connected: true, isHost: false }));

const setup = (balance: Balance, overrides: Record<string, boolean> = {}): GameConfig => ({
  ...recommendedConfig(0),
  selection: { mode: "pool", overrides, balance },
});

/** The share of games, out of DEALS, in which each role is dealt. */
function shares(config: GameConfig, n: number): Record<string, number> {
  const seen: Record<string, number> = {};
  for (let seed = 1; seed <= DEALS; seed++)
    for (const id of new Set(dealRoles(seats(n), config, makeRng(seed * 7919)).map((p) => p.roleId!)))
      seen[id] = (seen[id] ?? 0) + 1 / DEALS;
  return seen;
}

describe("every role can be dealt", () => {
  for (const balance of ["wolves", "even", "village"] as const) {
    it(`${balance}: each role in the automatic pool turns up, at every table size`, () => {
      const missing: string[] = [];
      for (let n = 5; n <= 16; n++) {
        const config = setup(balance);
        const dealt = shares(config, n);
        for (const id of rolePool(config.selection as Extract<GameConfig["selection"], { mode: "pool" }>, n))
          if ((dealt[id] ?? 0) < MIN_SHARE) missing.push(`${id} at ${n}`);
      }
      expect(missing).toEqual(UNREACHABLE[balance] ?? []);
    });
  }

  it("each role switched on by the host turns up at a 7-player table", () => {
    const missing = poolEligibleRoles()
      .filter((role) => (shares(setup("even", { [role.id]: true }), 7)[role.id] ?? 0) < MIN_SHARE)
      .map((role) => role.id);
    expect(missing).toEqual([]);
  });
});

describe("no deal hands the village the game", () => {
  const decks = (n: number, config: GameConfig) =>
    Array.from({ length: DEALS }, (_, i) => dealRoles(seats(n), config, makeRng(i + 1)).map((p) => p.roleId!));

  it("makes stacked information rare at 9 players, but never rules it out", () => {
    const info = decks(9, setup("even")).map((deck) => deck.filter((id) => getRole(id).info).length);
    const share = (k: number) => info.filter((n) => n >= k).length / info.length;
    expect(share(3)).toBeGreaterThan(0.02); // no cap for players to count claims against
    expect(share(3)).toBeLessThan(0.25);
  });

  it("nearly always deals some way to learn something, but never promises it", () => {
    for (const n of [6, 7, 9]) {
      const none = Array.from({ length: 600 }, (_, i) => dealRoles(seats(n), setup("even"), makeRng(i + 1))).filter(
        (dealt) => !dealt.some((p) => getRole(p.roleId!).info)
      ).length;
      expect(none / 600).toBeLessThan(0.15);
      expect(none).toBeGreaterThan(0);
    }
  });

  it("seldom deals two solo roles together, but can", () => {
    const two = Array.from({ length: 600 }, (_, i) => dealRoles(seats(9), setup("even"), makeRng(i + 1))).filter(
      (dealt) => dealt.filter((p) => getRole(p.roleId!).team === "solo").length >= 2
    ).length;
    expect(two / 600).toBeLessThan(0.15);
    expect(two).toBeGreaterThan(0);
  });

  it("still deals from a pool with no information roles", () => {
    const config = setup("even");
    config.selection = { mode: "pool", overrides: onlyRoles(["doctor", "hunter"]) };
    expect(dealRoles(seats(7), config, makeRng(1))).toHaveLength(7);
  });

  it("always deals at least two real wolves from 9 players, Henchman or not", () => {
    for (let n = 9; n <= 16; n++)
      for (const deck of decks(n, setup("even", { henchman: true }))) expect(deck.filter(isWolf).length).toBeGreaterThanOrEqual(2);
  });
});
