import { useCallback, useEffect, useState } from "react";
import type { PushSubscriptionInfo } from "@party/core";
import type { RoomConnection } from "./net.js";

/**
 * "Your turn" notifications. They reach a locked phone, and they're the only
 * way a web page can buzz an iPhone — where they work only once the game has
 * been added to the Home Screen and opened from there.
 */
export interface Alerts {
  /** "install": an iPhone browser tab, where the game must go on the Home Screen first. */
  status: "unsupported" | "install" | "off" | "on" | "blocked";
  busy: boolean;
  error: string | null;
  turnOn: () => void;
  turnOff: () => void;
}

/** Remembers that this phone wants alerts, as opposed to merely being allowed them. */
const WANTED_KEY = "party.alerts";

const supported = () => "serviceWorker" in navigator && "PushManager" in window && "Notification" in window;
const isIPhone = () => /iPhone|iPad|iPod/.test(navigator.userAgent);

function wanted(): boolean {
  try {
    return localStorage.getItem(WANTED_KEY) === "on";
  } catch {
    return false;
  }
}

function setWanted(on: boolean) {
  try {
    if (on) localStorage.setItem(WANTED_KEY, "on");
    else localStorage.removeItem(WANTED_KEY);
  } catch {
    /* storage off: they'll be asked again next time */
  }
}

function initialStatus(): Alerts["status"] {
  if (!supported()) return isIPhone() ? "install" : "unsupported";
  if (Notification.permission === "denied") return "blocked";
  return Notification.permission === "granted" && wanted() ? "on" : "off";
}

function keyBytes(key: string): Uint8Array<ArrayBuffer> {
  const raw = atob(key.replace(/-/g, "+").replace(/_/g, "/"));
  const out = new Uint8Array(raw.length);
  for (let i = 0; i < raw.length; i++) out[i] = raw.charCodeAt(i);
  return out;
}

/** This phone's subscription to this server, made (or remade) if need be. */
async function subscribe(): Promise<PushSubscriptionInfo> {
  const res = await fetch("/api/push-key");
  if (!res.ok) throw new Error("no push key");
  const key = keyBytes(((await res.json()) as { key: string }).key);
  await navigator.serviceWorker.register("/sw.js");
  const reg = await navigator.serviceWorker.ready;
  let sub = await reg.pushManager.getSubscription();
  // Made for other keys (the server's data was reset): it would never arrive.
  const madeFor = sub?.options.applicationServerKey;
  if (sub && madeFor && String(new Uint8Array(madeFor)) !== String(key)) {
    await sub.unsubscribe();
    sub = null;
  }
  sub ??= await reg.pushManager.subscribe({ userVisibleOnly: true, applicationServerKey: key });
  return sub.toJSON() as PushSubscriptionInfo;
}

export function useAlerts(net: RoomConnection): Alerts {
  const { send, playerId, code } = net;
  const [status, setStatus] = useState(initialStatus);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);

  // Each seat is told where to reach this phone: on sitting down, and again on
  // coming back, since a subscription can change while the page is closed.
  useEffect(() => {
    if (status !== "on" || !playerId) return;
    let current = true;
    subscribe().then(
      (subscription) => current && send({ type: "pushSubscribe", subscription }),
      () => current && setStatus("off")
    );
    return () => {
      current = false;
    };
  }, [status, playerId, code, send]);

  const turnOn = useCallback(async () => {
    setBusy(true);
    setError(null);
    try {
      // Must come first: browsers only ask in direct answer to a tap.
      const answer = await Notification.requestPermission();
      if (answer === "denied") return setStatus("blocked");
      if (answer !== "granted") return;
      await subscribe();
      setWanted(true);
      setStatus("on"); // the effect above tells the server
    } catch {
      setError("That didn't work. Try again in a moment.");
    } finally {
      setBusy(false);
    }
  }, []);

  const turnOff = useCallback(async () => {
    setWanted(false);
    setStatus("off");
    send({ type: "pushSubscribe", subscription: null });
    try {
      const reg = await navigator.serviceWorker.getRegistration();
      await (await reg?.pushManager.getSubscription())?.unsubscribe();
    } catch {
      /* the server has already forgotten this phone */
    }
  }, [send]);

  return { status, busy, error, turnOn, turnOff };
}

export function TurnAlerts({ alerts }: { alerts: Alerts }) {
  const { status, busy, error, turnOn, turnOff } = alerts;
  if (status === "unsupported") return null;
  return (
    <div className="card tight stack" style={{ gap: 8 }}>
      <div className="spread" style={{ gap: 10 }}>
        <span className="small">
          {status === "on" && <>🔔 Your phone will tell you when it's your turn.</>}
          {status === "off" && <>🔔 Get an alert when it's your turn, even with your phone locked.</>}
          {status === "blocked" && <>🔕 Alerts are blocked. Allow notifications for this game in your phone's settings.</>}
          {status === "install" && (
            <>🔔 Want an alert when it's your turn? Tap Share, then "Add to Home Screen", and open the game from there.</>
          )}
        </span>
        {status === "off" && (
          <button className="small" disabled={busy} onClick={turnOn}>{busy ? "One moment…" : "Turn on"}</button>
        )}
        {status === "on" && <button className="ghost small" onClick={turnOff}>Turn off</button>}
      </div>
      {error && <div className="err small">{error}</div>}
    </div>
  );
}
