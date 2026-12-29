// A load that came in by email, as the team sees it: what NightAgent read, what a person changed, and where it stands.
// Plain functions with no page in them, so test/ can run them in Node.
import { guessTimeZone, zonedToUtc } from "./rules.js";

export const VEHICLE_LABEL = {
  cargoVan: "Cargo van", sprinterVan: "Sprinter", smallStraight: "Small straight", largeStraight: "Large straight", tractorTrailer: "Tractor trailer", pickUpTruck: "Hotshot or pickup",
  straightTruckFlatbed: "Flatbed straight truck", tractorFlatbed: "Flatbed tractor", straightTruckRefrigerated: "Reefer straight truck", tractorRefrigerated: "Reefer tractor",
};
export const INBOX_VIEWS = [["open", "To review"], ["done", "In Full Circle"], ["closed", "Closed"], ["not", "Not loads"]];
const STAGE = { approved: "Customer approved", quoted: "Quoted", asked: "Needs a quote", "called off": "Called off" };
const RANK = { approved: 0, asked: 1, quoted: 2, "called off": 3 };
const spot = (city, state, zip) => [[city, state].filter(Boolean).join(", "), !city && zip].filter(Boolean).join(" ") || "place not clear";

/** One draft. A person's changes sit in `edit` and win over every later reading of the email. */
export function toDraft(id, data, loads = []) {
  const f = { ...(data.read ?? {}), ...(data.edit ?? {}) };
  const post = data.post ?? {};
  // The timer brings a new order in with our reference on it, which is how a real one finds its number.
  const match = post.state === "sent" && post.mode === "live" && !post.order ? loads.find((l) => l.fromFullCircle && l.customerRef === post.ref && String(l.customerNo ?? "") === String(post.load?.customerNo ?? "")) : null;
  const order = f.orderNumber ?? (post.mode === "live" ? post.order ?? match?.ref : null) ?? null;
  const real = post.state === "sent" && post.mode === "live";
  const view = data.closed ? "closed" : real || (order && (f.isLoad || data.edit?.orderNumber)) ? "done" : f.isLoad ? "open" : "not";
  const stage = f.stage in STAGE ? f.stage : "asked";
  const twin = view === "open" ? twinOf(f, loads.filter((l) => !data.edit?.notOrders?.[l.ref])) : null;
  return {
    id, f, post, order, view, stage, twin, stageLabel: twin ? `May be order ${twin.ref}` : view === "done" ? (order ? `Order ${order}` : "Sent, number on its way") : STAGE[stage], tested: post.state === "sent" && post.mode === "test",
    lane: `${spot(f.pickCity, f.pickState, f.pickZip)} to ${spot(f.dropCity, f.dropState, f.dropZip)}`, freight: freightLine(f),
    subject: data.subject || "No subject", from: data.from || "Unknown sender", email: data.email ?? null, screen: data.screen ?? null, by: data.by ?? null, count: data.count ?? 1,
    readAt: data.readAt ?? null, firstAt: data.firstAt ?? data.lastAt, lastAt: data.lastAt, closed: data.closed ?? null,
  };
}
const same = (a, b) => words(a) === words(b);
/** An order already on the board between the same two towns around the same pickup. The team often enters one while it is still quoting. */
const twinOf = (f, loads) => (f.pickCity && f.dropCity ? loads.find((l) => l.fromFullCircle && same(l.originCity, f.pickCity) && same(l.originState, f.pickState) && same(l.destCity, f.dropCity) && same(l.destState, f.dropState)
  && !(Math.abs(new Date(l.pickupAt) - new Date(f.pickFrom ?? f.pickTo)) > 5 * 86_400_000)) ?? null : null);
export const byNeed = (a, b) => RANK[a.stage] - RANK[b.stage] || (a.lastAt < b.lastAt ? 1 : -1);
function freightLine(f) {
  const pieces = (f.lines ?? []).reduce((a, l) => a + (l.pieces ?? 0), 0);
  const kinds = [...new Set((f.lines ?? []).map((l) => l.type).filter(Boolean))];
  return [pieces ? `${pieces} ${(kinds.length === 1 ? kinds[0].toLowerCase() : "pieces").replace(/s$/, pieces === 1 ? "" : "s")}` : null, f.weightLbs ? `${f.weightLbs.toLocaleString("en-US")} lb` : null].filter(Boolean).join(", ");
}

