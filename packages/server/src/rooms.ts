import { randomUUID } from "node:crypto";
import {
  GameError,
  normalizeRoomCode,
  ROOM_CODE_LENGTH,
  type AnyGameModule,
  type ClientMessage,
  type PushSubscriptionInfo,
  type RosterEntry,
  type RoomInfo,
  type ServerMessage,
} from "@party/core";
import { parseSubscription, type PushSender } from "./push.js";

export interface Client {
  send(msg: ServerMessage): void;
}

/**
 * Notified as each game ends, with the game's own record (if it keeps one).
 * `playerIds` is in seat order, so a caller that already knows who sat where
 * (the arena) can attribute seats without the record carrying an identity.
 */
export type GameFinishedHook = (game: AnyGameModule, record: unknown, playerIds: string[]) => void;

// Letters only (no ambiguous I/L/O) so nobody has to hop between the letter and
// number keyboards on a phone to type a code.
const CODE_ALPHABET = "ABCDEFGHJKMNPQRSTUVWXYZ";
/**
 * How long a room may sit empty before it's reclaimed — lobby or game alike.
 * Generous on purpose: phones lock, tabs get backgrounded, and everyone at a
 * table can drop at once. A code should keep working through all of that.
 */
const EMPTY_ROOM_GRACE_MS = 2 * 60 * 60_000;
/**
 * How long the host can be away before the job moves to someone else. Long
 * enough to answer a text or switch apps without losing it; short enough that
 * a host who really left doesn't strand the table (host moves unstick a game).
 */
export const HOST_AWAY_GRACE_MS = 3 * 60_000;
/** Longest real name, and longest nickname. */
const MAX_NAME = 20;

/**
 * How a player is shown: "Alias (Name)" with a nickname, else just the name.
 * Real names stay in view because funny nicknames are hard to keep track of
 * at a table full of people you know.
 */
export function displayName(name: unknown, alias?: unknown): string {
  const real = String(name ?? "").trim().slice(0, MAX_NAME) || "Player";
  const nick = String(alias ?? "").trim().slice(0, MAX_NAME);
  return nick && nick.toLowerCase() !== real.toLowerCase() ? `${nick} (${real})` : real;
}

/** A browser's self-made id: accepted only if it looks like one (a UUID-ish token). */
function validDeviceId(raw: unknown): string | null {
  return typeof raw === "string" && /^[A-Za-z0-9-]{16,64}$/.test(raw) ? raw : null;
}

function randomCode(): string {
  let s = "";
  for (let i = 0; i < ROOM_CODE_LENGTH; i++)
    s += CODE_ALPHABET[Math.floor(Math.random() * CODE_ALPHABET.length)];
  return s;
}

/** One room as written to disk, to outlive a server restart. */
export interface RoomSnapshot {
  code: string;
  game: string;
  /** The game module's stateVersion when this was saved. */
  stateVersion: number;
  players: RosterEntry[];
  state: unknown;
  lastConfig: unknown;
  seatIds: string[];
  tokens: [string, string][];
  devices: [string, string][];
  /** Players who tapped Leave mid-game (absent in older saves). */
  left?: string[];
  /** Phones to notify, by player (absent in older saves). */
  push?: [string, PushSubscriptionInfo][];
}

/**
 * One room: a roster, a host, and at most one game at a time. Everything here
 * is the same for every game; the game itself is the module's business.
 */
export class Room {
  readonly players: RosterEntry[] = [];
  /** The game in progress (or just finished), or null in the lobby. */
  state: unknown = null;
  /** The last config a game was started with, offered back for a rematch. */
  private lastConfig: unknown = null;
  /** Seat order of the current game. */
  private seatIds: string[] = [];
  private clients = new Map<string, Client>();
  private tokens = new Map<string, string>();
  /** playerId -> the joining browser's own id (see addPlayer). Never sent out. */
  private devices = new Map<string, string>();
  /**
   * Players who tapped Leave mid-game. Their seat stays for this game, but the
   * rematch drops them — unlike someone whose phone merely went to sleep.
   */
  private left = new Set<string>();
  /** playerId -> their phone's push subscription. Never sent out. */
  private push = new Map<string, PushSubscriptionInfo>();
  /** When the room last became empty (for sweeping), or null while occupied. */
  emptySince: number | null = null;
  /** Pending hand-off while the host is away, or null. */
  private hostTimer: ReturnType<typeof setTimeout> | null = null;

  constructor(
    readonly code: string,
    readonly game: AnyGameModule,
    private readonly onFinish?: GameFinishedHook,
    private readonly sendPush?: PushSender
  ) {}

