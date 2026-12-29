// One load as the team sees it: what Full Circle says, what the team added, and what changes when an update comes in.
import {
  doubts, formatInZone, guessTimeZone, HOME_TZ, LOAD_STATUS_LABEL, LOAD_STATUSES, loadAlerts, checkCall, MOVING_STATUSES, minutesBetween,
} from "./rules.js";

const BLANK = {
  ref: "", customer: null, customerNo: null, customerRef: null, service: "ground_expedite", equipment: null,
  originName: null, originCity: null, originState: null, originCountry: "US", originTz: null,
  destName: null, destCity: null, destState: null, destCountry: "US", destTz: null,
  pickupAt: null, deliverAt: null, pieces: null, weightLbs: null, miles: null, sell: null, buy: null, bookedBy: null,
  carrier: null, carrierContact: null, carrierEmail: null, carrierPhone: null, driverName: null, driverPhone: null, unit: null, vin: null, plate: null,
  status: "booked", checkCallMinutes: 60, dispatchedAt: null, lastUpdateAt: null, location: null, milesToGo: null, positionAt: null, etaAt: null, etaSetAt: null,
  arrivedPickupAt: null, arrivedDeliveryAt: null, deliveredAt: null, podReceivedAt: null, doubts: [], createdAt: null,
};
const later = (a, b) => (!a ? b : !b ? a : new Date(a) >= new Date(b) ? a : b);
const filled = (o) => Object.fromEntries(Object.entries(o ?? {}).filter(([k, v]) => k in BLANK && v != null && v !== ""));

/**
 * Full Circle's copy sits under `fc` and only the sync writes it. The team's own fields sit beside it and win,
 * except for position, ETA and status, where the newest or furthest along wins.
 */
export function mergeLoad(id, doc) {
  const own = filled(doc);
  const fc = filled(doc.fc);
  const l = { ...BLANK, ...fc, ...own, id, fromFullCircle: Boolean(doc.fc), manifest: doc.fc?.manifest ?? null };
  // With live tracking off, Full Circle only gives the plan. Until someone here logs an update, nothing says how the load is doing.
  l.untracked = Boolean(doc.fc?.untracked) && !own.lastUpdateAt && (own.status ?? "booked") === "booked";
  if (fc.status && own.status && own.status !== "cancelled") {
    l.status = LOAD_STATUSES.indexOf(fc.status) > LOAD_STATUSES.indexOf(own.status) ? fc.status : own.status;
  }
  if (fc.positionAt && (!own.positionAt || new Date(fc.positionAt) > new Date(own.positionAt))) {
    // Full Circle gives a place but no miles left, so the team's older miles no longer apply.
    Object.assign(l, { location: fc.location ?? null, positionAt: fc.positionAt, milesToGo: null });
  }
  if (fc.etaAt && later(fc.etaSetAt, own.etaSetAt) === fc.etaSetAt) Object.assign(l, { etaAt: fc.etaAt, etaSetAt: fc.etaSetAt });
  else if (own.etaSetAt) Object.assign(l, { etaAt: doc.etaAt ?? null, etaSetAt: own.etaSetAt });
  l.lastUpdateAt = later(own.lastUpdateAt, fc.positionAt) ?? null;
  l.originTz ??= guessTimeZone(l.originState, l.originCountry);
  l.destTz ??= guessTimeZone(l.destState, l.destCountry);
  l.origin = placeName(l.originCity, l.originState);
  l.dest = placeName(l.destCity, l.destState);
  l.lane = `${l.origin} to ${l.dest}`;
  l.border = [l.originCountry, l.destCountry].includes("MX") ? "Mexico" : [l.originCountry, l.destCountry].includes("CA") ? "Canada" : "Domestic";
  l.statusLabel = LOAD_STATUS_LABEL[l.status] ?? l.status;
  l.log = Object.entries(doc.log ?? {}).map(([k, e]) => ({ ...e, id: k })).filter((e) => e.at).sort((a, b) => (a.at < b.at ? 1 : -1));
  l.chasers = l.log.filter((e) => e.kind === "sent").length;
  return l;
}
const placeName = (city, state) => [city, state].filter(Boolean).join(", ") || "Place not set";

