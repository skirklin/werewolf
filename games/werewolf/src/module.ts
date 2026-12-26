import { GameError, type GameModule, type RosterEntry } from "@party/core";
import type { GameConfig, GameState, Player } from "./types.js";
import type { PlayerView } from "./views.js";
import type { WerewolfAction } from "./protocol.js";
import { createGame, reduce, nightReadyToEnd, wakeTown, allVotesIn, leaderId, type Action } from "./engine.js";
import { validateConfig } from "./setup.js";
import { projectView, turnKey } from "./views.js";
import { toGameRecord, type GameRecord } from "./record.js";

/**
 * Werewolf as a platform game. The engine predates the platform and still
 * carries its own lobby (pass-the-device uses it); online, the platform runs
 * the lobby and this adapter starts the engine straight at the deal.
 */
export const werewolfModule: GameModule<GameConfig, GameState, PlayerView> & {
  record(state: GameState): GameRecord | null;
} = {
  id: "werewolf",
  name: "Werewolf",
  minPlayers: 3,
  maxPlayers: 30,
  // Bump when GameState changes shape (see GameModule.stateVersion).
  // 4: announcements (dawn + vote), Hunter's nightly mark, lastTarget, no shot phase
  stateVersion: 4,

  parseConfig(raw, players) {
    let problems;
    try {
      problems = validateConfig(raw as GameConfig, players);
    } catch {
      // A malformed config, or a role this server doesn't know.
      throw new GameError("That setup doesn't work with this version of the game.");
    }
    if (problems.length) throw new GameError(problems[0].message);
    return raw as GameConfig;
  },

  start(seats, config, { seed, code }) {
    const players: Player[] = seats.map((s) => ({
      id: s.id,
      name: s.name,
      roleId: null,
      alive: true,
      connected: s.connected,
      isHost: s.isHost,
    }));
    return reduce({ ...createGame(code, seed), players }, { type: "startGame", config });
  },

  act(state, seatId, raw, { isHost }) {
    const action = toEngineAction(seatId, raw as WerewolfAction, isHost, seatId === leaderId(state));
    // The host's "end the night now" opens the day the same way as a night that finishes by itself.
    let next = action.type === "endNight" ? wakeTown(state) : reduce(state, action);
    // Auto-resolve phases so play flows without manual prompting.
    // The night waits for every actor to act AND to dismiss any private result,
    // so a Seer's vision can't be swept away by dawn before it's been read.
    if (next.phase === "night" && next.night && nightReadyToEnd(next)) next = wakeTown(next);
    if (next.phase === "dayVote" && allVotesIn(next)) next = reduce(next, { type: "resolveVote" });
    return next;
  },

  view: (state, seatId) => projectView(state, seatId),

  // The same words for everyone at night: a lock screen is easy to read over a shoulder.
  nudge(state, seatId) {
    const view = projectView(state, seatId);
    const key = turnKey(view);
    if (!key) return null;
    if (view.phase === "night") return { key, title: "🌙 Night falls", body: "Open the game and take your turn." };
    return view.phase === "dayVote"
      ? { key, title: "🗳️ Your turn to vote", body: "The town is waiting on you." }
      : { key, title: "☀️ You vote first today", body: "Cast your vote when the talking's done." };
  },

  isOver: (state) => state.phase === "gameOver",

  roster(state, roster: readonly RosterEntry[]) {
    const byId = new Map(roster.map((r) => [r.id, r]));
    return {
      ...state,
      players: state.players.map((p) => {
        const r = byId.get(p.id);
        return r ? { ...p, connected: r.connected, isHost: r.isHost } : p;
      }),
    };
  },

  record: (state) => toGameRecord(state, "online"),
};

/** Translate a move off the wire into an engine action, checking who may make it. */
export function toEngineAction(actorId: string, msg: WerewolfAction, isHost: boolean, isLeader = isHost): Action {
  const hostOnly = () => {
    if (!isHost) throw new GameError("Only the host can do that.");
  };
  switch (msg?.type) {
    case "startNight":
      hostOnly();
      return { type: "startNight" };
    case "ready":
      return { type: "ready", actorId };
    case "nightChoice":
      return { type: "nightChoice", actorId, targetId: msg.targetId };
    case "witchAction":
      // Missing means "no": a client that leaves a potion out isn't asking for it.
      return { type: "witchAction", actorId, heal: msg.heal === true, poisonTargetId: msg.poisonTargetId ?? null };
    case "nightSkip":
      return { type: "nightSkip", actorId };
    case "swapAction":
      return { type: "swapAction", actorId, aId: msg.aId, bId: msg.bId };
    case "detectAction":
      return { type: "detectAction", actorId, aId: msg.aId, bId: msg.bId };
    case "raiseAction":
      return { type: "raiseAction", actorId, targetId: msg.targetId ?? null };
    case "nightAck":
      return { type: "nightAck", actorId };
    case "nightIdle":
      return { type: "nightIdle", actorId, targetId: msg.targetId };
    case "haunt":
      return { type: "haunt", actorId, targetId: msg.targetId };
    case "endNight":
      hostOnly();
      return { type: "endNight" };
    case "startVote":
      hostOnly(); // recovery: the first voter opens the vote by voting
      return { type: "startVote" };
    case "castVote":
      return { type: "castVote", voterId: actorId, targetId: msg.targetId ?? null };
    case "skipVoter":
      hostOnly(); // recovery when the voter whose turn it is has gone quiet
      return { type: "skipVoter" };
    case "resolveVote":
      hostOnly();
      return { type: "resolveVote" };
    case "proceed":
      // The host moves the table on once everyone has read the news — or, once
      // the host is dead, the first living player (see leaderId).
      if (!isHost && !isLeader) throw new GameError("Only the host can do that.");
      return { type: "proceed" };
    case "redeal":
      hostOnly();
      return { type: "redeal" };
    case "say":
      return { type: "say", speakerId: actorId, text: msg.text };
    default:
      throw new GameError("Unsupported action.");
  }
}
