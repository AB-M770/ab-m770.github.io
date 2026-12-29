// The report engine: rows in, groups and totals out. Every number keeps the rows behind it.
import { round2 } from "./rules.js";

const num = (r, k) => (typeof r[k] === "number" ? r[k] : 0);
const sum = (k) => (rows) => round2(rows.reduce((t, r) => t + num(r, k), 0));
const share = (part, whole) => (rows) => {
  const w = rows.reduce((t, r) => t + num(r, whole), 0);
  return w > 0 ? round2((rows.reduce((t, r) => t + num(r, part), 0) / w) * 100) : null;
};
/** Rows with no value are left out rather than counted as zero. */
const average = (k) => (rows) => {
  const v = rows.map((r) => r[k]).filter((x) => typeof x === "number");
  return v.length ? round2(v.reduce((a, b) => a + b, 0) / v.length) : null;
};
const rate = (k) => (rows) => {
  const a = average(k)(rows);
  return a == null ? null : round2(a * 100);
};
/** Loads with no miles are left out of both sides, so they cannot distort the rate. */
const perMile = (k) => (rows) => {
  const withMiles = rows.filter((r) => num(r, "miles") > 0 && typeof r[k] === "number");
  const miles = withMiles.reduce((t, r) => t + num(r, "miles"), 0);
  return miles > 0 ? round2(withMiles.reduce((t, r) => t + num(r, k), 0) / miles) : null;
};

export const DIMENSIONS = [
  { key: "date", label: "Date" },
  { key: "ref", label: "Load" },
  { key: "customer", label: "Customer" },
  { key: "carrier", label: "Carrier" },
  { key: "lane", label: "Lane" },
  { key: "originState", label: "Origin state" },
  { key: "destState", label: "Destination state" },
  { key: "equipment", label: "Equipment" },
  { key: "border", label: "Border" },
  { key: "bookedBy", label: "Booked by" },
  { key: "status", label: "Order status" },
  { key: "billing", label: "Invoice status" },
];

/** A date is stored as days since 1970 so it can be sorted like any other number. */
export const MEASURES = [
  { key: "count", label: "Loads", format: "number", compute: (r) => r.length },
  { key: "revenue", label: "Revenue", format: "money", compute: sum("revenue") },
  { key: "cost", label: "Carrier cost", format: "money", compute: sum("cost") },
  { key: "margin", label: "Margin", format: "money", compute: sum("margin") },
  { key: "marginPct", label: "Margin %", format: "percent", compute: share("margin", "revenue") },
  { key: "avgMargin", label: "Average margin", format: "money", compute: average("margin") },
  { key: "revenueShare", label: "Share of revenue", format: "percent", compute: () => null },
  { key: "revenuePerMile", label: "Revenue per mile", format: "money", compute: perMile("revenue") },
  { key: "costPerMile", label: "Cost per mile", format: "money", compute: perMile("cost") },
  { key: "onTime", label: "On-time delivery", format: "percent", compute: rate("onTime") },
  { key: "chasers", label: "Check calls per load", format: "number", compute: average("chasers") },
  { key: "lastUsed", label: "Last used", format: "date", compute: (rows) => {
    const days = rows.map((r) => (typeof r.date === "string" ? Date.parse(`${r.date}T00:00:00Z`) / 86_400_000 : NaN)).filter(Number.isFinite);
    return days.length ? Math.max(...days) : null;
  } },
];

export function dateBucket(iso, grain) {
  const day = iso.slice(0, 10);
  if (grain === "month")
    return day.slice(0, 7);
  if (grain === "day")
    return day;
  const d = new Date(`${day}T00:00:00Z`);
  d.setUTCDate(d.getUTCDate() - ((d.getUTCDay() + 6) % 7));
  return d.toISOString().slice(0, 10);
}
/** First day included, as YYYY-MM-DD, or null for everything. */
export function rangeStart(range, today) {
  if (range === "all")
    return null;
  if (range === "ytd")
    return `${today.slice(0, 4)}-01-01`;
  const d = new Date(`${today}T00:00:00Z`);
  if (range === "12m")
    d.setUTCFullYear(d.getUTCFullYear() - 1);
  else
    d.setUTCDate(d.getUTCDate() - (range === "30d" ? 30 : 90));
  return d.toISOString().slice(0, 10);
}
export function runReport(all, config, today) {
  const measures = MEASURES.filter((m) => config.measures.includes(m.key));
  const start = rangeStart(config.range, today);
  const rows = all.filter((r) => {
    if (start && (typeof r.date !== "string" || r.date.slice(0, 10) < start))
      return false;
    return Object.entries(config.filters).every(([k, v]) => !v || String(r[k] ?? "None") === v);
  });
  const allRevenue = rows.reduce((t, r) => t + num(r, "revenue"), 0);
  const evaluate = (rs) => Object.fromEntries(measures.map((m) => [m.key,
    // A share needs the whole report, not just its own rows.
    m.key === "revenueShare" ? (allRevenue > 0 ? round2((rs.reduce((t, r) => t + num(r, "revenue"), 0) / allRevenue) * 100) : null) : m.compute(rs),
  ]));
  const buckets = new Map();
  for (const r of rows) {
    const raw = r[config.groupBy];
    const key = raw == null || raw === "" ? "None" : config.groupBy === "date" ? dateBucket(String(raw), config.grain) : String(raw);
    const bucket = buckets.get(key);
    if (bucket)
      bucket.push(r);
    else
      buckets.set(key, [r]);
  }
  const groups = [...buckets].map(([key, rs]) => ({ key, values: evaluate(rs), rows: rs }));
  if (config.groupBy === "date")
    groups.sort((a, b) => a.key.localeCompare(b.key));
  else
    groups.sort((a, b) => (b.values[config.sort] ?? -Infinity) - (a.values[config.sort] ?? -Infinity) || a.key.localeCompare(b.key));
  return { groups, totals: evaluate(rows), rows };
}