export const RISKS = [
  { key: "late", label: "Late" },
  { key: "risk", label: "At risk" },
  { key: "quiet", label: "No news" },
  { key: "blind", label: "Moving, not tracked" },
  { key: "booked", label: "Not dispatched" },
  { key: "ok", label: "On time" },
  { key: "old", label: "Past pickup, not dispatched" },
  { key: "done", label: "Finished" },
];

/** Where a load sits on the board, with the plain reasons for it. */
export function assess(l, now = new Date()) {
  const alerts = l.untracked ? [] : loadAlerts(l, now);
  const call = l.untracked ? { state: "none", dueAt: null, minutesLeft: null } : checkCall(l, now);
  const lateNow = alerts.some((a) => (a.code === "late_delivery" && new Date(l.deliverAt) < now) || a.code === "late_pickup");
  const risk =
    // Full Circle keeps orders open after their pickup time has passed. They are not late loads, so they sit apart.
    l.status === "booked" && lateNow ? "late"
    : l.status === "booked" ? (l.pickupAt && new Date(l.pickupAt) < now ? "old" : "booked")
    : !MOVING_STATUSES.includes(l.status) ? "done"
    : l.untracked ? "blind"
    : lateNow ? "late"
    : alerts.some((a) => a.code === "late_delivery") || l.doubts.length ? "risk"
    : call.state === "overdue" ? "quiet"
    : "ok";
  const toPickup = l.status === "booked" || l.status === "dispatched" || l.status === "at_pickup";
  const stop = toPickup
    ? { name: "Pickup", place: l.origin, at: l.pickupAt, tz: l.originTz }
    : { name: "Delivery", place: l.dest, at: l.deliverAt, tz: l.destTz };
  return { alerts, call, risk, stop, due: call.state === "overdue" || call.state === "soon" };
}
const RANK = Object.fromEntries(RISKS.map((r, i) => [r.key, i]));
export function byRisk(a, b) {
  return RANK[a.risk] - RANK[b.risk] || (a.call.minutesLeft ?? 9e9) - (b.call.minutesLeft ?? 9e9) || String(a.stop.at ?? "9").localeCompare(String(b.stop.at ?? "9"));
}

/**
 * Every position, ETA and arrival goes through here, whether a person typed it or it came from a carrier's reply.
 * Returns the fields to save and the line for the history, or throws a sentence a person can act on.
 */
