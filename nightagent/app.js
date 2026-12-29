// NightAgent: the page. State lives in S (what this person is doing) and D (what the team shares).
import { html as x, render } from "./vendor/preact-htm.js";
import {
  COUNTRIES, EQUIPMENT_LABEL, formatDuration, formatInZone, guessTimeZone, HOME_TZ, LOAD_STATUS_LABEL, minutesBetween, MOVING_STATUSES, NEXT_STATUS,
  SERVICE_LABEL, utcToZoned, zonedToUtc,
} from "./rules.js";
import { applyUpdate, assess, byRisk, checkCallSubject, checkCallTemplate, mergeLoad, RISKS, syncAge } from "./load.js";
import { cleanConfig, DIMENSIONS, MEASURES, RANGES, reportRows, runReport, STARTER_REPORTS, toCsv } from "./report.js";
import { readQuestion, readReply, writeCheckCall } from "./claude.js";
import { composeLink, isEmail, repliesLink } from "./mail.js";
import { connect } from "./platform.js";
import { makeInbox } from "./inbox.js";

const S = { risk: null, find: "", forms: {}, report: { name: STARTER_REPORTS[0].name, config: STARTER_REPORTS[0].config }, drill: null, ask: "", replies: {}, editing: null, updating: null, notify: false };
const D = { state: "starting", user: undefined, docs: new Map(), loads: [], carriers: {}, notes: [], saved: [], sync: null, history: null, historyState: "idle", me: null, people: {} };
let P = null; // the platform: sign-in, shared data and Claude
let claude = null;
const busy = new Set();

// ---------- small helpers ----------
const $ = (id) => document.getElementById(id);
const nowIso = () => new Date().toISOString();
const newId = () => `${Date.now().toString(36)}${Math.random().toString(36).slice(2, 7)}`;
const slug = (s) => String(s).trim().toLowerCase().replace(/[^a-z0-9]+/g, "-").replace(/^-|-$/g, "").slice(0, 80);
const today = () => utcToZoned(new Date(), HOME_TZ).slice(0, 10);
const who = (id) => (id === "claude" ? "Claude" : id === "sync" ? "Full Circle" : id && id === D.me ? "You" : D.people[id]?.name || "Someone");
const ago = (at) => { const m = minutesBetween(at, new Date()); return m < 1 ? "just now" : `${formatDuration(m)} ago`; };
function when(at, tz = HOME_TZ) {
  if (!at) return "Not set";
  const day = (d) => utcToZoned(d, tz).slice(0, 10);
  const near = { [day(Date.now())]: "Today", [day(Date.now() + 86_400_000)]: "Tomorrow", [day(Date.now() - 86_400_000)]: "Yesterday" }[day(at)];
  return near ? `${near} ${formatInZone(at, tz, false)}` : formatInZone(at, tz);
}
let toastTimer;
function toast(text) { $("toast").textContent = text; clearTimeout(toastTimer); toastTimer = setTimeout(() => ($("toast").textContent = ""), 6000); }
/** Runs one action at a time per key and shows a failure as a sentence. */
async function act(key, fn) {
  if (busy.has(key)) return;
  busy.add(key); draw();
  try { await fn(); } catch (e) { console.warn(e); toast(sayError(e)); } finally { busy.delete(key); draw(); }
}
function sayError(e) {
  return {
    no_access: "This account isn't on the NightAgent team list, so it can't change anything. Ask the owner to add you.",
    offline: "There's no connection right now, so this didn't save. Try again when you're back online.",
    exists: "That's already there.",
    failed: "That didn't save. Try again.",
  }[e?.code] ?? e?.message ?? "That didn't work. Try again.";
}
const form = (key, start = {}) => (S.forms[key] ??= { ...start });
const closeForm = (key) => { delete S.forms[key]; };

/** A labelled field bound to S.forms, so typed text survives redraws and new versions. */
function F({ f, n, l, hint, type = "text", options, cls = "", ...rest }) {
  const v = form(f)[n] ?? "";
  const set = (e) => { form(f)[n] = e.target.value; draw(); };
  const id = `f-${slug(f)}-${n}`;
  const input = options ? x`<select id=${id} value=${v} onChange=${set} ...${rest}>${options.map(([k, t]) => x`<option value=${k} selected=${k === v}>${t}</option>`)}</select>`
    : type === "area" ? x`<textarea id=${id} value=${v} onInput=${set} ...${rest}></textarea>`
    : x`<input id=${id} type=${type} value=${v} onInput=${set} autocomplete="off" ...${rest} />`;
  return x`<label class=${cls} for=${id}>${l}${input}${hint && x`<small>${hint}</small>`}</label>`;
}
const Btn = ({ k, on, cls = "", children, off, ...rest }) => x`<button type="button" class=${cls} disabled=${off || (k && busy.has(k))} onClick=${on} ...${rest}>${children}</button>`;
const Tag = ({ risk }) => x`<span class="tag ${risk} ${{ late: "bad", risk: "warn", quiet: "warn", ok: "good" }[risk] ?? "soft"}">${RISKS.find((r) => r.key === risk).label}</span>`;

// The Inbox is its own file. It gets the page's helpers, and P as a function because it isn't connected yet.
const inbox = makeInbox({ S, D, P: () => P, busy, F, Btn, form, closeForm, act, draw, go, toast, when, ago, who });

// ---------- saving ----------
const entry = (kind, text, extra = {}) => ({ [newId()]: { at: nowIso(), by: D.me ?? null, kind, text, ...extra } });
const saveLoad = (l, patch, log) => P.db.merge(`loads/${l.id}`, { ...patch, ...(log ? { log } : {}) });

/** A carrier's contact is remembered, so the next load with them already has it. */
async function rememberCarrier(l) {
  const id = slug(l.carrier ?? "");
  if (!id || !(l.carrierEmail || l.carrierPhone || l.carrierContact)) return;
  const have = D.carriers[id] ?? {};
  const next = { name: l.carrier, contact: l.carrierContact || have.contact || null, email: l.carrierEmail || have.email || null, phone: l.carrierPhone || have.phone || null };
  if (["contact", "email", "phone"].every((k) => (have[k] ?? null) === next[k])) return;
  await P.db.merge(`carriers/${id}`, next);
}

// ---------- loads ----------
function rebuild() {
  D.loads = [...D.docs].map(([id, doc]) => {
    const l = mergeLoad(id, doc);
    const c = D.carriers[slug(l.carrier ?? "")];
    if (c) { l.carrierEmail ??= c.email; l.carrierPhone ??= c.phone; l.carrierContact ??= c.contact; }
    return l;
  });
}
const view = () => D.loads.map((l) => ({ l, ...assess(l) })).sort(byRisk);
const lastAsk = (l) => { const e = l.log.find((x) => x.kind === "sent"); return e && (!l.lastUpdateAt || e.at > l.lastUpdateAt) ? e : null; };
/** A load to write to now: an update is due and nobody has asked in the last 15 minutes. */
const toChase = (v) => v.due && (!lastAsk(v.l) || minutesBetween(lastAsk(v.l).at, new Date()) >= 15);

function timer(v) {
  const { call, l } = v;
  const asked = lastAsk(l);
  if (asked) return x`<span class="strong">Asked ${ago(asked.at)}</span>`;
  if (call.state === "none") return "";
  if (call.state === "overdue") return x`<span class="warn strong">${formatDuration(call.minutesLeft)} overdue</span>`;
  return x`<span class=${call.state === "soon" ? "strong" : "soft"}>Check in ${formatDuration(call.minutesLeft)}</span>`;
}
/** The reason that matters most: a missed time before a quiet truck. */
const why = (v) => (v.alerts.find((a) => a.code.startsWith("late")) ?? v.alerts[0])?.text ?? v.l.doubts[0] ?? null;

