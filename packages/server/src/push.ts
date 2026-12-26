import { mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import webpush from "web-push";
import type { Nudge, PushSubscriptionInfo } from "@party/core";

/**
 * Phone notifications (Web Push), for phones a web page can't buzz: iPhones,
 * with the game on the Home Screen, and any phone that's locked. Each push goes
 * through the phone maker's own service, encrypted so only the phone reads it.
 */

/** Sends one nudge to one phone. Resolves false if that phone's subscription is dead. */
export type PushSender = (to: PushSubscriptionInfo, nudge: Nudge) => Promise<boolean>;

interface Keys {
  publicKey: string;
  privateKey: string;
}

/** A nudge nobody saw within this many seconds is old news. */
const TTL_SECONDS = 120;
const TIMEOUT_MS = 10_000;

/**
 * The push services browsers use. A subscription comes from the page and names
 * the URL we'll post to, so anything else is refused: otherwise a player could
 * have this server call any address, including ones inside its own network.
 */
const PUSH_HOSTS = [
  /^web\.push\.apple\.com$/,
  /^[a-z0-9-]+\.push\.apple\.com$/,
  /^fcm\.googleapis\.com$/,
  /^updates\.push\.services\.mozilla\.com$/,
  /^[a-z0-9-]+\.notify\.windows\.com$/,
];

/** A subscription off the wire, or null if it isn't one we'd send to. */
export function parseSubscription(raw: unknown): PushSubscriptionInfo | null {
  const s = raw as { endpoint?: unknown; keys?: { p256dh?: unknown; auth?: unknown } } | null;
  if (!s || typeof s !== "object" || typeof s.endpoint !== "string" || s.endpoint.length > 2048) return null;
  const key = (v: unknown, max: number): v is string =>
    typeof v === "string" && v.length <= max && /^[A-Za-z0-9_-]+=*$/.test(v);
  if (!key(s.keys?.p256dh, 128) || !key(s.keys?.auth, 64)) return null;
  let url: URL;
  try {
    url = new URL(s.endpoint);
  } catch {
    return null;
  }
  if (url.protocol !== "https:" || url.port || url.username || url.password) return null;
  if (!PUSH_HOSTS.some((h) => h.test(url.hostname))) return null;
  return { endpoint: url.href, keys: { p256dh: s.keys.p256dh, auth: s.keys.auth } };
}

/**
 * This server's identity to the push services. Made on first run and kept with
 * the other data: phones subscribe to these exact keys, so new ones would cut
 * everyone off until their page next opened. Without a data dir, kept in memory.
 */
export function loadPushKeys(dir: string | null | undefined): Keys {
  if (!dir) return webpush.generateVAPIDKeys();
  const file = join(dir, "push-keys.json");
  try {
    const saved = JSON.parse(readFileSync(file, "utf8")) as Partial<Keys>;
    if (typeof saved.publicKey === "string" && typeof saved.privateKey === "string") return saved as Keys;
  } catch (err) {
    if ((err as NodeJS.ErrnoException).code !== "ENOENT") console.error("Could not read the push keys, making new ones:", err);
  }
  const keys = webpush.generateVAPIDKeys();
  try {
    mkdirSync(dir, { recursive: true });
    writeFileSync(file, JSON.stringify(keys), { mode: 0o600 });
  } catch (err) {
    console.error("Could not save the push keys:", err);
  }
  return keys;
}

export function webPushSender(keys: Keys): PushSender {
  // Push services want a way to reach whoever runs the server.
  const subject = process.env.PUSH_SUBJECT || "mailto:admin@example.com";
  return async (to, nudge) => {
    try {
      await webpush.sendNotification(to, JSON.stringify(nudge), {
        vapidDetails: { subject, ...keys },
        TTL: TTL_SECONDS,
        urgency: "high",
        timeout: TIMEOUT_MS,
      });
      return true;
    } catch (err) {
      const status = (err as { statusCode?: number }).statusCode;
      if (status === 404 || status === 410) return false; // unsubscribed, or the app was removed
      // Never the endpoint: it's the phone's private address.
      console.error("Push failed:", status ?? (err as Error).message);
      return true;
    }
  };
}