  /** Everything needed to bring this room back after a restart. */
  snapshot(): RoomSnapshot {
    return {
      code: this.code,
      game: this.game.id,
      stateVersion: this.game.stateVersion ?? 0,
      players: this.players.map((p) => ({ ...p })),
      state: this.state,
      lastConfig: this.lastConfig,
      seatIds: [...this.seatIds],
      tokens: [...this.tokens],
      devices: [...this.devices],
      left: [...this.left],
      push: [...this.push],
    };
  }

  /**
   * Rebuild a saved room. Nobody is connected yet — everyone reconnects with
   * the seat their browser saved — so the room starts its empty-room grace
   * period now. Throws if the save doesn't fit this server's game.
   */
  static restore(
    snap: RoomSnapshot,
    game: AnyGameModule,
    onFinish?: GameFinishedHook,
    now = Date.now(),
    sendPush?: PushSender
  ): Room {
    if ((game.stateVersion ?? 0) !== snap.stateVersion) throw new Error("saved with a different state version");
    const room = new Room(snap.code, game, onFinish, sendPush);
    for (const p of snap.players) room.players.push({ ...p, connected: false });
    room.state = snap.state;
    room.lastConfig = snap.lastConfig;
    room.seatIds = [...snap.seatIds];
    room.tokens = new Map(snap.tokens);
    room.devices = new Map(snap.devices);
    room.left = new Set(snap.left ?? []);
    room.push = new Map(snap.push ?? []);
    room.emptySince = now;
    if (room.state !== null) {
      // Prove the game can still read it before anyone tries to play on it.
      for (const id of room.seatIds) game.view(room.state, id);
      if (game.roster) room.state = game.roster(room.state, room.info().players);
    }
    return room;
  }

  get empty() {
    return this.clients.size === 0;
  }

  get inLobby() {
    return this.state === null;
  }

  /**
   * Seat a player. `deviceId` is a random id each browser makes once and keeps
   * (never shown to anyone): joining from a device that already holds a seat
   * here — lobby or mid-game — hands that seat back rather than adding a new
   * one. That's how a phone that lost its saved seat (someone tapped Leave, a
   * stale socket, a reload) gets back in. Names are only for display.
   */
  addPlayer(name: string, client: Client, deviceId?: unknown, alias?: unknown): { playerId: string; token: string } {
    const device = validDeviceId(deviceId);
    const mine = device ? this.players.find((p) => this.devices.get(p.id) === device) : undefined;
    if (mine) return this.claim(mine, client);
    if (!this.inLobby)
      throw new GameError("This game has already started. Rejoin from the phone you joined on, or wait for the next game.");
    if (this.players.length >= this.game.maxPlayers) throw new GameError("This room is full.");
    const playerId = randomUUID();
    const token = randomUUID();
    this.players.push({
      id: playerId,
      // Two Sams would make every vote and night prompt ambiguous.
      name: this.uniqueName(displayName(name, alias)),
      isHost: this.players.length === 0,
      connected: true,
    });
    this.tokens.set(playerId, token);
    if (device) this.devices.set(playerId, device);
    this.clients.set(playerId, client);
    this.emptySince = null;
    this.broadcast();
    return { playerId, token };
  }

  /**
   * Hand a seat to a (re)connecting device, retiring its old token. If the
   * seat still has a socket, that one is stale — the same device is back.
   */
  private claim(seat: RosterEntry, client: Client): { playerId: string; token: string } {
    const token = randomUUID();
    this.tokens.set(seat.id, token);
    this.connect(seat, client);
    return { playerId: seat.id, token };
  }

  /** Put a client back in an existing seat. */
  private connect(seat: RosterEntry, client: Client) {
    seat.connected = true;
    this.left.delete(seat.id);
    this.clients.set(seat.id, client);
    this.emptySince = null;
    this.rosterChanged();
  }

  /** "Sam", or "Sam 2" if there's already a Sam. */
  private uniqueName(name: string): string {
    const taken = new Set(this.players.map((p) => p.name.toLowerCase()));
    if (!taken.has(name.toLowerCase())) return name;
    for (let n = 2; ; n++) {
      const candidate = `${name} ${n}`;
      if (!taken.has(candidate.toLowerCase())) return candidate;
    }
  }

  rejoin(playerId: string, token: string, client: Client): boolean {
    if (!token || this.tokens.get(playerId) !== token) return false;
    const player = this.players.find((p) => p.id === playerId);
    if (!player) return false;
    this.connect(player, client);
    return true;
  }

  disconnect(client: Client) {
    for (const [pid, c] of this.clients) {
      if (c !== client) continue;
      this.clients.delete(pid);
      const player = this.players.find((p) => p.id === pid);
      // Keep their seat, lobby or game: a locked phone or a flaky connection
      // shouldn't cost anyone their place (or the room its code).
      if (player) player.connected = false;
      if (this.empty) this.emptySince = Date.now();
      this.rosterChanged();
      return;
    }
  }

