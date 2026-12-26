import type { RoleDef } from "./types.js";

/**
 * The role registry. To add a role, add an entry here: one that reuses a
 * night `kind`, or a RoleDef flag (sparedOnFirstVote, succeeds, ...), needs no
 * engine change; a brand-new mechanic is resolved in endNight (engine.ts).
 *
 * Weights start from Ultimate Werewolf's published scale, adjusted for how the
 * roles work here. They're a prior, meant to be tuned from real games.
 */
export const ROLES: Record<string, RoleDef> = {
  villager: {
    id: "villager",
    weight: 1,
    autoFrom: 0,
    name: "Villager",
    team: "village",
    emoji: "🧑‍🌾",
    blurb:
      "No powers, no potions — just a pitchfork and a hunch. Your vote is the town's sharpest weapon, and the wolves lose sleep over you.",
  },
  werewolf: {
    id: "werewolf",
    drunkMimicable: true,
    weight: -6,
    autoFrom: 0,
    name: "Werewolf",
    team: "werewolf",
    emoji: "🐺",
    blurb:
      "By night, you and the pack pick a neighbor to snack on. By day, gasp louder than anyone. You win the moment wolves match the humans.",
    night: { kind: "kill", order: 10, group: true, canTargetSelf: false },
  },
  henchman: {
    id: "henchman",
    weight: -4,
    autoFrom: 9,
    name: "Henchman",
    team: "werewolf",
    emoji: "🦹",
    countsAsWolf: false, // wins with the wolves, but isn't one
    blurb:
      "You're the pack's number-one fan — you know the wolves and cheer them on — but you've got no teeth of your own. If they go down, you go down with them.",
  },
  infector: {
    id: "infector",
    weight: -7,
    autoFrom: 8,
    name: "Infector",
    team: "werewolf",
    emoji: "🧛",
    blurb:
      "A wolf with a deadly gift. Once per game, on a night of your choosing, pass your curse to a neighbor — at dawn they wake up furry and secretly join the pack, and you're found dead.",
    night: { kind: "convert", order: 12, canTargetSelf: false, once: true, optional: true },
  },
  wolfSeer: {
    id: "wolfSeer",
    weight: -7,
    autoFrom: 8,
    name: "Wolf Seer",
    team: "werewolf",
    emoji: "🐾",
    // The pack always has a killer: with no plain Werewolf left, they hunt instead.
    succeeds: "werewolf",
    blurb:
      "The pack's nose for secrets. Each night, sniff out one player's true role. The pack never sees what you find; steering them by day is up to you. You leave the hunting to the others, but if no other Werewolf is left, you take it up yourself.",
    night: { kind: "inspect", order: 19, canTargetSelf: false, reveal: "exactRole" },
  },
  seer: {
    id: "seer",
    weight: 6,
    info: true,
    autoFrom: 0,
    name: "Seer",
    team: "village",
    emoji: "🔮",
    blurb: "Each night, peek at one player's true role. Then spend all day trying not to look smug about it.",
    drunkMimicable: true,
    night: { kind: "inspect", order: 20, canTargetSelf: false, reveal: "exactRole" },
  },
  auraSeer: {
    id: "auraSeer",
    weight: 4,
    info: true,
    autoFrom: 7,
    name: "Aura Seer",
    team: "village",
    emoji: "👁️",
    blurb: "Each night, sense one player's aura — werewolf or not. No details, just the verdict.",
    drunkMimicable: true,
    night: { kind: "inspect", order: 21, canTargetSelf: false, reveal: "isWerewolf" },
  },
  doctor: {
    id: "doctor",
    weight: 4,
    autoFrom: 0,
    name: "Doctor",
    team: "village",
    emoji: "💉",
    blurb:
      "Each night, patch someone up (yourself counts) — but never the same patient two nights running. If the wolves come knocking, your patient just shrugs it off.",
    drunkMimicable: true,
    night: { kind: "protect", order: 30, canTargetSelf: true, noRepeat: true },
  },
  bodyguard: {
    id: "bodyguard",
    weight: 2,
    autoFrom: 7,
    name: "Bodyguard",
    team: "village",
    emoji: "🛡️",
    blurb:
      "Each night, stand watch over one neighbor. If the wolves come for them, they'll have to go through you: your neighbor lives, and you die in their place.",
    drunkMimicable: true,
    night: { kind: "protect", order: 31, canTargetSelf: false, takesTheBite: true },
  },
  hunter: {
    id: "hunter",
    drunkMimicable: true,
    canBreakTie: () => true, // a dying shot can take a wolf
    weight: 3,
    autoFrom: 0,
    name: "Hunter",
    team: "village",
    emoji: "🏹",
    blurb:
      "Nobody takes you quietly. Each night, pick who you'd take with you. If you die before the next night — fangs or pitchforks — they go down with you.",
    onDeathShoot: true,
    // Picked every night, while still alive: the shot fires automatically on death.
    night: { kind: "mark", order: 45, canTargetSelf: false },
  },
  drunk: {
    id: "drunk",
    weight: -1,
    autoFrom: 5,
    name: "Village Drunk",
    team: "village",
    emoji: "🍺",
    // At deal time the Drunk is secretly assigned a random mimicable role
    // (state.drunkDisguise); in-game they're shown THAT role's card and action,
    // which quietly does nothing. This honest blurb is only for setup/reveal.
    blurb:
      "You're convinced you have a special role — you don't. Whatever power you think you have is useless, and you'll never know. Just an ordinary villager.",
  },
  tanner: {
    id: "tanner",
    drunkMimicable: true,
    weight: -2,
    autoFrom: 5,
    name: "Tanner",
    team: "solo",
    emoji: "🃏",
    blurb: "You can't stand this town. Your one goal: get voted out. Pull it off and you win — pettily, and all alone.",
    winsIfLynched: true,
  },
  grudge: {
    id: "grudge",
    weight: -2,
    autoFrom: 7,
    name: "Grudge",
    team: "solo",
    emoji: "😤",
    winsByGrudge: true,
    blurb:
      "Somebody here has wronged you, and you'll see them voted out. If the town does it while you're alive, you've won, whatever happens after. If they go some other way, you'll find someone new to resent.",
  },
  toughGuy: {
    id: "toughGuy",
    drunkMimicable: true,
    weight: 3,
    autoFrom: 6,
    name: "Tough Guy",
    team: "village",
    emoji: "💪",
    survivesFirstBite: true,
    blurb:
      "It takes more than one bite to put you down. The first time the wolves come for you, you sleep right through it and nobody tells you. The second time, you're supper.",
  },
  prince: {
    id: "prince",
    drunkMimicable: true,
    weight: 3,
    autoFrom: 6,
    name: "Prince",
    team: "village",
    emoji: "👑",
    sparedOnFirstVote: true,
    blurb:
      "Royalty has its perks. The first time the town votes you out, you reveal your crown and they think better of it. The second time, they don't.",
  },
  apprenticeSeer: {
    id: "apprenticeSeer",
    weight: 4,
    info: true,
    autoFrom: 7,
    name: "Apprentice Seer",
    team: "village",
    emoji: "🔭",
    succeeds: "seer",
    blurb:
      "You've been studying under the Seer. While they live, you're just a villager with good posture. If the Seer is gone, you take up the crystal ball.",
  },
  cursed: {
    id: "cursed",
    drunkMimicable: true,
    weight: -3,
    autoFrom: 5,
    name: "Cursed",
    team: "village",
    emoji: "😈",
    turnsWhenBitten: true,
    blurb:
      "You're on the village's side — for now. If the wolves ever sink their teeth into you, you won't die: you'll wake up one of them.",
  },
  lycan: {
    id: "lycan",
    drunkMimicable: true,
    weight: -1,
    autoFrom: 6,
    name: "Lycan",
    team: "village",
    emoji: "🌕",
    readsAsWolf: true,
    blurb:
      "You're a werewolf, and you hate it. You've sworn off biting: no pack, no hunting, and you win with the village. But anyone who goes sniffing for wolves will find one in you, so good luck explaining yourself.",
  },
  poisoner: {
    id: "poisoner",
    drunkMimicable: true,
    weight: -3,
    autoFrom: 7,
    name: "Poisoner",
    team: "solo",
    emoji: "🍄",
    winsBySurviving: true,
    blurb:
      "You're on nobody's side but your own. Each night, spike someone's supper: the following night their power quietly fails, and they never know. Never the same person two nights running. Whoever wins, you win too — if you're still alive.",
    night: { kind: "block", order: 8, canTargetSelf: false, noRepeat: true },
  },
  witch: {
    id: "witch",
    canBreakTie: (state, id) => !!state.witchPotions[id]?.poison, // she can poison a wolf
    weight: 4,
    autoFrom: 7,
    name: "Witch",
    team: "village",
    emoji: "🧪",
    blurb:
      "Two potions, one game. Uncork the healing draught on any night and whoever the wolves attack lives — but it's gone either way, so pick your night. The poison takes out anyone you fancy. You never learn who the wolves picked.",
    night: { kind: "witch", order: 15 },
  },
  troublemaker: {
    id: "troublemaker",
    weight: -1,
    autoFrom: 7,
    name: "Troublemaker",
    team: "village",
    emoji: "🎭",
    blurb:
      "A quiet agent of chaos with one trick per game: on a night of your choosing, secretly swap two players' roles. They wake up as someone new. But wolves and their helpers can't be swapped: pick one and nothing happens, your trick is spent, and nobody tells you.",
    drunkMimicable: true,
    night: { kind: "swap", order: 40, once: true, optional: true },
  },
  // Id kept as "silencer" so saved setups and stats still line up.
  silencer: {
    id: "silencer",
    canBreakTie: () => true, // silencing a wolf un-ties the vote
    weight: 1,
    autoFrom: 8,
    name: "Gossip",
    team: "village",
    emoji: "🗣️",
    blurb:
      "Each night, start a juicy rumor about someone. Tomorrow the town gives them the cold shoulder: they can't speak up or vote. Never the same person two nights running.",
    night: { kind: "silence", order: 35, canTargetSelf: false, noRepeat: true },
  },
  detective: {
    id: "detective",
    weight: 4,
    info: true,
    autoFrom: 7,
    name: "Detective",
    team: "village",
    emoji: "🕵️",
    blurb:
      "Each night, compare two players and learn whether they're on the same team — but not which one.",
    drunkMimicable: true,
    night: { kind: "detect", order: 25, canTargetSelf: false },
  },
  medium: {
    id: "medium",
    drunkMimicable: true,
    canBreakTie: (state, id) => !state.used[id], // a raise puts the village ahead
    weight: 2,
    autoFrom: 8,
    name: "Medium",
    team: "village",
    emoji: "🧿",
    blurb:
      "You've got exactly one séance in you. Once per game, on a night you choose, yank a dead player back to the land of the living.",
    night: { kind: "raise", order: 5, once: true, targetsDead: true },
  },
  ghost: {
    id: "ghost",
    drunkMimicable: true,
    weight: 2,
    autoFrom: 6,
    name: "Ghost",
    team: "village",
    emoji: "👻",
    blurb:
      "You're nobody special — until you die. From then on, each night you watch over one living player and the wolves can't touch them. Never the same person two nights running. Keep your phone close: the living won't wait for you.",
    night: { kind: "protect", order: 31, canTargetSelf: false, noRepeat: true, whenDead: true },
  },
  gravedigger: {
    id: "gravedigger",
    drunkMimicable: true,
    needsHiddenDeaths: true,
    weight: 3,
    info: true,
    autoFrom: 7,
    name: "Gravedigger",
    team: "village",
    emoji: "⚰️",
    blurb:
      "The town buries its secrets; you dig them back up. Each night, pick a grave and learn who its owner really was.",
    // An exact-role read of the dead. No grave left unopened? You sleep.
    night: { kind: "inspect", order: 22, targetsDead: true, reveal: "exactRole" },
  },
  witness: {
    id: "witness",
    drunkMimicable: true,
    weight: 2,
    info: true,
    autoFrom: 6,
    name: "Witness",
    team: "village",
    emoji: "🕯️",
    onDeathClears: true,
    blurb:
      "You've seen more than you let on. If you die — fangs or pitchforks — your last words vouch for someone: the whole town learns one living player is truly on the village's side.",
  },
};