function LoadRow({ v }) {
  const { l, risk, stop } = v;
  return x`<li>
    <div><button class="open" onClick=${() => go(`load-${l.id}`)}>${l.ref} ${l.lane}</button>
      <span class="soft small">${[l.customer, l.carrier ?? (l.status === "booked" ? null : "No carrier on file"), l.driverName].filter(Boolean).join(" · ")}</span></div>
    <div class="stop"><span>${stop.name} ${stop.at ? when(stop.at, stop.tz) : "time not set"}</span>
      <span class="soft small">${l.etaAt && l.status !== "booked" && risk !== "done" ? `ETA ${when(l.etaAt, stop.tz)}` : l.statusLabel}</span></div>
    <div class="last"><span>${l.location ? `${l.location}${l.milesToGo != null ? `, ${l.milesToGo} mi to go` : ""}` : l.status === "booked" ? (l.carrier ? "Carrier set, not dispatched" : "Needs a carrier") : "No position yet"}</span>
      <span class="small ${risk === "late" ? "bad" : risk === "risk" || risk === "quiet" ? "warn" : "soft"}">${why(v) ?? (l.lastUpdateAt ? `Updated ${ago(l.lastUpdateAt)}` : l.statusLabel)}</span></div>
    <div class="timer small"><${Tag} risk=${risk} /><span>${timer(v)}</span></div>
  </li>`;
}

function SyncNote() {
  const s = syncAge(D.sync);
  if (s.state === "never") return x`<span class="soft small">Full Circle isn't connected yet. Loads here were added by the team.</span>`;
  const at = `Full Circle as of ${when(D.sync.at)}`;
  const off = D.sync.tracking === false && x`<br /><span class="small strong">Live truck tracking is off. Watch moving loads in Full Circle.</span>`;
  const missed = D.sync.missed;
  if (s.state === "fresh" && missed) return x`<span class="warn small strong">${at}, but ${missed} ${missed === 1 ? "load" : "loads"} couldn't be read. Check Full Circle.</span>`;
  if (s.state === "fresh") return x`<span class="soft small">${at}. Updates people log here show at once.${off}</span>`;
  return x`<span class="warn small strong">${at}, ${formatDuration(s.minutes)} old.${s.state === "failed" ? " The last refresh failed." : ""} Newer changes there won't show here.${off}</span>`;
}

function Board() {
  const all = view();
  const counts = Object.fromEntries(RISKS.map((r) => [r.key, all.filter((v) => v.risk === r.key).length]));
  const need = counts.late + counts.risk + counts.quiet;
  const moving = all.filter((v) => MOVING_STATUSES.includes(v.l.status)).length;
  const q = S.find.trim().toLowerCase();
  const shown = all.filter((v) => (S.risk ? v.risk === S.risk : v.risk !== "done" && v.risk !== "old"))
    .filter((v) => !q || [v.l.ref, v.l.customer, v.l.customerRef, v.l.carrier, v.l.driverName, v.l.lane].some((t) => String(t ?? "").toLowerCase().includes(q)))
    .slice(0, 200);
  const chase = all.filter(toChase);
  return x`<div class="head"><div>
      <h1>${need ? `${need} ${need === 1 ? "load needs" : "loads need"} you` : counts.blind ? `${counts.blind} ${counts.blind === 1 ? "load is" : "loads are"} moving without tracking` : moving ? "Every moving load is on time" : "No loads are moving"}</h1>
      <${SyncNote} /></div>
      <div class="row"><${Btn} cls="go" on=${() => startEdit(null)}>Add a load<//></div></div>
    ${D.state === "slow" && x`<p class="note warn">The team's data is taking a while to arrive. What you see may be out of date.</p>`}
    ${S.editing === "new" && x`<${EditLoad} />`}
    <div class="risks" role="group" aria-label="Show loads by risk">${RISKS.map((r) => x`<button type="button" class=${counts[r.key] ? "" : "none"} aria-pressed=${S.risk === r.key} onClick=${() => { S.risk = S.risk === r.key ? null : r.key; draw(); }}><b class=${counts[r.key] ? { late: "bad", risk: "warn", quiet: "warn" }[r.key] ?? "" : ""}>${counts[r.key]}</b><span class="small">${r.label}</span></button>`)}</div>
    <div class="cols board"><div class="stack2">
      ${chase.length > 0 && x`<${ChaseQueue} items=${chase} />`}
      <section class="panel" aria-label="Loads"><header><h2>${S.risk ? RISKS.find((r) => r.key === S.risk).label : "Active loads"}</h2>
        <input id="find" type="search" style="max-width:300px" placeholder="Order, customer, carrier, city" aria-label="Find a load" value=${S.find} onInput=${(e) => { S.find = e.target.value; draw(); }} /></header>
        ${shown.length ? x`<ul class="loads">${shown.map((v) => x`<${LoadRow} key=${v.l.id} v=${v} />`)}</ul>`
        : x`<div class="in"><p>${D.state === "loading" ? "Loading the team's loads…" : q ? `Nothing matches "${S.find}".` : S.risk ? "None right now." : "No active loads. Add one with its Full Circle order number, and NightAgent starts the check-call clock."}</p></div>`}</section>
    </div><${Notes} /></div>`;
}

// ---------- check calls ----------
function startCall(l) {
  const f = form(`call:${l.id}`, { to: l.carrierEmail ?? "", body: null, by: "template", draft: null });
  // Standard wording nobody has touched keeps up with the load.
  if (f.by === "template" && f.body === f.draft) f.body = f.draft = checkCallTemplate(l);
  return f;
}
async function draftWithClaude(l) {
  const f = startCall(l);
  const before = f.body;
  const d = await writeCheckCall(claude, l);
  if (S.forms[`call:${l.id}`]?.body !== before) return; // someone kept typing: their words win
  Object.assign(f, { body: d.body, draft: d.body, by: d.by });
  if (d.by === "template") toast(`Claude couldn't write the one for ${l.ref}, so the standard wording is there.`);
}
/** Checked again just before Gmail opens, because two people can have the same load up. */
async function beforeSending(l) {
  const f = startCall(l);
  const doc = await P.db.get(`loads/${l.id}`);
  const last = doc && lastAsk(mergeLoad(l.id, doc));
  if (last && last.at > f.openedAt) toast(`${who(last.by)} already sent a check call ${ago(last.at)}. Don't send this one too.`);
}
async function recordSent(l, f, how = "email") {
  const wording = how !== "email" ? how : f.body.trim() === f.draft.trim() ? "as drafted" : "edited";
  const text = how === "email" ? `Check call emailed to ${f.to.trim()}` : "Asked the carrier for an update by phone or text";
  const carrierEmail = how === "email" ? f.to.trim() : null;
  await saveLoad(l, carrierEmail ? { carrierEmail } : {},
    entry("sent", text, how === "email" ? { body: f.body, draftedBy: f.by, wording } : { wording: "by phone or text" }));
  closeForm(`call:${l.id}`);
  if (carrierEmail) await rememberCarrier({ ...l, carrierEmail });
}