// ---------- the review form ----------
const TEXT = ["customer", "customerNo", "contact", "contactPhone", "reference", "vehicle", "commodity", "notes", ...["pick", "drop"].flatMap((s) => ["Company", "Street", "City", "State", "Zip", "Country"].map((k) => s + k)), "pickFrom", "pickTo", "dropFrom", "dropBy"];
const FLAGS = ["team", "dockHigh", "hazmat"];
const NUMBERS = ["weightLbs", "sell"];
export const LINE_BLANK = { pieces: "", type: "Pallets", length: "", width: "", height: "", weightLbs: "" };
const show = (v) => (v == null ? "" : String(v));

export function toForm(d) {
  const f = Object.fromEntries([...TEXT, ...NUMBERS].map((k) => [k, show(d.f[k])]));
  for (const k of FLAGS) f[k] = d.f[k] === true;
  const lines = (d.f.lines?.length ? d.f.lines : [{}]).map((l) => ({ ...LINE_BLANK, ...Object.fromEntries(Object.entries(l).map(([k, v]) => [k, show(v)])) }));
  return { ...f, lines, readAt: d.readAt, calledBack: false };
}
function amount(v, name) {
  const t = show(v).trim().replace(/[$,]/g, "");
  if (!t) return null;
  const n = Number(t);
  if (!(n >= 0 && n < 1e6)) throw new Error(`"${v}" isn't a ${name} NightAgent can use.`);
  return n || null;
}
/** The form as values, or a sentence about the first box that can't be read. */
export function fromForm(form) {
  const out = Object.fromEntries(TEXT.map((k) => [k, show(form[k]).trim() || null]));
  for (const s of ["pickState", "dropState"]) out[s] = out[s]?.toUpperCase() ?? null;
  for (const k of FLAGS) out[k] = form[k] === true;
  out.weightLbs = amount(form.weightLbs, "weight");
  out.sell = amount(form.sell, "rate");
  out.lines = form.lines.map((l) => ({ pieces: amount(l.pieces, "piece count"), type: show(l.type).trim() || "Pieces", length: amount(l.length, "size"), width: amount(l.width, "size"), height: amount(l.height, "size"), weightLbs: amount(l.weightLbs, "weight") }))
    .filter((l) => l.pieces || l.length || l.weightLbs);
  return out;
}
/** Only what the person changed, so a later email can still fill in the rest. */
export function changes(d, values) {
  const same = (a, b) => JSON.stringify(a ?? null) === JSON.stringify(b ?? null);
  const before = fromForm(toForm(d));
  return Object.fromEntries(Object.entries(values).filter(([k, v]) => !same(v, before[k])));
}
/** What Full Circle is sent: the same values, with the times turned into instants by each stop's own clock. */
export function toLoad(values, d, { calledBack = false } = {}) {
  const at = (local, side) => (local ? zonedToUtc(local, guessTimeZone(values[`${side}State`], values[`${side}Country`])).toISOString() : null);
  const start = values.pickFrom ?? values.pickTo;
  return {
    ...values, pickAt: at(start, "pick"), pickEnd: at(values.pickTo, "pick"), dropStart: at(values.dropFrom, "drop"), dropAt: at(values.dropBy ?? values.dropFrom, "drop"), email: d.email, calledBack,
  };
}
/** What is still missing, in the order the form shows it. The server checks the same things again. */
export function gaps(v) {
  const out = [];
  if (!v.customer || !v.customerNo) out.push("customer number");
  if (!v.vehicle) out.push("truck");
  if (!v.sell) out.push("sell rate");
  for (const [s, name] of [["pick", "pickup"], ["drop", "delivery"]]) {
    if (!v[`${s}Company`]) out.push(`${name} company`);
    if (!v[`${s}City`] || !v[`${s}State`]) out.push(`${name} city and state`);
    if (!(s === "pick" ? v.pickFrom ?? v.pickTo : v.dropBy ?? v.dropFrom)) out.push(`${name} time`);
  }
  if (!v.lines.length || v.lines.some((l) => !l.pieces)) out.push("piece count");
  if (!v.weightLbs && !(v.lines.length && v.lines.every((l) => l.weightLbs))) out.push("weight");
  return out;
}

// ---------- which customer ----------
const words = (s) => String(s ?? "").toLowerCase().replace(/[^a-z0-9]/g, "");
/** The customer this address booked for last time, or the busiest one whose name fits the address. Null when nothing fits. */
export function guessCustomer(email, senders, customers) {
  const known = senders[String(email ?? "").toLowerCase()];
  if (known?.customerNo) return { name: known.customer, number: known.customerNo };
  const site = words(String(email ?? "").split("@")[1]?.split(".").slice(0, -1).join(""));
  if (site.length < 4) return null;
  return [...customers].sort((a, b) => b.loads - a.loads).find((c) => { const first = words(c.name.split(/\s+-\s+|\(/)[0]); return first.length >= 4 && (first.startsWith(site) || site.startsWith(first)); }) ?? null;
}