/** Cells that start with a formula character are quoted so a spreadsheet does not run them. */
export function toCsv(header, body) {
  const cell = (v) => {
    if (v == null)
      return "";
    if (typeof v === "number")
      return String(v);
    const safe = /^[=+\-@\t\r]/.test(v) ? `'${v}` : v;
    return /[",\n\r]/.test(safe) ? `"${safe.replace(/"/g, '""')}"` : safe;
  };
  return [header, ...body].map((r) => r.map(cell).join(",")).join("\r\n");
}

export const RANGES = [["30d", "Last 30 days"], ["90d", "Last 90 days"], ["ytd", "This year"], ["12m", "Last 12 months"], ["all", "All history"]];
const base = { filters: {}, grain: "week" };
export const STARTER_REPORTS = [
  { name: "Revenue and margin by week", about: "Which way are we heading?", config: { ...base, groupBy: "date", measures: ["margin", "revenue", "marginPct", "count"], range: "90d", sort: "margin" } },
  { name: "Margin by load", about: "What did each load sell for, cost and make?", config: { ...base, groupBy: "ref", measures: ["margin", "revenue", "cost", "marginPct"], range: "30d", sort: "margin" } },
  { name: "Margin by customer", about: "Who makes us money, and how much rides on one?", config: { ...base, groupBy: "customer", measures: ["margin", "revenue", "revenueShare", "marginPct", "count"], range: "90d", sort: "margin" } },
  { name: "Margin by lane", about: "What should we price up or chase?", config: { ...base, groupBy: "lane", measures: ["margin", "revenuePerMile", "costPerMile", "marginPct", "count"], range: "12m", sort: "margin" } },
  { name: "Carrier scorecard", about: "Who do we lean on, and what do they cost?", config: { ...base, groupBy: "carrier", measures: ["count", "cost", "costPerMile", "onTime", "chasers"], range: "12m", sort: "count" } },
  { name: "Carriers by last use", about: "When did we last use each carrier?", config: { ...base, groupBy: "carrier", measures: ["lastUsed", "count"], range: "all", sort: "lastUsed" } },
  { name: "Invoice status", about: "What money is still on the desk?", config: { ...base, groupBy: "billing", measures: ["revenue", "count"], range: "90d", sort: "revenue" } },
  { name: "Booked by", about: "Who booked what, and at what margin?", config: { ...base, groupBy: "bookedBy", measures: ["margin", "revenue", "marginPct", "count"], range: "90d", sort: "margin" } },
];

/** A saved or Claude-written report is only used with keys that exist, so a bad one cannot break the page. */
export function cleanConfig(c) {
  const dim = (k) => DIMENSIONS.some((d) => d.key === k);
  const groupBy = dim(c?.groupBy) ? c.groupBy : "customer";
  const measures = [...new Set(Array.isArray(c?.measures) ? c.measures : [])].filter((k) => MEASURES.some((m) => m.key === k)).slice(0, 6);
  if (!measures.length) measures.push("margin");
  const filters = Object.fromEntries(Object.entries(c?.filters ?? {}).filter(([k, v]) => dim(k) && typeof v === "string" && v));
  return {
    groupBy, measures, filters,
    grain: ["day", "week", "month"].includes(c?.grain) ? c.grain : "week",
    range: RANGES.some(([k]) => k === c?.range) ? c.range : "90d",
    sort: measures.includes(c?.sort) ? c.sort : measures[0],
  };
}

const text = (v) => (v == null || v === "" ? null : String(v));
/**
 * One row per order. Money comes from Full Circle's order report. On-time and check calls come from the
 * loads worked here, matched by order number, so older orders leave those two blank.
 */
export function reportRows(history, loads) {
  const worked = new Map(loads.map((l) => [String(l.ref), l]));
  // A customer can be spelled two ways in Full Circle, so everyone with the same number gets the newest spelling.
  const names = new Map([...history].sort((a, b) => String(a.date).localeCompare(String(b.date))).filter((h) => h.customerNo && h.customer).map((h) => [h.customerNo, h.customer]));
  const named = (r) => names.get(r.customerNo) ?? text(r.customer);
  const rows = history.map((h) => {
    const l = worked.get(String(h.ref));
    worked.delete(String(h.ref));
    return { ...h, ref: String(h.ref), customer: named(h), onTime: onTime(l), chasers: l ? l.chasers : null };
  });
  for (const l of worked.values()) {
    // An order with no truck yet is not business done, so it stays out of the money.
    if (l.status === "cancelled" || l.status === "booked") continue;
    const priced = l.sell != null && l.buy != null;
    rows.push({
      ref: String(l.ref), date: text(l.deliveredAt ?? l.deliverAt ?? l.pickupAt ?? l.createdAt)?.slice(0, 10) ?? null,
      customer: named(l), carrier: text(l.carrier), lane: l.lane, originState: text(l.originState), destState: text(l.destState),
      equipment: text(l.equipment), border: l.border, bookedBy: text(l.bookedBy), status: l.statusLabel, billing: "Not in the order report yet",
      revenue: l.sell ?? null, cost: l.buy ?? null, margin: priced ? round2(l.sell - l.buy) : null, miles: l.miles ?? null,
      onTime: onTime(l), chasers: l.chasers,
    });
  }
  return rows;
}
function onTime(l) {
  const at = l?.arrivedDeliveryAt ?? l?.deliveredAt;
  return at && l.deliverAt ? (new Date(at) <= new Date(l.deliverAt) ? 1 : 0) : null;
}