  handle(playerId: string, msg: ClientMessage) {
    const player = this.players.find((p) => p.id === playerId);
    if (!player) throw new GameError("You are not in this room.");
    const hostOnly = () => {
      if (!player.isHost) throw new GameError("Only the host can do that.");
    };

    switch (msg.type) {
      case "pushSubscribe": {
        const sub = parseSubscription(msg.subscription);
        if (sub) this.push.set(playerId, sub);
        else this.push.delete(playerId);
        return;
      }
      case "leave": {
        this.push.delete(playerId);
        const client = this.clients.get(playerId);
        // Mid-game the seat stays (the game still counts it); it's just empty.
        if (client) this.disconnect(client);
        // Leaving on purpose isn't stepping away: hand the job on now.
        if (player.isHost) {
          this.reassignHostFrom(playerId);
          this.rosterChanged();
        }
        if (this.inLobby) {
          this.remove(playerId);
          this.broadcast();
        } else this.left.add(playerId);
        return;
      }
      case "kick": {
        hostOnly();
        if (!this.inLobby) throw new GameError("Can only kick in the lobby.");
        if (msg.playerId === playerId) throw new GameError("You can't kick yourself.");
        this.remove(msg.playerId);
        this.broadcast();
        return;
      }
      case "startGame": {
        hostOnly();
        if (!this.inLobby) throw new GameError("Game already started.");
        // Everyone in the lobby is dealt in, connected or not: a phone that
        // was asleep at the deal picks its seat back up when it wakes. The
        // host removes anyone who isn't really playing before starting.
        const n = this.players.length;
        if (n < this.game.minPlayers)
          throw new GameError(`Need at least ${this.game.minPlayers} players to start.`);
        const config = this.game.parseConfig(msg.config, n);
        this.seatIds = this.players.map((p) => p.id);
        this.lastConfig = config;
        this.setState(
          this.game.start(this.players.map((p) => ({ ...p })), config, {
            seed: Math.floor(Math.random() * 2 ** 31),
            code: this.code,
          })
        );
        return;
      }
      case "playAgain": {
        hostOnly();
        if (this.inLobby || !this.game.isOver(this.state)) throw new GameError("The game isn't over yet.");
        // Back to the lobby with the same room. Anyone who tapped Leave during
        // the last game is dropped now; a phone that's just asleep keeps its seat.
        for (const id of [...this.left]) this.remove(id);
        this.left.clear();
        this.state = null;
        this.seatIds = [];
        this.broadcast();
        return;
      }
      case "act": {
        if (this.inLobby) throw new GameError("The game hasn't started.");
        if (!this.seatIds.includes(playerId)) throw new GameError("You're not playing in this game.");
        this.setState(this.game.act(this.state, playerId, msg.action, { isHost: player.isHost }));
        return;
      }
      default:
        throw new GameError("Unsupported message.");
    }
  }

  info(): RoomInfo {
    return {
      code: this.code,
      game: this.game.id,
      phase: this.inLobby ? "lobby" : "playing",
      over: !this.inLobby && this.game.isOver(this.state),
      players: this.players.map((p) => ({ ...p })),
      config: this.lastConfig,
    };
  }

  /** Move to a new game state, filing a record exactly once as a game ends. */
  private setState(next: unknown) {
    const wasOver = this.state !== null && this.game.isOver(this.state);
    const before = this.state;
    this.state = next;
    this.nudge(before, next);
    if (!wasOver && this.game.isOver(next)) {
      // Bookkeeping must never break a game, so a failure here is swallowed.
      try {
        const record = this.game.record?.(next) ?? null;
        this.onFinish?.(this.game, record, [...this.seatIds]);
      } catch (err) {
        console.error("Could not record a finished game:", err);
      }
    }
    this.broadcast();
  }

  /** Notify the phone of anyone who has just been asked to do something new. */
  private nudge(before: unknown, after: unknown) {
    if (!this.sendPush || !this.game.nudge) return;
    for (const [id, sub] of this.push) {
      if (!this.seatIds.includes(id)) continue;
      try {
        const now = this.game.nudge(after, id);
        if (!now || (before !== null && this.game.nudge(before, id)?.key === now.key)) continue;
        // Never waited on: a slow push service mustn't hold up the game.
        this.sendPush(sub, now).then(
          (alive) => {
            if (!alive && this.push.get(id) === sub) this.push.delete(id);
          },
          (err) => console.error("Push failed:", (err as Error).message)
        );
      } catch (err) {
        console.error("Could not nudge a player:", err);
      }
    }
  }

  private remove(playerId: string) {
    const i = this.players.findIndex((p) => p.id === playerId);
    if (i < 0) return;
    const [gone] = this.players.splice(i, 1);
    this.clients.delete(playerId);
    this.tokens.delete(playerId);
    this.devices.delete(playerId);
    this.push.delete(playerId);
    if (gone.isHost) this.reassignHostFrom(playerId);
  }