function CallForm({ l }) {
  const f = startCall(l);
  f.openedAt ??= nowIso();
  const k = `call:${l.id}`;
  const ready = isEmail(f.to) && f.body.trim();
  return x`<div class="in">
    <${F} f=${k} n="to" l="To" type="email" placeholder="dispatch@carrier.com" />
    <${F} f=${k} n="body" l=${f.by === "claude" ? "Message, written by Claude" : "Message, standard wording"} type="area" rows="7" />
    <div class="row">
      ${ready ? x`<a class="btn go" target="_blank" rel="noopener" href=${composeLink(D.user?.email, { to: f.to, subject: checkCallSubject(l), body: f.body })} onClick=${() => { f.sending = true; beforeSending(l).catch(console.warn); draw(); }}>Open in my Gmail</a>`
        : x`<button type="button" class="go" onClick=${() => toast(isEmail(f.to) ? "The message is empty." : "Add the carrier's email address first.")}>Open in my Gmail</button>`}
      ${claude && x`<${Btn} k=${`draft:${l.id}`} on=${() => act(`draft:${l.id}`, () => draftWithClaude(l))}>${busy.has(`draft:${l.id}`) ? "Claude is writing…" : "Have Claude write it"}<//>`}
      <${Btn} k=${`out:${l.id}`} on=${() => act(`out:${l.id}`, () => recordSent(l, f, "outside"))}>I called or texted instead<//>
      ${l.carrierPhone && x`<a href=${`tel:${l.carrierPhone}`}>${l.carrierPhone}</a>`}
    </div>
    ${f.sending && x`<div class="note row"><span class="strong">Did you press Send in Gmail?</span>
      <${Btn} cls="go" k=${`sent:${l.id}`} on=${() => act(`sent:${l.id}`, async () => { await recordSent(l, f); toast(`Logged. NightAgent is waiting on ${l.carrier ?? "the carrier"}.`); })}>Yes, it's sent<//><${Btn} on=${() => { f.sending = false; draw(); }}>Not yet<//></div>`}
    </div>`;
}

function ChaseQueue({ items }) {
  const loads = items.map((v) => v.l);
  return x`<section class="panel" aria-label="Check calls to send"><header><div><h2>${items.length} check ${items.length === 1 ? "call" : "calls"} to send</h2><p class="soft small">Nothing goes to a carrier until you press Send in Gmail.</p></div>
    ${claude && x`<${Btn} k="draftall" on=${() => act("draftall", async () => { for (const l of loads.slice(0, 12)) { await draftWithClaude(l); draw(); } })}>${busy.has("draftall") ? "Claude is writing…" : items.length > 1 ? "Have Claude write them" : "Have Claude write it"}<//>`}</header>
    ${items.slice(0, 12).map((v) => x`<details key=${v.l.id} open=${items.length === 1} style="border-bottom:1px solid var(--line)"><summary style="padding:12px 14px;cursor:pointer"><span class="strong">${v.l.ref} ${v.l.lane}</span> <span class="soft small">${v.l.carrier ?? "No carrier on file"}. ${why(v) ?? "Update due soon"}</span></summary><${CallForm} l=${v.l} /></details>`)}
  </section>`;
}

// ---------- replies ----------
/** Fills in the update form from what the carrier wrote. Nothing is saved until a person confirms. */
async function fillFrom(l, text) {
  const r = await readReply(claude, text, l);
  const tz = l.status === "dispatched" ? l.originTz : l.destTz;
  S.replies[l.id] = { text, reading: r };
  S.updating = l.id;
  S.forms[`up:${l.id}`] = { location: r.location ?? "", milesToGo: r.milesToGo ?? "", eta: r.etaAt ? utcToZoned(r.etaAt, tz) : "", status: r.status && r.status !== l.status ? r.status : "", note: "", at: "" };
}
function readUpdate(l) {
  const f = form(`up:${l.id}`);
  const tz = (f.status || l.status) === "dispatched" ? l.originTz : l.destTz;
  const miles = String(f.milesToGo ?? "").trim();
  if (miles && !/^\d{1,5}$/.test(miles)) throw new Error("Miles to go should be a whole number.");
  return {
    location: f.location?.trim() || null, milesToGo: miles ? Number(miles) : null, etaAt: f.eta ? zonedToUtc(f.eta, tz) : null, status: f.status || null, note: f.note?.trim() || null,
    at: f.at ? zonedToUtc(f.at, HOME_TZ) : null,
  };
}
async function saveUpdate(l) {
  const u = readUpdate(l);
  const reply = S.replies[l.id];
  const done = applyUpdate(l, u);
  await saveLoad(l, done.set,
    entry(done.set.status ? "status" : "update", done.text, { ...(done.doubts.length ? { doubts: done.doubts } : {}), ...(reply ? { source: `Carrier's message, read by ${reply.reading.by === "claude" ? "Claude" : "NightAgent"}` } : {}) }));
  closeForm(`up:${l.id}`); closeForm(`call:${l.id}`); delete S.replies[l.id]; S.updating = null;
  toast(done.doubts.length ? `Saved, and marked at risk: ${done.doubts[0]}` : "Update saved.");
}

function UpdateForm({ l }) {
  const k = `up:${l.id}`;
  const f = form(k);
  const reply = S.replies[l.id];
  const toPickup = (f.status || l.status) === "dispatched";
  let odd = [];
  try { odd = applyUpdate(l, readUpdate(l)).doubts; } catch { /* the form isn't ready to check yet */ }
  const ahead = ["at_pickup", "in_transit", "at_delivery", "delivered"].filter((s) => Object.keys(LOAD_STATUS_LABEL).indexOf(s) > Object.keys(LOAD_STATUS_LABEL).indexOf(l.status));
  return x`<div class="in">
    ${reply && x`<div class="note ${reply.reading.needsPerson ? "warn" : ""}"><p class="small soft">Pasted message, read by ${reply.reading.by === "claude" ? "Claude" : "NightAgent"}. Check it before you save.</p>
      <p class="said">${reply.text.slice(0, 1500)}</p>
      ${reply.reading.needsPerson && x`<p class="warn strong">Read this one yourself. ${reply.reading.by === "claude" ? reply.reading.summary : ""}</p>`}</div>`}
    <div class="grid">
      <${F} f=${k} n="location" l="Where is the truck?" placeholder="Tulsa, OK" />
      <${F} f=${k} n="milesToGo" l="Miles to go" inputmode="numeric" />
      <${F} f=${k} n="eta" l=${`ETA to ${toPickup ? "pickup" : "delivery"}`} type="datetime-local" hint=${`In ${zoneName(toPickup ? l.originTz : l.destTz)} time`} />
      <${F} f=${k} n="status" l="New status" options=${[["", `Still ${l.statusLabel.toLowerCase()}`], ...ahead.map((s) => [s, LOAD_STATUS_LABEL[s]])]} />
      <${F} f=${k} n="at" l="When was this true?" type="datetime-local" hint="Eastern time. Blank means now" />
      <${F} f=${k} n="note" l="Note" cls="wide" /></div>
    ${odd.map((d) => x`<p class="note warn">${d}</p>`)}
    <div class="row"><${Btn} k=${`save:${l.id}`} cls="go" on=${() => act(`save:${l.id}`, () => saveUpdate(l))}>${reply ? "Confirm and save" : "Save update"}<//>
      <${Btn} on=${() => { closeForm(k); delete S.replies[l.id]; S.updating = null; draw(); }}>Cancel<//></div></div>`;
}
const zoneName = (tz) => new Intl.DateTimeFormat("en-US", { timeZone: tz, timeZoneName: "short" }).formatToParts(new Date()).find((p) => p.type === "timeZoneName")?.value ?? tz;

