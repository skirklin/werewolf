import type { GameState, Player } from "./types.js";
import { canHaunt, currentVoter } from "./engine.js";
import { getRole } from "./roles.js";
import { possibleRoles } from "./setup.js";

/**
 * Pass-the-device seat sequencing (pure). Every living player is prompted each
 * night — actors act, everyone else just passes — so onlookers can't tell who
 * holds a role. If a role that works from the grave (the Ghost) could be in the
 * game, the dead are prompted too, whoever they were, for the same reason. They are too once they can haunt someone. Kept here (not in the React client) so it can be tested.
 */
export type Turn =
  | { kind: "night"; seatId: string; roleId: string }
  | { kind: "nightPass"; seatId: string }
  | { kind: "vote"; seatId: string }
  | { kind: "public" };

export const nightAckKey = (round: number, id: string) => `${round}:${id}`;

/** Everyone who gets the phone tonight, in seat order. */
export function nightSeats(state: GameState): Player[] {
  const deadToo = canHaunt(state) || possibleRoles(state.config, state.players.length).some((id) => getRole(id).night?.whenDead);
  return state.players.filter((p) => p.alive || deadToo);
}

/**
 * Decide whose turn it is to privately hold the device.
 * @param acks `${round}:${playerId}` markers for finished night turns
 */
export function passDeviceTurn(state: GameState | null, acks: ReadonlySet<string>): Turn {
  if (!state) return { kind: "public" };

  if (state.phase === "night" && state.night) {
    // Plain seat order: nobody waits on anyone else's choice (the Witch acts
    // blind), so the order of the pass can't hint at who holds what.
    for (const p of nightSeats(state)) {
      if (acks.has(nightAckKey(state.round, p.id))) continue;
      const step = state.night.steps.find((s) => s.actorIds.includes(p.id));
      if (step && !(p.id in step.subs))
        return { kind: "night", seatId: p.id, roleId: step.roleId };
      return { kind: "nightPass", seatId: p.id };
    }
    return { kind: "public" };
  }

  if (state.phase === "dayVote") {
    // One at a time, in the day's voting order.
    const next = currentVoter(state);
    return next ? { kind: "vote", seatId: next } : { kind: "public" };
  }

  return { kind: "public" };
}
