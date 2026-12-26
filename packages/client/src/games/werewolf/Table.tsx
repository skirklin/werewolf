import { ROLES, turnKey, type PlayerView, type WerewolfAction } from "@party/werewolf";
import type { TableProps } from "../../shell/game.js";
import { RoleCard, RolesInPlay, TimeBadge, TownNews, StorySoFar, useTimeTheme, useDeadTheme, useSilencedTheme, silencedToday, useTurnBuzz, nameOf } from "./ui.js";
import {
  NightAction, NightResult, HauntPanel, IdleNight, AnnouncementScreen, MorningNews, DayBoard, VoteAction, VoteOrder, InspectHistory,
  DetectionHistory, ChatPanel, GameOver, PlayerList, type Send,
} from "./phases.js";

/** A Werewolf game in progress, on one player's own device. */
export function WerewolfTable({ view, act, playAgain, onExit }: TableProps<PlayerView, WerewolfAction>) {
  useTimeTheme(view.phase);
  useTurnBuzz(view);
  const turn = turnKey(view);
  const out = !view.you.alive && view.phase !== "gameOver";
  useDeadTheme(out);
  const silenced = silencedToday(view);
  useSilencedTheme(silenced);
  return (
    <>
      {/* The buzz for eyes: iPhones can't vibrate for a web page. A new key replays it. */}
      {turn && <div key={turn} className="turn-flash" aria-hidden />}
      {out && <div className="dead-strip">💀 You're dead</div>}
      {silenced && (
        <div className="silenced-strip" role="status">
          <div className="big">🤐</div>
          <b>You're silenced today</b>
          <div>The Gossip spread a rumor about you. No talking and no vote today.</div>
        </div>
      )}
      <TimeBadge phase={view.phase} round={view.round} silenced={silenced} />
      {renderPhase(view, act, playAgain, onExit)}
      {view.phase !== "roleReveal" && view.phase !== "gameOver" && (
        <StorySoFar
          log={view.log}
          voteHistory={view.voteHistory}
          round={view.round}
          players={view.players}
          skipLatest={view.phase === "dayDiscussion" || (out && view.phase !== "announce")}
        />
      )}
      <HostRecovery view={view} send={act} />
      <Redeal view={view} send={act} />
    </>
  );
}

function renderPhase(view: PlayerView, send: Send, playAgain: () => void, onExit: () => void) {
  const dead = !view.you.alive;

  switch (view.phase) {
    case "roleReveal": {
      const imReady = view.ready.includes(view.you.id);
      const waiting = view.players.filter((p) => !view.ready.includes(p.id)).map((p) => p.name);
      return (
        <div className="stack">
          {view.redeals > 0 && <p className="center small">🔄 The host started the game over. Everyone has a new role — this one is yours.</p>}
          <RoleCard view={view} />
          <RolesInPlay view={view} open />
          {imReady ? (
            <p className="center muted">
              Keep a straight face. Night falls once everyone's ready — waiting on {listNames(waiting)}.
            </p>
          ) : (
            <>
              <p className="center muted small">Take a good look at your role. Night falls once everyone has.</p>
              <button className="primary full lg" onClick={() => send({ type: "ready" })}>
                I know my role
              </button>
            </>
          )}
        </div>
      );
    }

    case "night":
      // Before the dead check: a Ghost acts from the grave.
      if (view.nightPrompt) return <NightAction view={view} send={send} />;
      if (dead) return <Spectator view={view} send={send} label="🌙 The village sleeps." />;
      if (view.nightAwaitingAck) return <NightResult view={view} send={send} />;
      if (view.idlePrompt) return <IdleNight view={view} send={send} />;
      return (
        <div className="stack">
          <div className="phase-banner">
            <div className="big">🌙</div>
            <h2>You're done for tonight</h2>
            <p className="muted">Keep your eyes on your own screen. Dawn comes when everyone has finished.</p>
          </div>
          <InspectHistory view={view} />
          <DetectionHistory view={view} />
          <RolesInPlay view={view} />
        </div>
      );

    case "dayDiscussion":
      if (dead) return <Spectator view={view} send={send} label="☀️ The town is talking." />;
      return <DayBoard view={view} send={send} isHost={view.you.isHost} />;

    case "dayVote":
      if (dead) return <Spectator view={view} send={send} label="🗳️ The town is voting." />;
      return <VoteAction view={view} send={send} />;

    case "announce":
      // The host moves everyone on — unless they're dead, then the first living player does.
      return <AnnouncementScreen view={view} onContinue={view.you.id === view.leaderId ? () => send({ type: "proceed" }) : null} />;

    case "gameOver":
      // The host deals a rematch in place — everyone stays in the room, so no
      // one has to re-enter the code.
      return (
        <GameOver
          view={view}
          onPlayAgain={view.you.isHost ? playAgain : null}
          onExit={onExit}
        />
      );

    default:
      return null;
  }
}

/**
 * A subtle host-only escape hatch for phases that wait on one player. If someone
 * goes idle or drops, the host can force the game forward so it never wedges.
 */
function HostRecovery({ view, send }: { view: PlayerView; send: Send }) {
  if (!view.you.isHost) return null;
  const action: { label: string; hint: string; msg: WerewolfAction } | null =
    view.phase === "roleReveal" && view.ready.length > 0
      ? { label: "Start the night anyway", hint: "if someone's not answering", msg: { type: "startNight" } }
      : view.phase === "night"
        ? { label: "End the night now", hint: "if someone has wandered off", msg: { type: "endNight" } }
        : view.phase === "dayDiscussion"
          ? {
              label: "Open the vote",
              hint: view.voteTurn ? `if ${nameOf(view.players, view.voteTurn)} isn't voting` : "nobody can vote today",
              msg: { type: "startVote" },
            }
          : view.phase === "dayVote" && view.voteTurn
            ? { label: `Skip ${nameOf(view.players, view.voteTurn)}'s vote`, hint: "counts as an abstain", msg: { type: "skipVoter" } }
            : view.phase === "announce" && view.leaderId !== view.you.id
              ? { label: "Move everyone on", hint: `if ${nameOf(view.players, view.leaderId ?? "")} has wandered off`, msg: { type: "proceed" } }
              : null;
  if (!action) return null;
  return (
    <div className="host-tools">
      <span className="muted small">Host · {action.hint}</span>
      <button className="ghost small" onClick={() => send(action.msg)}>
        {action.label}
      </button>
    </div>
  );
}

/**
 * The host's way out of a spoiled game (a card seen, a question that gave a
 * role away): start over with new roles, any time.
 */
function Redeal({ view, send }: { view: PlayerView; send: Send }) {
  if (!view.you.isHost || view.phase === "gameOver") return null;
  const redeal = () => {
    if (confirm("Start the game over? This one ends, and everyone gets a new role.")) send({ type: "redeal" });
  };
  return (
    <div className="host-tools">
      <span className="muted small">Host · if a role got out</span>
      <button className="ghost small" onClick={redeal}>Start over, new roles</button>
    </div>
  );
}

/** "Sam", "Sam and Alex", "Sam, Alex and Jo". */
function listNames(names: string[]): string {
  return names.length <= 1 ? names.join("") : `${names.slice(0, -1).join(", ")} and ${names[names.length - 1]}`;
}

/** The dead watch, and at night may vote on who to haunt. A Ghost hears when their next turn comes. */
function Spectator({ view, send, label }: { view: PlayerView; send: Send; label: string }) {
  return (
    <div className="stack">
      <p className="muted center">{label}</p>
      {view.haunt && <HauntPanel view={view} send={send} />}
      {ROLES[view.you.roleId ?? ""]?.night?.whenDead && (
        <p className="center small">
          {view.phase === "night"
            ? "👻 You're watching over someone tonight."
            : "👻 You're the Ghost. Keep your phone close: at nightfall you choose who to watch over."}
        </p>
      )}
      {view.phase === "dayVote" && <VoteOrder view={view} name={(id) => nameOf(view.players, id)} />}
      {view.phase === "dayDiscussion" ? (
        <MorningNews view={view} />
      ) : (
        <TownNews log={view.log} voteHistory={view.voteHistory} round={view.round} players={view.players} />
      )}
      {view.phase !== "night" && view.config.chat !== false && <ChatPanel view={view} send={send} />}
      <PlayerList players={view.players} youId={view.you.id} />
    </div>
  );
}