  /** Move host to the first connected player when the current host is gone. */
  private reassignHostFrom(formerHostId: string) {
    const stillHost = this.players.some((p) => p.isHost && p.id !== formerHostId && this.clients.has(p.id));
    if (stillHost) return;
    // Prefer someone still connected. A host who merely dropped keeps the job
    // if nobody else is around; one who left the roster can't.
    const formerStillHere = this.players.some((p) => p.id === formerHostId);
    const heir =
      this.players.find((p) => p.id !== formerHostId && this.clients.has(p.id)) ??
      (formerStillHere ? undefined : this.players[0]);
    if (heir) for (const p of this.players) p.isHost = p.id === heir.id;
  }

  /**
   * Keep the host through a short absence (a locked phone, a quick app
   * switch): only once they've been gone for the grace period does the job
   * move to someone connected. Coming back in time cancels the hand-off.
   */
  private watchHost() {
    const host = this.players.find((p) => p.isHost);
    const away = !!host && !this.clients.has(host.id);
    if (!away) {
      if (this.hostTimer) clearTimeout(this.hostTimer);
      this.hostTimer = null;
      return;
    }
    if (this.hostTimer) return;
    this.hostTimer = setTimeout(() => {
      this.hostTimer = null;
      if (this.clients.has(host.id) || !host.isHost) return;
      this.reassignHostFrom(host.id);
      this.rosterChanged();
    }, HOST_AWAY_GRACE_MS);
    this.hostTimer.unref?.();
  }

  /** Presence or host changed: tell the game (if it cares), then everyone. */
  private rosterChanged() {
    this.watchHost();
    if (!this.inLobby && this.game.roster) this.state = this.game.roster(this.state, this.info().players);
    this.broadcast();
  }

  private broadcast() {
    const room = this.info();
    for (const [pid, client] of this.clients) {
      try {
        client.send({ type: "room", room });
        if (!this.inLobby && this.seatIds.includes(pid))
          client.send({ type: "view", view: this.game.view(this.state, pid) });
      } catch (err) {
        // One player's failure mustn't cost the others their update. Log it: a
        // view that can't be built looks like a frozen screen to its player.
        console.error(`Could not update a player in room ${this.code}:`, err);
      }
    }
  }
}

export class RoomManager {
  private rooms = new Map<string, Room>();
  private readonly games: Map<string, AnyGameModule>;

  /** @param onFinish called once per finished game, with the ids in seat order. */
  constructor(
    games: readonly AnyGameModule[],
    private readonly onFinish?: GameFinishedHook,
    private readonly sendPush?: PushSender
  ) {
    this.games = new Map(games.map((g) => [g.id, g]));
  }

  create(gameId: string): Room {
    const game = this.games.get(gameId);
    if (!game) throw new GameError("No such game.");
    let code = randomCode();
    while (this.rooms.has(code)) code = randomCode();
    const room = new Room(code, game, this.onFinish, this.sendPush);
    this.rooms.set(code, room);
    return room;
  }

  /** Every room, ready to write to disk. */
  snapshot(): RoomSnapshot[] {
    return [...this.rooms.values()].map((r) => r.snapshot());
  }

  /**
   * Bring back rooms saved by the previous server. A room this server can't
   * run (unknown game, older state shape, a state the game rejects) is
   * skipped, never fatal: its players just start a new room.
   */
  restore(snaps: readonly RoomSnapshot[], now = Date.now()): { restored: number; skipped: number } {
    let restored = 0;
    let skipped = 0;
    for (const snap of snaps) {
      const game = this.games.get(snap?.game);
      try {
        if (!game) throw new Error(`unknown game ${snap?.game}`);
        if (this.rooms.has(snap.code)) throw new Error("code already in use");
        this.rooms.set(snap.code, Room.restore(snap, game, this.onFinish, now, this.sendPush));
        restored++;
      } catch (err) {
        skipped++;
        console.warn(`Not restoring room ${snap?.code}:`, (err as Error).message);
      }
    }
    return { restored, skipped };
  }

  get(code: string): Room | undefined {
    return this.rooms.get(normalizeRoomCode(String(code ?? "")));
  }

  /**
   * Reclaim rooms so they don't leak: any room — lobby or mid-game — that has
   * sat with nobody connected past the grace period. Until then, everyone who
   * held a seat can reconnect and carry on.
   */
  sweep(now: number = Date.now(), graceMs = EMPTY_ROOM_GRACE_MS) {
    for (const [code, room] of this.rooms) {
      if (!room.empty) continue;
      if (room.emptySince !== null && now - room.emptySince > graceMs) this.rooms.delete(code);
    }
  }
}
