import { useEffect, useState } from "react";
import { ROLES, allowsRepeats, type Phase, type PlayerView, type PublicPlayer, type LogEntry, type VoteRecord } from "@party/werewolf";

type Named = { id: string; name: string };

/** A player's name by id ("someone" if they're not in the list). */
export const nameOf = (players: readonly Named[], id: string) => players.find((p) => p.id === id)?.name ?? "someone";

export const hostName = (players: readonly PublicPlayer[]) => players.find((p) => p.isHost)?.name ?? "The host";

/** The viewer's fellow wolves, by name (empty for everyone else). */
export const packNames = (view: PlayerView) => view.players.filter((p) => view.packmates.includes(p.id)).map((p) => p.name);

/** Whether the table should be quiet (night) or talking (day) in a phase. */
function timeOfDay(phase: Phase): "day" | "night" | null {
  if (phase === "roleReveal" || phase === "night") return "night";
  if (phase === "dayDiscussion" || phase === "dayVote" || phase === "announce") return "day";
  return null;
}

/** Re-theme the whole page for the time of day, and put it back on the way out. */
export function useTimeTheme(phase: Phase | null) {
  const time = phase ? timeOfDay(phase) : null;
  useEffect(() => {
    if (time) document.body.dataset.time = time;
    else delete document.body.dataset.time;
    return () => {
      delete document.body.dataset.time;
    };
  }, [time]);
}

/** Turn the whole page red while you're dead, so nobody mistakes it for a live screen. */
export function useDeadTheme(dead: boolean) {
  useEffect(() => {
    if (dead) document.body.dataset.dead = "true";
    else delete document.body.dataset.dead;
    return () => {
      delete document.body.dataset.dead;
    };
  }, [dead]);
}

/**
 * Whether the Gossip has silenced you for the day ahead: from dawn until the
 * day's vote is in. (The mark itself is public, so showing it gives nothing away.)
 */
export function silencedToday(view: PlayerView): boolean {
  if (!view.you.alive || !view.silencedIds.includes(view.you.id)) return false;
  if (view.phase === "announce") return view.announcement?.kind === "dawn" && view.announcement.next === "day";
  return view.phase === "dayDiscussion" || view.phase === "dayVote";
}

/** Drain the page to a cold grey while you're silenced, so you can't miss it. */
export function useSilencedTheme(silenced: boolean) {
  useEffect(() => {
    if (silenced) document.body.dataset.silenced = "true";
    else delete document.body.dataset.silenced;
    return () => {
      delete document.body.dataset.silenced;
    };
  }, [silenced]);
}

/**
 * What this player is being asked to do right now, as a key that changes with
 * each new ask, or null. At night it's the same for everyone alive: powers and
 * decoys alike get a prompt at nightfall, so a buzz heard across the table
 * says nothing about who holds a power. (Reading a result isn't a new ask.)
 */
export function turnKey(view: PlayerView): string | null {
  if (!view.you.alive) return null;
  if (view.phase === "night") return view.nightPrompt || view.idlePrompt ? `night ${view.round}` : null;
  if (view.phase === "dayDiscussion" || view.phase === "dayVote")
    return view.voteTurn === view.you.id ? `${view.phase} ${view.round}` : null;
  return null;
}

/**
 * Buzz the phone when it's your turn. Android only: iPhone browsers have no
 * vibration, so every phone's screen flashes too (see turn-flash).
 */
export function useTurnBuzz(view: PlayerView) {
  const key = turnKey(view);
  useEffect(() => {
    if (key) navigator.vibrate?.([200, 100, 200]);
  }, [key]);
}

/** Which night or day it is, and whether the table may talk. */
export function timeLabel(time: "day" | "night", round: number): string {
  if (time === "night") return `🌙 ${round > 0 ? `Night ${round}` : "Before nightfall"} · no talking`;
  return `☀️ Day ${round} · talk it over`;
}

/** The screen's header line. One line instead of a badge plus a separate title. */
export function TimeBadge({ phase, round, silenced = false }: { phase: Phase; round: number; silenced?: boolean }) {
  const time = timeOfDay(phase);
  return time ? <div className="time-badge">{silenced ? `☀️ Day ${round} · not a word from you` : timeLabel(time, round)}</div> : null;
}

/** Log entries that belong to a day's vote (as opposed to a night). */
const DAY_EVENTS = new Set<LogEntry["type"]>(["lynch", "voteTie", "hunterShot", "spared", "cleared"]);

/** What the town woke up to, as of `round`: last night's outcome and yesterday's vote. */
const isLatest = (e: LogEntry, round: number) =>
  e.round === round || (e.round === round - 1 && (DAY_EVENTS.has(e.type) || (e.type === "noDeath" && e.cause === "lynch")));