export function applyUpdate(l, u, now = new Date()) {
  if (!MOVING_STATUSES.includes(l.status)) throw new Error("This load is not moving.");
  const at = u.at ? new Date(u.at) : now;
  if (at > new Date(now.getTime() + 5 * 60_000)) throw new Error("An update cannot be in the future.");
  const iso = at.toISOString();
  const set = {};
  const said = [];
  const moved = u.status && u.status !== l.status;
  if (moved) {
    const to = LOAD_STATUSES.indexOf(u.status);
    if (to < LOAD_STATUSES.indexOf(l.status) || to > LOAD_STATUSES.indexOf("delivered")) {
      throw new Error(`A load cannot go from ${LOAD_STATUS_LABEL[l.status]} to ${LOAD_STATUS_LABEL[u.status]}.`);
    }
    set.status = u.status;
    said.push(LOAD_STATUS_LABEL[u.status]);
    // Only the step that was reported gets a time. Skipped arrivals stay blank rather than guessed.
    if (u.status === "at_pickup") set.arrivedPickupAt = iso;
    if (u.status === "at_delivery") set.arrivedDeliveryAt = iso;
    if (u.status === "delivered") Object.assign(set, { deliveredAt: iso, milesToGo: 0 });
    // The ETA and the miles belonged to the stop that was just reached or left.
    if (!u.etaAt) Object.assign(set, { etaAt: null, etaSetAt: iso });
    if (u.milesToGo == null && u.status !== "delivered") set.milesToGo = null;
  }
  if (u.location) { Object.assign(set, { location: u.location, positionAt: iso }); said.push(u.location); }
  if (u.milesToGo != null && u.status !== "delivered") { Object.assign(set, { milesToGo: u.milesToGo, positionAt: iso }); said.push(`${u.milesToGo} miles to go`); }
  if (u.location && u.milesToGo == null && !("milesToGo" in set)) set.milesToGo = null;
  if (u.etaAt) {
    Object.assign(set, { etaAt: new Date(u.etaAt).toISOString(), etaSetAt: iso });
    said.push(`ETA ${formatInZone(u.etaAt, (set.status ?? l.status) === "dispatched" ? l.originTz : l.destTz)}`);
  }
  if (u.note) said.push(u.note);
  if (!said.length) throw new Error("Add a location, an ETA, a status or a note.");
  const odd = doubts(l, { ...u, at });
  if (l.lastUpdateAt && at < new Date(l.lastUpdateAt) && !moved) {
    // An older report still belongs in the history, but it must not overwrite a newer position.
    for (const k of Object.keys(set)) delete set[k];
  } else {
    set.lastUpdateAt = iso;
    set.doubts = odd;
  }
  return { set, text: said.join(", "), doubts: odd };
}

/** The plain check call. It works with no Claude, and is what a draft falls back to. */
export function checkCallTemplate(l) {
  const { stop } = assess(l);
  const appt = stop.at ? ` The appointment is ${formatInZone(stop.at, stop.tz)}.` : "";
  const question =
    l.status === "at_pickup" ? "Is the driver loaded? If not, when do you expect them to be?"
    : l.status === "at_delivery" ? "Is the driver unloaded? Please send the signed POD as soon as you have it."
    : l.doubts.length ? `The last update does not match our route: ${l.doubts[0]} Please confirm the driver's exact location now, and the ETA to ${stop.place} with the time zone.${appt}`
    : `Please send the driver's current city and state, and the ETA to ${stop.place} with the time zone.${appt}`;
  return `Hi ${l.carrierContact?.split(" ")[0] || "team"},\n\nChecking in on ${l.ref}, ${l.lane}. ${question}\n\nThank you,\nAB&M Logistics Dispatch\n803-244-9897`;
}
/** Carriers' threads already start with the order number, so replies can be found by it. */
export const checkCallSubject = (l) => `${l.ref} ${l.lane}`;

/** What Claude is given to write a check call. No rates and no customer name leave the load. */
export function checkCallFacts(l) {
  const { stop } = assess(l);
  return {
    load: l.ref, lane: l.lane, dispatcher: l.carrierContact, status: l.statusLabel, nextStop: `${stop.name} in ${stop.place}`,
    appointment: stop.at ? formatInZone(stop.at, stop.tz) : null, lastKnownLocation: l.location, milesToGo: l.milesToGo, doubts: l.doubts,
    lastUpdate: l.lastUpdateAt ? formatInZone(l.lastUpdateAt, HOME_TZ) : null,
  };
}
/** A draft that talks money or lost the load number is not worth a person's time. */
export const draftIsUsable = (body, l) => typeof body === "string" && body.includes(String(l.ref)) && !/\$\s?\d/.test(body) && body.length < 1500;

/** How long since Full Circle was last read, and whether that is too long to trust the board. */
export function syncAge(sync, now = new Date()) {
  if (!sync?.at) return { state: "never", minutes: null };
  const minutes = Math.max(0, minutesBetween(sync.at, now));
  return { state: sync.ok === false ? "failed" : minutes > (sync.tracking === false ? 25 : 10) ? "stale" : "fresh", minutes };
}