// ---------- one load ----------
function LoadPage({ id }) {
  const l = D.loads.find((y) => y.id === id);
  if (!l) return x`<p>${D.state === "loading" ? "Loading…" : "This load isn't here any more."} <a href="#board">Back to the board</a></p>`;
  const v = { l, ...assess(l) };
  const moving = MOVING_STATUSES.includes(l.status);
  const steps = ["booked", "dispatched", "at_pickup", "in_transit", "at_delivery", "delivered"];
  const at = steps.indexOf(l.status);
  const next = NEXT_STATUS[l.status];
  const asked = lastAsk(l);
  const quiet = asked ? minutesBetween(asked.at, new Date()) : 0;
  const money = (n) => (n == null ? "Not set" : fmt(n, "money"));
  return x`<p><a href="#board">Back to the board</a></p>
    <div class="head"><div><h1>${l.ref} ${l.lane}</h1><p class="soft">${[l.customer, SERVICE_LABEL[l.service], EQUIPMENT_LABEL[l.equipment] ?? l.equipment, l.border !== "Domestic" && `${l.border} border`].filter(Boolean).join(" · ")}</p></div>
      <div class="row"><${Tag} risk=${v.risk} />${timer(v)}</div></div>
    ${[...v.alerts.map((a) => ({ t: a.text, c: a.severity === "critical" ? "bad" : "warn" })), ...(v.risk === "done" ? [] : l.doubts.map((t) => ({ t, c: "warn" })))].map((a) => x`<p class="note ${a.c}">${a.t}</p>`)}
    ${asked && quiet >= 10 && x`<p class="note warn">No reply for ${formatDuration(quiet)}. ${quiet < 20 ? "Call the driver" : "Call the carrier's dispatcher"}${quiet < 20 ? (l.driverPhone ? ` at ${l.driverPhone}` : ". There's no driver phone on this load") : l.carrierPhone ? ` at ${l.carrierPhone}` : ". There's no dispatcher phone on this load"}.</p>`}
    ${at >= 0 && x`<ol class="steps">${steps.map((s, i) => x`<li class="${i <= at ? "on" : ""} ${i === at ? "now" : ""}">${i === 0 && at > 0 ? "Booked" : LOAD_STATUS_LABEL[s]}</li>`)}</ol>`}
    ${S.editing === l.id && x`<${EditLoad} l=${l} />`}
    <div class="cols load"><div class="stack2">
      ${moving && x`<section class="panel"><header><h2>Latest from the road</h2><div class="row">
          ${next && x`<${Btn} k=${`next:${l.id}`} on=${() => act(`next:${l.id}`, async () => { const u = applyUpdate(l, { status: next }); await saveLoad(l, u.set, entry("status", u.text)); toast(`${l.ref}: ${LOAD_STATUS_LABEL[next]}`); })}>${LOAD_STATUS_LABEL[next]} now<//>`}
          ${S.updating !== l.id && x`<${Btn} cls="go" on=${() => { S.updating = l.id; draw(); }}>Log an update<//>`}</div></header>
        <div class="in"><dl><div><dt>Position</dt><dd>${l.location ?? "None yet"}${l.milesToGo != null ? `, ${l.milesToGo} mi to go` : ""}</dd></div><div><dt>ETA</dt><dd>${l.etaAt ? when(l.etaAt, v.stop.tz) : "None yet"}</dd></div><div><dt>Last update</dt><dd>${l.lastUpdateAt ? ago(l.lastUpdateAt) : "None yet"}</dd></div></dl></div>
        ${S.updating === l.id && x`<${UpdateForm} l=${l} />`}</section>
      <section class="panel"><header><h2>Ask the carrier</h2></header>
        ${S.forms[`call:${l.id}`] ? x`<${CallForm} l=${l} />` : x`<div class="in"><div class="row"><${Btn} on=${() => { startCall(l); if (claude) act(`draft:${l.id}`, () => draftWithClaude(l)); draw(); }}>Write a check call<//>
<a class="btn" target="_blank" rel="noopener" href=${repliesLink(D.user?.email, l.ref)}>Find replies in my Gmail</a></div></div>`}
        <details style="border-top:1px solid var(--line)"><summary style="padding:12px 14px;cursor:pointer">Paste a text or email from the carrier</summary><div class="in"><${F} f=${`paste:${l.id}`} n="text" l="Message" type="area" />
          <div class="row"><${Btn} k=${`paste:${l.id}`} on=${() => act(`paste:${l.id}`, async () => { const t = form(`paste:${l.id}`).text?.trim(); if (!t) throw new Error("Paste the message first."); await fillFrom(l, t); closeForm(`paste:${l.id}`); })}>${busy.has(`paste:${l.id}`) ? "Reading…" : "Read it"}<//></div></div></details></section>`}
      <section class="panel"><header><h2>History</h2></header><div class="in">
        <div class="row" style="flex-wrap:nowrap;align-items:end"><div style="flex:1"><${F} f=${`note:${l.id}`} n="text" l="Add a note" /></div><${Btn} k=${`note:${l.id}`} on=${() => act(`note:${l.id}`, async () => { const t = form(`note:${l.id}`).text?.trim(); if (!t) throw new Error("Write the note first."); await saveLoad(l, {}, entry("note", t)); closeForm(`note:${l.id}`); })}>Add<//></div>
        ${l.log.length ? x`<ul class="log">${l.log.map((e) => x`<li key=${e.id}><span class="said">${e.text}</span>${(e.doubts ?? []).map((d) => x`<span class="warn small">${d}</span>`)}
          ${e.body && x`<details class="small"><summary>What was sent (${e.draftedBy === "claude" ? "Claude's draft" : "standard wording"}, ${e.wording})</summary><p class="said">${e.body}</p></details>`}
          <span class="soft small">${who(e.by)}, ${when(e.at)}${e.source ? `. ${e.source}` : ""}</span></li>`)}</ul>` : x`<p class="soft">Nothing logged yet.</p>`}</div></section>
    </div><div class="stack2">
      <section class="panel"><header><h2>Load details</h2><${Btn} on=${() => startEdit(l)}>Edit<//></header><div class="in"><dl>
        <div><dt>Pickup</dt><dd>${l.originName && x`${l.originName}<br />`}${l.origin}<br />${when(l.pickupAt, l.originTz)}</dd></div>
        <div><dt>Delivery</dt><dd>${l.destName && x`${l.destName}<br />`}${l.dest}<br />${when(l.deliverAt, l.destTz)}</dd></div>
        <div><dt>Carrier</dt><dd>${l.carrier ?? "Not set"}${l.carrierContact ? `, ${l.carrierContact}` : ""}</dd></div>
        <div><dt>Carrier contact</dt><dd>${l.carrierPhone ?? "No phone"}<br />${l.carrierEmail ?? "No email"}</dd></div>
        <div><dt>Driver</dt><dd>${l.driverName ?? "Not set"}<br />${l.driverPhone ?? "No phone"}</dd></div>
        <div><dt>Truck</dt><dd>${[l.unit && `Unit ${l.unit}`, l.plate && `Plate ${l.plate}`, l.vin && `VIN ${l.vin}`].filter(Boolean).join(", ") || "Not set"}</dd></div>
        <div><dt>Freight</dt><dd>${[l.pieces != null && `${l.pieces} pcs`, l.weightLbs != null && `${l.weightLbs.toLocaleString("en-US")} lb`, l.miles != null && `${l.miles} mi`].filter(Boolean).join(", ") || "Not set"}</dd></div>
        <div><dt>Customer reference</dt><dd>${l.customerRef ?? "Not set"}</dd></div>
        <div><dt>Sell and buy</dt><dd>${money(l.sell)} and ${money(l.buy)}${l.sell != null && l.buy != null ? `, ${money(l.sell - l.buy)} margin` : ""}</dd></div>
        <div><dt>Check calls</dt><dd>Every ${l.checkCallMinutes} min while rolling</dd></div>
      </dl></div></section></div></div>`;
}

// ---------- add and edit ----------
const TEAM_FIELDS = ["carrierContact", "carrierEmail", "carrierPhone", "driverName", "driverPhone", "unit", "vin", "plate", "checkCallMinutes"];
const OWN_FIELDS = ["customer", "customerRef", "service", "equipment", "originName", "originCity", "originState", "originCountry", "destName", "destCity", "destState", "destCountry", "carrier", "pieces", "weightLbs", "miles", "sell", "buy"];
const NUMBERS = ["pieces", "weightLbs", "miles", "sell", "buy", "checkCallMinutes"];
function startEdit(l) {
  S.editing = l ? l.id : "new";
  const f = Object.fromEntries([...TEAM_FIELDS, ...OWN_FIELDS].map((k) => [k, l?.[k] ?? ""]));
  S.forms[`edit:${S.editing}`] ??= { ...f, ref: l?.ref ?? "", service: l?.service ?? "ground_expedite", originCountry: l?.originCountry ?? "US", destCountry: l?.destCountry ?? "US", checkCallMinutes: l?.checkCallMinutes ?? 60,
    pickup: l?.pickupAt ? utcToZoned(l.pickupAt, l.originTz) : "", deliver: l?.deliverAt ? utcToZoned(l.deliverAt, l.destTz) : "", dispatched: l && l.status !== "booked" ? "yes" : "no" };
  draw();
  $("app").querySelector(".edit")?.scrollIntoView({ block: "nearest" });
}
async function saveEdit(l) {
  const k = `edit:${l?.id ?? "new"}`;
  const f = form(k);
  const fields = l?.fromFullCircle ? TEAM_FIELDS : [...OWN_FIELDS, ...TEAM_FIELDS];
  const out = {};
  for (const n of fields) {
    const t = String(f[n] ?? "").trim();
    if (!NUMBERS.includes(n)) { out[n] = t || null; continue; }
    const num = t ? Number(t.replace(/[$,]/g, "")) : null;
    if (num != null && !(num >= 0 && num < 1e7)) throw new Error(`"${t}" isn't a number NightAgent can use.`);
    out[n] = num;
  }
  if (out.carrierEmail && !isEmail(out.carrierEmail)) throw new Error("The carrier's email address doesn't look right.");
  out.checkCallMinutes = Math.min(1440, Math.max(10, out.checkCallMinutes || 60));
  let id = l?.id;
  if (!l?.fromFullCircle) {
    if (!out.originCity || !out.originState || !out.destCity || !out.destState) throw new Error("Add the city and state for the pickup and the delivery.");
    out.originState = out.originState.toUpperCase(); out.destState = out.destState.toUpperCase();
    Object.assign(out, { originTz: guessTimeZone(out.originState, out.originCountry), destTz: guessTimeZone(out.destState, out.destCountry) });
    out.pickupAt = f.pickup ? zonedToUtc(f.pickup, out.originTz).toISOString() : null;
    out.deliverAt = f.deliver ? zonedToUtc(f.deliver, out.destTz).toISOString() : null;
    if (out.pickupAt && out.deliverAt && out.deliverAt <= out.pickupAt) throw new Error("The delivery time is before the pickup time.");
    const rolling = f.dispatched === "yes";
    if (rolling && !out.carrier) throw new Error("Add the carrier before you mark it dispatched.");
    if (!l) {
      const ref = f.ref.trim();
      if (!slug(ref)) throw new Error("Add the order number.");
      id = `o-${slug(ref)}`; // the same id Full Circle's copy will use, so the two become one load
      if (D.docs.has(id)) throw new Error(`Load ${ref} is already on the board.`);
      const t = nowIso();
      await P.db.create(`loads/${id}`, { ref, ...out, status: rolling ? "dispatched" : "booked", dispatchedAt: rolling ? t : null, createdAt: t, bookedBy: null, log: entry("created", rolling ? "Added, already dispatched" : "Added, needs a carrier") });
    } else if (l.status === "booked" && rolling) Object.assign(out, { status: "dispatched", dispatchedAt: nowIso() });
  }
  if (l) {
    const changed = Object.keys(out).filter((n) => (out[n] ?? null) !== (l[n] ?? null));
    if (changed.length) await saveLoad(l, Object.fromEntries(changed.map((n) => [n, out[n]])), entry("edited", `Changed ${changed.map((n) => FIELD_NAMES[n] ?? n).filter((n, i, a) => a.indexOf(n) === i).join(", ")}`));
  }
  await rememberCarrier({ ...(l ?? {}), ...out });
  closeForm(k); S.editing = null;
  toast(l ? "Saved." : "Load added.");
  if (!l) go(`load-${id}`);
}
const FIELD_NAMES = { customer: "customer", customerRef: "customer reference", service: "service", equipment: "equipment", originName: "pickup", originCity: "pickup", originState: "pickup", originCountry: "pickup", originTz: "pickup", pickupAt: "pickup time", destName: "delivery", destCity: "delivery", destState: "delivery", destCountry: "delivery", destTz: "delivery", deliverAt: "delivery time", carrier: "carrier", carrierContact: "carrier contact", carrierEmail: "carrier email", carrierPhone: "carrier phone", driverName: "driver", driverPhone: "driver phone", unit: "unit", vin: "VIN", plate: "plate", pieces: "pieces", weightLbs: "weight", miles: "miles", sell: "sell rate", buy: "buy rate", checkCallMinutes: "check-call timing", status: "status to dispatched", dispatchedAt: "dispatch time" };