export const VILLAGER_ROLE_ID = "villager";

export function getRole(id: string): RoleDef {
  const role = ROLES[id];
  if (!role) throw new Error(`Unknown role: ${id}`);
  return role;
}

/** Roles the Drunk may be secretly assigned to impersonate. */
export function mimicableRoleIds(): string[] {
  return Object.values(ROLES)
    .filter((r) => r.drunkMimicable)
    .map((r) => r.id);
}

/** All roles that can be configured into a game (everything except plain villager). */
export function assignableSpecialRoles(): RoleDef[] {
  return Object.values(ROLES).filter((r) => r.id !== VILLAGER_ROLE_ID);
}

/** On the wolves' side: wins with them and knows them (the Henchman and Poisoner included). */
export function onWolfTeam(roleId: string): boolean {
  return getRole(roleId).team === "werewolf";
}

/** A real werewolf, for the win check and the wolf count (not the Henchman, nor the Lycan). */
export function isWolf(roleId: string): boolean {
  const role = getRole(roleId);
  return role.countsAsWolf ?? role.team === "werewolf";
}

/**
 * The role a player's powers of detection find (Seer, Aura Seer, Detective,
 * Gravedigger): the real one, except that a Lycan always looks like a Werewolf.
 */
export function apparentRole(roleId: string): string {
  return getRole(roleId).readsAsWolf ? "werewolf" : roleId;
}

/**
 * The roles a pool can offer: every special. Werewolves come from the wolf
 * band, and Villagers only fill seats the specials can't.
 */
export function poolEligibleRoles(): RoleDef[] {
  return Object.values(ROLES).filter((r) => r.id !== "werewolf" && r.id !== VILLAGER_ROLE_ID);
}
