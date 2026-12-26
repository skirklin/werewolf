import { useEffect, useState } from "react";
import QRCode from "qrcode";
import { normalizeRoomCode, ROOM_CODE_LENGTH, type RoomInfo } from "@party/core";
import { useRoom, type RoomConnection } from "./net.js";
import { TurnAlerts, useAlerts, type Alerts } from "./alerts.js";
import type { ClientGame } from "./game.js";
import { gameById } from "../games/index.js";

/**
 * Playing on separate devices, for any game: create or join a room, wait in
 * the lobby while the host sets things up, then hand over to the game's own
 * screen. Arriving by invite link or with a saved seat skips straight in.
 *
 * @param game the game to offer creating a room for (joining works for any)
 * @param onExit called with the id of the game whose room was left, if any
 */
export function Online({ game, onExit }: { game?: ClientGame; onExit: (gameId?: string) => void }) {
  const net = useRoom();
  const { room, view, code, error } = net;
  const alerts = useAlerts(net);
  // Leaving clears saved creds so a reload doesn't auto-rejoin a finished game.
  const exit = () => {
    const left = room?.game ?? game?.id;
    net.leave();
    onExit(left);
  };

  if (!code) return <Landing game={game} net={net} onExit={exit} />;
  if (!room) return <Centered title="Finding the room…" onExit={exit} error={error} />;
  const playing = gameById(room.game);
  if (!playing)
    return <Centered title="This room is for a game this app can't show yet." onExit={exit} error={error} />;
  const isHost = room.players.some((p) => p.id === net.playerId && p.isHost);
  if (room.phase === "lobby") return <Lobby game={playing} room={room} net={net} alerts={alerts} isHost={isHost} onExit={exit} />;
  if (!view) return <Centered title="Starting…" onExit={exit} error={error} />;

  const Table = playing.Table;
  return (
    <div className="app">
      {/* No room code mid-game: nobody needs it, and seats come back by device. */}
      <TopBar error={error} onExit={exit} />
      <Table
        view={view}
        room={room}
        you={net.playerId!}
        isHost={isHost}
        act={net.act}
        playAgain={() => net.send({ type: "playAgain" })}
        onExit={exit}
      />
      {/* Mid-game only while it's still to be decided; the lobby has the off switch. */}
      {alerts.status !== "on" && alerts.status !== "blocked" && <TurnAlerts alerts={alerts} />}
    </div>
  );
}

/** The name and nickname this browser last played under, so nobody retypes them. */
const PROFILE_KEY = "party.profile";

function loadProfile(): { name: string; alias: string } {
  try {
    const saved = JSON.parse(localStorage.getItem(PROFILE_KEY) ?? "{}") as { name?: unknown; alias?: unknown };
    return {
      name: typeof saved.name === "string" ? saved.name : "",
      alias: typeof saved.alias === "string" ? saved.alias : "",
    };
  } catch {
    return { name: "", alias: "" };
  }
}