function EditLoad({ l }) {
  const k = `edit:${l?.id ?? "new"}`;
  const own = !l?.fromFullCircle;
  const countries = COUNTRIES.map((c) => [c, { US: "United States", CA: "Canada", MX: "Mexico" }[c]]);
  return x`<section class="panel edit"><header><h2>${l ? `Edit ${l.ref}` : "Add a load"}</h2></header><div class="in">
    ${!own && x`<p class="soft">Full Circle keeps the stops, freight and rates for this load, so change those there. These are the parts it can't hold.</p>`}
    ${own && x`<div class="grid">${!l && x`<${F} f=${k} n="ref" l="Order number" hint="Use the Full Circle number if it has one" />`}
        <${F} f=${k} n="customer" l="Customer" list="customers" /><${F} f=${k} n="customerRef" l="Customer reference" />
        <${F} f=${k} n="service" l="Service" options=${Object.entries(SERVICE_LABEL)} /><${F} f=${k} n="equipment" l="Equipment" options=${[["", "Not set"], ...Object.entries(EQUIPMENT_LABEL)]} /></div>
      <h3>Pickup</h3><div class="grid"><${F} f=${k} n="originName" l="Company" /><${F} f=${k} n="originCity" l="City" /><${F} f=${k} n="originState" l="State or province" maxlength="3" /><${F} f=${k} n="originCountry" l="Country" options=${countries} /><${F} f=${k} n="pickup" l="Time" type="datetime-local" hint="As the clock reads there" /></div>
      <h3>Delivery</h3><div class="grid"><${F} f=${k} n="destName" l="Company" /><${F} f=${k} n="destCity" l="City" /><${F} f=${k} n="destState" l="State or province" maxlength="3" /><${F} f=${k} n="destCountry" l="Country" options=${countries} /><${F} f=${k} n="deliver" l="Time" type="datetime-local" hint="As the clock reads there" /></div>
      <h3>Freight and rates</h3><div class="grid"><${F} f=${k} n="pieces" l="Pieces" inputmode="numeric" /><${F} f=${k} n="weightLbs" l="Weight, lb" inputmode="numeric" /><${F} f=${k} n="miles" l="Miles" inputmode="numeric" /><${F} f=${k} n="sell" l="Sell rate" inputmode="decimal" /><${F} f=${k} n="buy" l="Buy rate" inputmode="decimal" /></div>`}
    <h3>Carrier and driver</h3><div class="grid">${own && x`<${F} f=${k} n="carrier" l="Carrier" list="carriers" />`}
      <${F} f=${k} n="carrierContact" l="Dispatcher" /><${F} f=${k} n="carrierEmail" l="Dispatcher email" type="email" /><${F} f=${k} n="carrierPhone" l="Dispatcher phone" type="tel" />
      <${F} f=${k} n="driverName" l="Driver" /><${F} f=${k} n="driverPhone" l="Driver phone" type="tel" /><${F} f=${k} n="unit" l="Unit" /><${F} f=${k} n="plate" l="Plate" /><${F} f=${k} n="vin" l="VIN" />
      <${F} f=${k} n="checkCallMinutes" l="Check call every" hint="Minutes, while rolling" inputmode="numeric" />
      ${own && (!l || l.status === "booked") && x`<${F} f=${k} n="dispatched" l="Is a truck on it?" options=${[["no", "Not yet"], ["yes", "Yes, dispatched"]]} />`}</div>
    <datalist id="carriers">${Object.values(D.carriers).map((c) => x`<option value=${c.name} />`)}</datalist>
    <datalist id="customers">${[...new Set(D.loads.map((y) => y.customer).filter(Boolean))].map((c) => x`<option value=${c} />`)}</datalist>
    <div class="row"><${Btn} k="edit" cls="go" on=${() => act("edit", () => saveEdit(l))}>${l ? "Save" : "Add load"}<//><${Btn} on=${() => { closeForm(k); S.editing = null; draw(); }}>Cancel<//></div></div></section>`;
}