interface PublicHistory {
  log: LogEntry[];
  voteHistory: VoteRecord[];
  round: number;
  players: PublicPlayer[];
}

/** The latest news, for the top of the day board. Older days are in StorySoFar. */
export function TownNews({ log, voteHistory, round, players }: PublicHistory) {
  return (
    <div className="stack" style={{ gap: 8 }}>
      <LogFeed log={log.filter((e) => isLatest(e, round))} players={players} />
      <VoteHistory history={voteHistory.filter((v) => v.round === round - 1)} players={players} />
    </div>
  );
}

/**
 * Everything public that has happened, newest day first, with who voted for
 * whom. Always open, at the foot of every screen, so nobody has to tap or wait
 * for the day to look something up. The same for everyone, so it's safe on a
 * night screen too.
 */
export function StorySoFar({
  log,
  voteHistory,
  round,
  players,
  skipLatest = false,
}: PublicHistory & {
  /** Leave out what TownNews already shows on the same screen. */
  skipLatest?: boolean;
}) {
  const name = (id: string) => nameOf(players, id);
  const days = [];
  for (let r = round; r >= 1; r--) {
    const lines = log
      .filter((e) => e.round === r && !(skipLatest && isLatest(e, round)))
      .map((e) => describe(e, name))
      .filter((x): x is string => x !== null);
    const vote = skipLatest && r === round - 1 ? undefined : voteHistory.find((v) => v.round === r);
    if (lines.length || vote) days.push({ r, lines, vote });
  }
  if (days.length === 0) return null;
  return (
    <div className="card tight stack">
      <b>📜 {skipLatest ? "Earlier" : "The story so far"}</b>
      {days.map(({ r, lines, vote }) => (
        <div key={r} className="stack story-day" style={{ gap: 6 }}>
          {lines.map((l, i) => (
            <div key={i} className="small">{l}</div>
          ))}
          {vote && (
            <>
              <div className="small muted">Day {r} vote</div>
              <BallotLines votes={vote.votes} name={name} />
            </>
          )}
        </div>
      ))}
    </div>
  );
}

/**
 * Every role that could be in this game — no counts, no owners. Collapsed to
 * one line of emoji unless opened (or `open` from the start), so it's always
 * to hand without crowding the screen. Tap a role to read what it does, so
 * players can answer "wait, what does the Witch do?" themselves.
 */
export function RolesInPlay({ view, open = false }: { view: PlayerView; open?: boolean }) {
  const roleIds = view.possibleRoles;
  const [expanded, setExpanded] = useState(open);
  const [shown, setShown] = useState<string | null>(null);
  if (roleIds.length === 0) return null;
  const role = shown ? ROLES[shown] : null;
  if (!expanded)
    return (
      <button className="card tight spread roles-summary" onClick={() => setExpanded(true)}>
        <span className="small"><b>Roles in play</b></span>
        <span aria-hidden>{roleIds.map((id) => ROLES[id]?.emoji).join(" ")}</span>
        <span className="muted small">Show</span>
      </button>
    );
  return (
    <div className="card tight stack">
      <div className="spread">
        <b className="small">Roles that could be in this game</b>
        {!open && (
          <button className="ghost small" onClick={() => setExpanded(false)}>
            Hide
          </button>
        )}
      </div>
      <div className="roles-list">
        {roleIds.map((id) => (
          <button
            key={id}
            className={`pill role-pill ${shown === id ? "on" : ""}`}
            onClick={() => setShown((cur) => (cur === id ? null : id))}
          >
            {ROLES[id]?.emoji} {ROLES[id]?.name ?? id}
          </button>
        ))}
      </div>
      {role && (
        <div className="role-detail">
          <b>{role.name}</b> · <span className={`team ${role.team}`}>{role.team}</span>
          <div>{role.blurb}</div>
        </div>
      )}
      <div className="muted small">
        Not every role listed is necessarily in this game.
        {allowsRepeats(view.config) && " There may be two of the same role."} Everyone acts at once at night, and what happens lands at dawn,
        so a vision shows the table as it stood at nightfall.
      </div>
    </div>
  );
}

/** Who voted for whom, day by day (votes are public). Most recent first. */
function VoteHistory({ history, players }: { history: VoteRecord[]; players: PublicPlayer[] }) {
  return (
    <>
      {[...history].reverse().map((rec) => (
        <div key={rec.round} className="card tight stack">
          <b className="small">🗳️ Day {rec.round} vote</b>
          <BallotLines votes={rec.votes} name={(id) => nameOf(players, id)} />
        </div>
      ))}
    </>
  );
}

/**
 * A ballot grouped by who got the votes, most first: "Ben · 3 — Cleo, Dev,
 * Eli". One line per target reads faster than one per voter.
 */