function Landing({ game, net, onExit }: { game?: ClientGame; net: RoomConnection; onExit: () => void }) {
  const [name, setName] = useState(() => loadProfile().name);
  const [alias, setAlias] = useState(() => loadProfile().alias);
  const remember = () => {
    try {
      localStorage.setItem(PROFILE_KEY, JSON.stringify({ name: name.trim(), alias: alias.trim() }));
    } catch {
      /* storage off: they'll just type it again */
    }
  };
  const shownAs = alias.trim() && name.trim() ? `${alias.trim()} (${name.trim()})` : name.trim();
  // Pre-fill the code when arriving via a shared invite link (?room=CODE).
  const [joinCode, setJoinCode] = useState(() =>
    normalizeRoomCode(new URLSearchParams(location.search).get("room") ?? "")
  );
  return (
    <div className="app">
      <TopBar onExit={onExit} error={net.error} />
      <div className="spacer" />
      <div className="phase-banner">
        <div className="big">{game?.emoji ?? "🎲"}</div>
        <h2>{game ? `Play ${game.name} together` : "Join a game"}</h2>
        <p className="muted">
          {game ? "Start a room and share the code, or join a friend's." : "Enter the code your host is showing."}
        </p>
      </div>
      <div className="card stack">
        <label className="field">
          <span className="muted small">Your real name</span>
          <input value={name} onChange={(e) => setName(e.target.value)} placeholder="e.g. Sam" maxLength={20} autoComplete="given-name" />
        </label>
        <label className="field">
          <span className="muted small">Nickname (optional)</span>
          <input value={alias} onChange={(e) => setAlias(e.target.value)} placeholder="e.g. Captain Howl" maxLength={20} autoComplete="off" />
        </label>
        {shownAs && <div className="muted small">You'll show up as <b>{shownAs}</b>.</div>}
        {game && (
          <>
            <button
              className="primary full lg"
              disabled={!name.trim()}
              onClick={() => {
                remember();
                net.create(game.id, name, alias.trim() || undefined);
              }}
            >
              Create a {game.name} room
            </button>
            <div className="divider" />
          </>
        )}
        <label className="field">
          <span className="muted small">Join with a code</span>
          <input
            className="code"
            value={joinCode}
            onChange={(e) => setJoinCode(normalizeRoomCode(e.target.value))}
            placeholder="ABCD"
            maxLength={ROOM_CODE_LENGTH}
            autoCapitalize="characters"
            autoCorrect="off"
            autoComplete="off"
            spellCheck={false}
          />
        </label>
        <button
          className={game ? "full lg" : "primary full lg"}
          disabled={!name.trim() || joinCode.length < ROOM_CODE_LENGTH}
          onClick={() => {
            remember();
            net.join(joinCode, name, alias.trim() || undefined);
          }}
        >
          Join room
        </button>
      </div>
      <div className="spacer" />
    </div>
  );
}

/** Share the room: a QR to scan plus a one-tap share/copy of the invite link. */
function RoomInvite({ code, gameName }: { code: string; gameName: string }) {
  const url = `${location.origin}/?room=${code}`;
  const [qr, setQr] = useState<string | null>(null);
  const [showQr, setShowQr] = useState(false);
  const [copied, setCopied] = useState(false);

  useEffect(() => {
    if (!showQr) return;
    let alive = true;
    QRCode.toDataURL(url, { margin: 1, width: 320, color: { dark: "#0f1020", light: "#ffffff" } })
      .then((d) => alive && setQr(d))
      .catch(() => {});
    return () => {
      alive = false;
    };
  }, [url, showQr]);

  const canShare = "share" in navigator;
  const share = async () => {
    const shareData = { title: gameName, text: `Join my ${gameName} game (code ${code})`, url };
    if (canShare) {
      try {
        await navigator.share(shareData);
        return;
      } catch {
        /* user cancelled — fall through to copy */
      }
    }
    try {
      await navigator.clipboard.writeText(url);
      setCopied(true);
      setTimeout(() => setCopied(false), 1800);
    } catch {
      /* clipboard blocked — the code + QR are still shown */
    }
  };

  return (
    <div className="card stack center" style={{ alignItems: "center" }}>
      <div className="muted small">Room code</div>
      <div className="room-code">{code}</div>
      {/* The QR only when someone needs to scan it; otherwise it just takes up the lobby. */}
      {showQr && qr && (
        <img src={qr} alt={`QR code to join room ${code}`} width={200} height={200} style={{ borderRadius: 12 }} />
      )}
      <div className="btn-row" style={{ width: "100%" }}>
        <button className="small" onClick={share}>
          {copied ? "Copied ✓" : canShare ? "Share invite" : "Copy link"}
        </button>
        <button className="small" aria-expanded={showQr} onClick={() => setShowQr((v) => !v)}>
          {showQr ? "Hide QR code" : "Show QR code"}
        </button>
      </div>
    </div>
  );
}

function Lobby({
  game,
  room,
  net,
  alerts,
  isHost,
  onExit,
}: {
  game: ClientGame;
  room: RoomInfo;
  net: RoomConnection;
  alerts: Alerts;
  isHost: boolean;
  onExit: () => void;
}) {
  const players = room.players.length;
  // After a rematch the room offers the last game's setup back, so the host
  // doesn't have to redo their toggles.
  const [config, setConfig] = useState(() => game.initialConfig(players, room.config));
  const problems = game.configProblems(config, players);
  const Settings = game.LobbySettings;
  const Notes = game.LobbyNotes;

  return (
    <div className="app">
      <TopBar code={room.code} error={net.error} onExit={onExit} />
      <RoomInvite code={room.code} gameName={game.name} />

      <div className="stack loose">
        <div className="stack" style={{ gap: 8 }}>
          <div className="section-title">Players · {players}</div>
          <div className="players">
            {room.players.map((p) => (
              <div key={p.id} className="chip">
                {p.isHost && <span className="avatar" title="Host">👑</span>}
                <span className="name">{p.name}{p.id === net.playerId ? " (you)" : ""}</span>
                <span className={`dot ${p.connected ? "on" : ""}`} style={{ marginLeft: "auto" }} />
                {isHost && p.id !== net.playerId && (
                  <button className="ghost small" aria-label={`Remove ${p.name}`} onClick={() => net.send({ type: "kick", playerId: p.id })}>✕</button>
                )}
              </div>
            ))}
          </div>
        </div>

        <TurnAlerts alerts={alerts} />

        {Notes && <Notes />}

        {isHost ? (
          <>
            {Settings && <Settings config={config} players={players} onChange={setConfig} />}
            {problems.length > 0 && !Settings && <p className="center muted small">{problems[0]}</p>}
            <button
              className="primary full lg"
              disabled={problems.length > 0}
              onClick={() => net.send({ type: "startGame", config })}
            >
              Start game
            </button>
          </>
        ) : (
          <p className="center muted">
            {room.players.find((p) => p.isHost)?.name ?? "The host"} is setting up the game. Hang tight.
          </p>
        )}
      </div>
    </div>
  );
}

export function TopBar({ code, error, onExit }: { code?: string; error?: string | null; onExit: () => void }) {
  return (
    <div className="stack" style={{ gap: 8 }}>
      <div className="spread">
        <button className="ghost small" onClick={onExit}>← Leave</button>
        {code && <span className="pill">Room {code}</span>}
      </div>
      {/* Pinned to the screen: a refusal shown at the top of a long page went unseen. */}
      {error && <div className="err toast" role="alert">⚠️ {error}</div>}
    </div>
  );
}

function Centered({ title, error, onExit }: { title: string; error: string | null; onExit: () => void }) {
  return (
    <div className="app">
      <TopBar onExit={onExit} error={error} />
      <div className="spacer" />
      <h2 className="center">{title}</h2>
      <div className="spacer" />
    </div>
  );
}