// ---------- shift notes ----------
function Notes() {
  const f = form("handoff");
  return x`<section class="panel" aria-label="Shift notes"><header><h2>Shift notes</h2></header><div class="in">
    <${F} f="handoff" n="text" l="What should the next person know?" type="area" rows="3" />
    <div class="row"><${Btn} k="handoff" on=${() => act("handoff", async () => { const t = f.text?.trim(); if (!t) throw new Error("Write the note first."); await P.db.create(`notes/${newId()}`, { text: t, by: D.me, at: nowIso(), acks: {} }); closeForm("handoff"); })}>Leave note<//></div>
    ${D.notes.length > 0 && x`<ul class="log">${D.notes.slice(0, 8).map((n) => {
      const seen = Object.keys(n.acks ?? {}).filter((id) => n.acks[id]);
      const mine = n.by === D.me || seen.includes(D.me);
      return x`<li key=${n.id}><span class="said">${n.text}</span><span class="soft small">${who(n.by)}, ${when(n.at)}${seen.length ? `. Read by ${seen.map(who).join(", ")}` : ""}</span>
        ${!mine && D.me && x`<div><${Btn} k=${`ack:${n.id}`} on=${() => act(`ack:${n.id}`, () => P.db.merge(`notes/${n.id}`, { acks: { [D.me]: nowIso() } }))}>Got it<//></div>`}</li>`;
    })}</ul>`}
    ${canNotify() && !S.notify && x`<${Btn} k="notify" on=${() => act("notify", turnOnAlerts)}>Alert me on this computer<//>`}
    ${S.notify && x`<p class="soft small">This computer gets an alert when a load turns late or at risk, while NightAgent is open.</p>`}
  </div></section>`;
}

// ---------- reports ----------
const fmt = (v, format) => v == null ? "–"
  : format === "money" ? v.toLocaleString("en-US", { style: "currency", currency: "USD", maximumFractionDigits: Math.abs(v) < 100 && v % 1 ? 2 : 0 })
  : format === "percent" ? `${v.toLocaleString("en-US", { maximumFractionDigits: 1 })}%`
  : format === "date" ? new Date(v * 86_400_000).toLocaleDateString("en-US", { timeZone: "UTC", month: "short", day: "numeric", year: "numeric" })
  : v.toLocaleString("en-US", { maximumFractionDigits: 1 });
const dayName = (k, grain) => { if (!/^\d{4}-\d{2}/.test(k)) return k; const d = new Date(`${k.length === 7 ? `${k}-01` : k}T00:00:00Z`); return d.toLocaleDateString("en-US", { timeZone: "UTC", month: "short", year: grain === "month" ? "numeric" : undefined, day: grain === "month" ? undefined : "numeric" }); };
async function loadHistory() {
  if (!P || D.historyState !== "idle") return;
  D.historyState = "loading";
  try {
    D.history = (await P.db.all("history")).flatMap((d) => d.data?.rows ?? []);
    D.historyState = "ready";
  } catch (e) { console.warn(e); D.historyState = "failed"; }
  draw();
}
let rowsCache = { h: null, l: null, rows: [] };
function rows() {
  if (rowsCache.h !== D.history || rowsCache.l !== D.loads) rowsCache = { h: D.history, l: D.loads, rows: reportRows(D.history ?? [], D.loads) };
  return rowsCache.rows;
}
function pick(name, config) { S.report = { name, config: cleanConfig(config) }; S.drill = null; draw(); }
const change = (patch) => { S.report = { name: "Custom report", config: cleanConfig({ ...S.report.config, ...patch }) }; S.drill = null; draw(); };

function Reports() {
  if (D.historyState === "idle") loadHistory();
  const all = rows();
  const c = S.report.config;
  const res = runReport(all, c, today());
  const ms = c.measures.map((k) => MEASURES.find((m) => m.key === k));
  const lead = MEASURES.find((m) => m.key === c.sort);
  const dim = DIMENSIONS.find((d) => d.key === c.groupBy).label;
  const label = (k) => (c.groupBy === "date" ? dayName(k, c.grain) : k);
  const drill = S.drill ? res.groups.find((g) => g.key === S.drill) : null;
  const filterOn = Object.entries(c.filters);
  return x`<div class="head"><div><h1>${S.report.name}</h1><p class="soft small">${all.length ? `${res.rows.length.toLocaleString("en-US")} loads${D.sync?.historyAt ? `. Full Circle orders as of ${when(D.sync.historyAt)}, dated by delivery` : ""}` : ""}</p></div>
      <div class="row">${res.groups.length > 0 && !(P.demo && window.claude) && x`<${Btn} k="csv" on=${() => act("csv", async () => saveCsv(res, ms, dim, label))}>Download CSV<//>`}
        <${Btn} k="savereport" on=${() => act("savereport", () => saveReport())}>Save this view<//></div></div>
    <div class="picks">${STARTER_REPORTS.map((r) => x`<button type="button" title=${r.about} aria-pressed=${S.report.name === r.name} onClick=${() => pick(r.name, r.config)}>${r.name}</button>`)}
      ${D.saved.map((r) => x`<button type="button" aria-pressed=${S.report.name === r.name} onClick=${() => pick(r.name, r.config)}>${r.name}</button>`)}</div>
    ${claude && x`<form class="row" style="flex-wrap:nowrap" onSubmit=${(e) => { e.preventDefault(); act("ask", askReport); }}><input id="ask" aria-label="Ask for a report" placeholder="Ask in plain English: when did we last use each carrier?" value=${S.ask} onInput=${(e) => { S.ask = e.target.value; draw(); }} /><button class="go" disabled=${busy.has("ask") || !S.ask.trim()}>${busy.has("ask") ? "Thinking…" : "Ask"}</button></form>`}
    <section class="panel"><header><div class="grid" style="flex:1">
        <label for="r-group">Group by<select id="r-group" onChange=${(e) => change({ groupBy: e.target.value })}>${DIMENSIONS.map((d) => x`<option value=${d.key} selected=${d.key === c.groupBy}>${d.label}</option>`)}</select></label>
        ${c.groupBy === "date" && x`<label for="r-grain">Each bar is a<select id="r-grain" onChange=${(e) => change({ grain: e.target.value })}>${["day", "week", "month"].map((g) => x`<option value=${g} selected=${g === c.grain}>${g}</option>`)}</select></label>`}
        <label for="r-range">Period<select id="r-range" onChange=${(e) => change({ range: e.target.value })}>${RANGES.map(([k, t]) => x`<option value=${k} selected=${k === c.range}>${t}</option>`)}</select></label>
        <label for="r-add">Add a column<select id="r-add" value="" onChange=${(e) => { if (e.target.value) change({ measures: [...c.measures, e.target.value], sort: c.sort }); }}><option value="">Choose…</option>${MEASURES.filter((m) => !c.measures.includes(m.key)).map((m) => x`<option value=${m.key}>${m.label}</option>`)}</select></label>
      </div></header>
      <div class="in">
        ${filterOn.length > 0 && x`<div class="row">${filterOn.map(([k, v]) => x`<${Btn} on=${() => change({ filters: { ...c.filters, [k]: "" } })}>${DIMENSIONS.find((d) => d.key === k).label}: ${v} ✕<//>`)}</div>`}
        ${!all.length ? x`<p>${D.historyState === "loading" ? "Loading the order history…" : D.historyState === "failed" ? "The order history didn't load. Reload the page to try again." : "There are no orders to report on yet. They arrive with the Full Circle connection, and loads added here count too."}</p>`
        : !res.groups.length ? x`<p>No loads match. Try a longer period or remove a filter.</p>`
        : x`<${Chart} res=${res} lead=${lead} c=${c} label=${label} />
        <div class="scroll"><table><thead><tr><th>${dim}</th>${ms.map((m) => x`<th aria-sort=${m.key === c.sort ? "descending" : "none"}><button type="button" onClick=${() => { S.report = { ...S.report, config: { ...c, sort: m.key } }; draw(); }}>${m.label}${m.key === c.sort ? " ↓" : ""}</button></th>`)}</tr></thead>
          <tbody>${(c.groupBy === "date" ? [...res.groups].reverse() : res.groups).slice(0, 200).map((g) => x`<tr key=${g.key}><td><button type="button" class="text" style="min-height:0;padding:0" onClick=${() => { S.drill = S.drill === g.key ? null : g.key; draw(); setTimeout(() => $("drill")?.scrollIntoView({ block: "nearest" })); }}>${label(g.key)}</button></td>${ms.map((m) => x`<td>${fmt(g.values[m.key], m.format)}</td>`)}</tr>`)}</tbody>
          <tfoot><tr><td>All</td>${ms.map((m) => x`<td>${fmt(res.totals[m.key], m.format)}</td>`)}</tr></tfoot></table></div>
        ${res.groups.length > 200 && x`<p class="soft small">Showing the first 200 of ${res.groups.length}. The CSV has them all.</p>`}`}
      </div></section>
    ${drill && x`<section class="panel" id="drill"><header><h2>${label(drill.key)}: ${drill.rows.length} ${drill.rows.length === 1 ? "load" : "loads"}</h2><div class="row">
        ${c.groupBy !== "date" && c.groupBy !== "ref" && x`<${Btn} on=${() => change({ filters: { ...c.filters, [c.groupBy]: drill.key }, groupBy: "ref" })}>Only these<//>`}<${Btn} on=${() => { S.drill = null; draw(); }}>Close<//></div></header>
      <div class="scroll"><table><thead><tr><th>Load</th><th class="l">Date</th><th class="l">Customer</th><th class="l">Carrier</th><th class="l">Lane</th><th>Revenue</th><th>Cost</th><th>Margin</th></tr></thead>
        <tbody>${[...drill.rows].sort((a, b) => String(b.date).localeCompare(String(a.date))).slice(0, 200).map((r) => { const l = D.docs.has(`o-${slug(r.ref)}`); return x`<tr><td>${l ? x`<a href=${`#load-o-${slug(r.ref)}`}>${r.ref}</a>` : r.ref}</td><td class="l">${r.date ?? "–"}</td><td class="l">${r.customer ?? "–"}</td><td class="l">${r.carrier ?? "–"}</td><td class="l">${r.lane ?? "–"}</td><td>${fmt(r.revenue, "money")}</td><td>${fmt(r.cost, "money")}</td><td>${fmt(r.margin, "money")}</td></tr>`; })}</tbody></table></div></section>`}`;
}

function Chart({ res, lead, c, label }) {
  const open = (g) => { S.drill = g.key; draw(); setTimeout(() => $("drill")?.scrollIntoView({ block: "nearest" })); };
  if (lead.format === "date") return null; // a date has no length to draw
  const val = (g) => g.values[lead.key] ?? 0;
  const tip = (g) => `${label(g.key)}: ${fmt(g.values[lead.key], lead.format)} from ${g.rows.length} ${g.rows.length === 1 ? "load" : "loads"}`;
  if (c.groupBy === "date") {
    const gs = res.groups.slice(-60);
    const top = Math.max(1e-9, ...gs.map((g) => Math.abs(val(g))));
    return x`<div><p class="small strong" style="padding-bottom:10px">${lead.label} by ${c.grain}. Tallest bar ${fmt(top, lead.format)}</p>
      <div class="time" role="group" aria-label=${`${lead.label} by ${c.grain}`}>${gs.map((g) => x`<button type="button" title=${tip(g)} aria-label=${tip(g)} onClick=${() => open(g)}><i class=${val(g) < 0 ? "neg" : ""} style=${`height:${(Math.abs(val(g)) / top) * 100}%`}></i></button>`)}</div>
      <div class="row small soft" style="justify-content:space-between"><span>${label(gs[0].key)}</span>${gs.length > 1 && x`<span>${label(gs.at(-1).key)}</span>`}</div></div>`;
  }
  const gs = res.groups.slice(0, 12);
  const top = Math.max(1e-9, ...gs.map((g) => Math.abs(val(g))));
  return x`<div><p class="small strong" style="padding-bottom:8px">${lead.label}${res.groups.length > 12 ? `, top 12 of ${res.groups.length}` : ""}</p>
    <div class="bars">${gs.map((g) => x`<button type="button" title=${tip(g)} aria-label=${tip(g)} onClick=${() => open(g)}><span class="k">${label(g.key)}</span><span class="t"><i class=${val(g) < 0 ? "neg" : ""} style=${`width:${(Math.abs(val(g)) / top) * 100}%`}></i></span><span class="v">${fmt(g.values[lead.key], lead.format)}</span></button>`)}</div></div>`;
}
async function askReport() {
  try {
    const r = await readQuestion(claude, S.ask.trim(), rows(), today());
    pick(r.title, r.config);
    S.ask = "";
  } catch (e) {
    throw e?.code === "rate_limited" ? new Error("Claude is busy. Wait a minute and ask again.") : e?.code || e instanceof SyntaxError ? new Error("Claude couldn't turn that into a report. Try other words.") : e;
  }
}
async function saveReport() {
  const id = slug(S.report.name === "Custom report" ? reportTitle(S.report.config) : S.report.name);
  const name = S.report.name === "Custom report" ? reportTitle(S.report.config) : S.report.name;
  if (STARTER_REPORTS.some((r) => r.name === name)) throw new Error("This one is already in the list. Change it first, then save it.");
  const { filters, ...config } = S.report.config;
  // A saved report is replaced as a whole, so a filter that was taken off doesn't linger.
  await P.db.merge(`reports/${id}`, { name, config: JSON.stringify({ ...config, filters }), by: D.me, at: nowIso() });
  S.report.name = name;
  toast("Saved for the whole team.");
}
const reportTitle = (c) => [MEASURES.find((m) => m.key === c.sort).label, "by", DIMENSIONS.find((d) => d.key === c.groupBy).label.toLowerCase(), ...Object.values(c.filters)].join(" ") + `, ${RANGES.find(([k]) => k === c.range)[1].toLowerCase()}`;
function saveCsv(res, ms, dim, label) {
  const data = toCsv([dim, ...ms.map((m) => m.label)], res.groups.map((g) => [label(g.key), ...ms.map((m) => (m.format === "date" && g.values[m.key] != null ? new Date(g.values[m.key] * 86_400_000).toISOString().slice(0, 10) : g.values[m.key]))]));
  const a = document.createElement("a");
  a.href = URL.createObjectURL(new Blob(["\ufeff", data], { type: "text/csv" }));
  a.download = `${slug(S.report.name)}-${today()}.csv`;
  a.click();
  setTimeout(() => URL.revokeObjectURL(a.href), 10_000);
}

// ---------- alerts on this computer ----------
const canNotify = () => !P.demo && "Notification" in window && Notification.permission !== "denied";
let known = null;
function watchForTrouble() {
  if (D.state !== "ready") return;
  const now = new Map(view().filter((v) => v.risk === "late" || v.risk === "risk").map((v) => [`${v.l.id}:${v.risk}`, v]));
  if (known && S.notify) {
    const fresh = [...now].filter(([k]) => !known.has(k)).map(([, v]) => v);
    if (fresh.length) alertHere(fresh.length === 1 ? `${fresh[0].l.ref} ${fresh[0].l.lane}. ${why(fresh[0]) ?? "At risk"}` : `${fresh.length} loads turned late or at risk`);
  }
  known = new Set(now.keys());
  if (now.size) navigator.setAppBadge?.(now.size).catch(() => {}); else navigator.clearAppBadge?.().catch(() => {});
}
async function alertHere(body) {
  const w = await navigator.serviceWorker?.getRegistration().catch(() => null);
  w?.showNotification("NightAgent", { body, icon: "icons/192.png", tag: "nightagent" }).catch(console.warn);
}
async function turnOnAlerts() {
  if ((await Notification.requestPermission()) !== "granted") throw new Error("Alerts are blocked for NightAgent. Allow them in the browser's site settings.");
  S.notify = true;
}

// ---------- sign-in ----------
function SignIn() {
  const f = form("signin");
  return x`<section class="panel narrow"><header><h1>Sign in to NightAgent</h1></header><form class="in" onSubmit=${(e) => { e.preventDefault(); const typed = new FormData(e.target); /* what the boxes hold, also when a password manager filled them */ act("signin", async () => { await P.auth.signIn(typed.get("email"), typed.get("password")); closeForm("signin"); }); }}>
    <${F} f="signin" n="email" l="Work email" type="email" name="email" autocomplete="username" required=${true} />
    <${F} f="signin" n="password" l="Password" type=${f.show ? "text" : "password"} name="password" autocomplete="current-password" required=${true} />
    <label class="check"><input type="checkbox" checked=${!!f.show} onChange=${(e) => { f.password = e.target.form.elements.password.value; f.show = e.target.checked; draw(); }} /> Show password</label>
    <div class="row"><button class="go" disabled=${busy.has("signin")}>${busy.has("signin") ? "Signing in…" : "Sign in"}</button></div>
    ${P.auth.badLink && x`<p class="note warn">That link has expired or was already used. Ask the owner to send a new one.</p>`}
    <p class="soft small">No account, or forgot your password? Ask the owner.</p></form></section>`;
}
function Account() {
  const f = form("account");
  return x`<p><a href="#board">Back to the board</a></p><section class="panel narrow"><header><h1>Your account</h1></header><form class="in" onSubmit=${(e) => { e.preventDefault(); act("password", async () => { if ((f.next ?? "").length < 10) throw new Error("Use at least 10 characters."); await P.auth.setPassword(f.next); closeForm("account"); toast("Password changed."); }); }}>
    <p>Signed in as ${D.user.email}</p>
    <${F} f="account" n="next" l="New password" type="password" autocomplete="new-password" hint="At least 10 characters" />
    <div class="row"><button class="go" disabled=${busy.has("password")}>Change password</button><${Btn} on=${() => P.auth.signOut()}>Sign out<//></div></form></section>`;
}

// Someone who came by an emailed link has no password yet. That is remembered in case they close the window first.
const NEEDS_PASSWORD = "nightagent-needs-password";
const needsPassword = () => { try { return localStorage.getItem(NEEDS_PASSWORD) === D.user?.id; } catch { return false; } };
function ChoosePassword() {
  const f = form("account");
  return x`<section class="panel narrow"><header><h1>Choose your password</h1></header><form class="in" onSubmit=${(e) => { e.preventDefault(); act("password", async () => { if ((f.next ?? "").length < 10) throw new Error("Use at least 10 characters."); await P.auth.setPassword(f.next); localStorage.removeItem(NEEDS_PASSWORD); closeForm("account"); toast("You're in. Next time, sign in with this password."); }); }}>
    <p>You're signed in as ${D.user.email}.</p>
    <${F} f="account" n="next" l="New password" type="password" autocomplete="new-password" hint="At least 10 characters" required=${true} />
    <div class="row"><button class="go" disabled=${busy.has("password")}>Save and open NightAgent</button></div></form></section>`;
}

// ---------- frame ----------
const route = () => location.hash.slice(1) || "board";
function go(name) { if (route() === name) return draw(); location.hash = name; }
let installer = null;
addEventListener("beforeinstallprompt", (e) => { e.preventDefault(); installer = e; draw(); });
addEventListener("appinstalled", () => { installer = null; draw(); });
function Header() {
  const r = route();
  const tabButton = (name, label) => x`<button type="button" aria-current=${(r.startsWith("load-") ? "board" : r.startsWith("mail-") ? "inbox" : r) === name ? "page" : null} onClick=${() => go(name)}>${label}</button>`;
  return x`<span class="brand">NightAgent</span>${D.user && x`${tabButton("board", "Board")}${tabButton("inbox", inbox.count() ? `Inbox ${inbox.count()}` : "Inbox")}${tabButton("reports", "Reports")}`}<span class="grow"></span>
    ${installer && x`<button type="button" onClick=${() => { installer.prompt(); installer = null; draw(); }}>Install</button>`}
    ${D.user && !P.demo && tabButton("account", "Account")}`;
}
function App() {
  if (!P || D.user === undefined) return x`<p class="soft">Opening NightAgent…</p>`;
  if (!D.user) return x`<${SignIn} />`;
  if (needsPassword()) return x`<${ChoosePassword} />`;
  const r = route();
  return x`${P.demo && x`<div class="note row"><span><span class="strong">Try-it copy.</span> These loads, names and rates are made up, and what you change stays in this browser. The check-call button opens a real Gmail message to a made-up address, so don't send it.</span><${Btn} on=${() => { S.forms = {}; P.startOver(); toast("Fresh loads are up."); }}>Start over<//></div>`}
    ${r === "reports" ? x`<${Reports} />` : r === "inbox" ? x`<${inbox.Inbox} />` : r.startsWith("mail-") ? x`<${inbox.DraftPage} id=${r.slice(5)} key=${r} />` : r === "account" && !P.demo ? x`<${Account} />` : r.startsWith("load-") ? x`<${LoadPage} id=${r.slice(5)} key=${r} />` : x`<${Board} />`}`;
}
let queued = false;
function draw() {
  if (queued) return;
  queued = true;
  queueMicrotask(() => {
    queued = false;
    render(x`<${Header} />`, $("top"));
    render(x`<${App} />`, $("app"));
    keep();
  });
}

function openData() {
  D.state = "loading";
  const slow = setTimeout(() => { if (D.state === "loading") { D.state = "slow"; draw(); } }, 10_000);
  const lost = (e) => { console.warn(e); if (e?.code === "no_access") toast(sayError(e)); D.state = "slow"; draw(); };
  const listen = (name, fn) => P.db.listen(name, (docs) => { fn(docs); draw(); }, lost);
  listen("loads", (docs) => {
    clearTimeout(slow);
    D.docs = new Map(docs.map((d) => [d.id, d.data]));
    D.state = "ready";
    rebuild(); watchForTrouble();
  });
  listen("carriers", (docs) => { D.carriers = Object.fromEntries(docs.map((d) => [d.id, d.data])); rebuild(); });
  listen("notes", (docs) => { D.notes = docs.map((d) => ({ id: d.id, ...d.data })).sort((a, b) => (a.at < b.at ? 1 : -1)).slice(0, 20); });
  listen("reports", (docs) => { D.saved = docs.map((d) => { try { return { name: d.data.name, config: JSON.parse(d.data.config) }; } catch { return null; } }).filter((r) => r?.name); });
  listen("settings", (docs) => {
    const s = Object.fromEntries(docs.map((d) => [d.id, d.data]));
    if (D.sync?.historyAt && D.sync.historyAt !== s.orders?.at) D.historyState = "idle";
    D.intake = s.intake ?? null; D.mailAt = s.mail?.at ?? null;
    D.sync = s.sync ? { ...s.sync, historyAt: s.orders?.at } : null;
  });
  inbox.open();
  P.team().then((t) => { D.people = Object.fromEntries(Object.entries(t).map(([id, name]) => [id, { name }])); draw(); }, console.warn);
  P.claude().then((c) => { claude = c; draw(); }, console.warn);
}

// ---------- start ----------
/** Typed text and filters survive a reload in the same window. Passwords are never kept. */
const KEEP = "nightagent-open";
let keepTimer;
function keep() {
  clearTimeout(keepTimer);
  keepTimer = setTimeout(() => {
    const { signin, account, ...forms } = S.forms;
    try { sessionStorage.setItem(KEEP, JSON.stringify({ ...S, forms, me: D.me })); } catch { /* storage is off */ }
  }, 400);
}
async function start() {
  try {
    const { me, ...was } = JSON.parse(sessionStorage.getItem(KEEP)) ?? {};
    if (was.forms) Object.assign(S, was, { report: { name: String(was.report?.name), config: cleanConfig(was.report?.config) } });
  } catch { /* nothing kept */ }
  $("app").textContent = "";
  P = await connect();
  if (!P.demo) navigator.serviceWorker?.register("sw.js").catch(console.warn);
  S.notify = S.notify && canNotify() && Notification.permission === "granted";
  P.auth.onChange((user) => {
    const before = D.user?.id;
    D.user = user; D.me = user?.id ?? null;
    if (before && before !== user?.id) { sessionStorage.removeItem(KEEP); return location.reload(); }
    if (user && !before) {
      if (P.auth.invited) try { localStorage.setItem(NEEDS_PASSWORD, user.id); } catch { /* storage is off */ }
      openData();
    }
    draw();
  });
  draw();
}
addEventListener("hashchange", () => { S.editing = null; draw(); scrollTo(0, 0); });
setInterval(() => { if (D.user) { draw(); watchForTrouble(); } }, 30_000);
start().catch((e) => { console.error(e); $("app").textContent = "NightAgent couldn't start. Check your connection and reload the page."; });