export function BallotLines({ votes, name }: { votes: Record<string, string | null>; name: (id: string) => string }) {
  const entries = Object.entries(votes);
  if (entries.length === 0) return <div className="muted small">Nobody voted.</div>;
  const byTarget = new Map<string | null, string[]>();
  for (const [voter, target] of entries) byTarget.set(target, [...(byTarget.get(target) ?? []), voter]);
  const rows = [...byTarget.entries()].sort((a, b) => (a[0] === null ? 1 : b[0] === null ? -1 : b[1].length - a[1].length));
  return (
    <>
      {rows.map(([target, voters]) => (
        <div key={target ?? "-"} className="ballot-row small">
          <b>{target === null ? "Abstained" : `${name(target)} · ${voters.length}`}</b>
          <span className="muted">{voters.map(name).join(", ")}</span>
        </div>
      ))}
    </>
  );
}

export function roleEmoji(roleId: string | null): string {
  return roleId ? ROLES[roleId]?.emoji ?? "❔" : "❔";
}

/**
 * One player in a list: just the name, a skull if they're dead, and their
 * role only where it's known. Online status matters to the host (who has the
 * AFK controls), so only the host sees it.
 */
export function PlayerChip({
  player,
  you,
  showPresence = false,
}: {
  player: PublicPlayer;
  you?: boolean;
  showPresence?: boolean;
}) {
  // Never your own role on a shared board: the person beside you can see your screen.
  const role = player.roleId && !you ? ROLES[player.roleId] : null;
  const offline = showPresence && player.alive && !player.connected;
  return (
    <div className={`chip ${player.alive ? "" : "dead"}`}>
      {!player.alive && <span className="avatar">💀</span>}
      {player.alive && role && <span className="avatar">{role.emoji}</span>}
      <span className="who">
        <span className="name">
          {player.name}
          {you ? " (you)" : ""}
        </span>
        {(role || offline) && <span className="muted sub">{[role?.name, offline ? "offline" : ""].filter(Boolean).join(" · ")}</span>}
      </span>
    </div>
  );
}

export function RoleCard({ view }: { view: PlayerView }) {
  const role = view.you.roleId ? ROLES[view.you.roleId] : null;
  if (!role) return null;
  return (
    <div className="rolecard">
      <div className="emoji">{role.emoji}</div>
      <div className="rname">{role.name}</div>
      <div className={`team ${role.team}`}>{role.team}</div>
      <div className="blurb">{role.blurb}</div>
      {view.packmates.length > 0 && (
        <div className="small" style={{ marginTop: 14 }}>
          🐺 Your pack: <b>{packNames(view).join(", ")}</b>
        </div>
      )}
    </div>
  );
}

export function LogFeed({ log, players, limit = 8 }: { log: LogEntry[]; players: PublicPlayer[]; limit?: number }) {
  const lines = log
    .map((e) => describe(e, (id) => nameOf(players, id)))
    .filter((x): x is string => x !== null)
    .slice(-limit);
  if (lines.length === 0) return null;
  return (
    <div className="log">
      {lines.map((l, i) => (
        <div key={i} className="entry">{l}</div>
      ))}
    </div>
  );
}

function describe(e: LogEntry, name: (id: string) => string): string | null {
  switch (e.type) {
    case "death":
      return `🌙 Night ${e.round}: the wolves had ${name(e.playerId)} for a midnight snack.`;
    case "saved":
      return `🌅 Night ${e.round}: the wolves struck, but ${name(e.playerId)} survived the night.`;
    case "noDeath":
      return e.cause === "wolves"
        ? `🌅 Night ${e.round}: everyone woke up in one piece.`
        : `🗳️ Day ${e.round}: the town couldn't decide — nobody eliminated.`;
    case "lynch":
      return `🗳️ Day ${e.round}: the town pointed fingers, and ${name(e.playerId)} got the boot.`;
    case "hunterShot":
      return `🏹 ${name(e.playerId)} took a parting shot from a dying Hunter.`;
    case "poisoned":
      return `☠️ ${name(e.playerId)} was found dead in the night, untouched by the wolves.`;
    case "raised":
      return `👻 the Medium's séance worked — ${name(e.playerId)} is back among the living.`;
    case "voteTie":
      return `🗳️ Day ${e.round}: the vote tied — nobody eliminated.`;
    case "died":
      return `💀 ${name(e.playerId)} died in the night.`;
    case "cleared":
      return `🕯️ A dying Witness vouched for ${name(e.playerId)} — on the village's side.`;
    case "spared":
      return `👑 Day ${e.round}: the town voted out ${name(e.playerId)}, who turned out to be the Prince — and was spared.`;
    default:
      return null;
  }
}
