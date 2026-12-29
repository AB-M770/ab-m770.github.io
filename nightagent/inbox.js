// The Inbox: loads that came in by email, waiting for a person to check them and send them to Full Circle.
import { html as x } from "./vendor/preact-htm.js";
import { COUNTRIES, zonedToUtc } from "./rules.js";
import { byNeed, changes, fromForm, gaps, guessCustomer, INBOX_VIEWS, LINE_BLANK, toDraft, toForm, toLoad, VEHICLE_LABEL } from "./intake.js";
import { gmailScript } from "./gmail-script.js";

const GROUPS = ["expedite", "ship", "quote", "info", "leads"];

/** `app` is the page's own toolbox: its state, form fields and buttons. */
export function makeInbox(app) {
  const { S, D, F, Btn, form, closeForm, act, draw, go, toast, when, ago, who } = app;
  const I = { docs: [], senders: {}, customers: [], mail: new Map(), script: null, asked: false };
  const drafts = () => I.docs.map((d) => toDraft(d.id, d.data, D.loads));
  const box = () => D.intake ?? {};
  const live = () => box().mode === "live";
  const save = (id, patch) => app.P().db.merge(`intake/${id}`, patch);

  function open() {
    const { db } = app.P();
    db.listen("intake", (docs) => { I.docs = docs; draw(); }, console.warn);
    db.listen("senders", (docs) => { I.senders = Object.fromEntries(docs.map((d) => [d.id, d.data])); draw(); }, console.warn);
  }
  /** Read when the Inbox is first opened, not with every page. */
  function extras() {
    if (I.asked) return;
    I.asked = true;
    app.P().intake.customers().then((c) => { I.customers = c; draw(); }, console.warn);
  }
  function conversation(d) {
    const have = I.mail.get(d.id);
    if (have?.at === d.lastAt) return have.messages;
    if (!have?.busy) {
      I.mail.set(d.id, { ...have, busy: true });
      app.P().db.get(`mail/${d.id}`).then((m) => { I.mail.set(d.id, { at: d.lastAt, messages: m?.messages ?? [] }); draw(); }, (e) => { console.warn(e); I.mail.set(d.id, { at: d.lastAt, messages: [] }); draw(); });
    }
    return have?.messages ?? null;
  }

  const count = () => drafts().filter((d) => d.view === "open" && d.stage !== "called off").length;
  const tone = (d) => (d.view === "done" ? "good" : d.stage === "approved" ? "good" : d.stage === "asked" ? "warn" : "soft");
  const Shield = ({ d }) => d.screen === "red" ? x`<span class="bad strong small">Fraud screen: red</span>` : d.screen === "yellow" ? x`<span class="warn strong small">Fraud screen: yellow</span>` : "";

  function Row({ d }) {
    return x`<li>
      <div><button class="open" onClick=${() => go(`mail-${d.id}`)}>${d.view === "not" ? d.subject : d.lane}</button><span class="soft small">${d.from}${d.view === "not" ? "" : `. ${d.subject}`}</span></div>
      <div class="stop"><span>${d.f.pickFrom || d.f.pickTo ? `Pickup ${localText(d.f.pickFrom ?? d.f.pickTo)}` : d.view === "not" ? "" : "No pickup time"}</span><span class="soft small">${d.f.dropBy ? `Deliver by ${localText(d.f.dropBy)}` : ""}</span></div>
      <div class="last"><span>${[d.freight, VEHICLE_LABEL[d.f.vehicle]].filter(Boolean).join(", ")}</span><span class="small soft">${d.f.sell ? `Quoted $${d.f.sell.toLocaleString("en-US")}` : ""}</span></div>
      <div class="timer small"><span class="strong ${tone(d)}">${d.view === "closed" ? d.closed.why : d.view === "not" ? "" : d.stageLabel}</span><span class="soft">${ago(d.lastAt)}</span><${Shield} d=${d} /></div></li>`;
  }

  function Inbox() {
    extras();
    const all = drafts();
    const view = S.inbox ?? "open";
    const shown = all.filter((d) => d.view === view).sort(view === "open" ? byNeed : (a, b) => (a.lastAt < b.lastAt ? 1 : -1)).slice(0, 150);
    const n = count();
    const ready = all.filter((d) => d.view === "open" && d.stage === "approved").length;
    const seen = D.mailAt;
    return x`<div class="head"><div><h1>${ready ? `${ready} approved ${ready === 1 ? "load" : "loads"} to put in` : n ? `${n} ${n === 1 ? "load" : "loads"} to review` : "No loads to review"}</h1>
        <span class="soft small">${seen ? `Email last checked ${ago(seen)}.` : app.P().demo ? "Made-up emails." : "Email isn't connected yet. You can paste one in."} ${live() ? "" : "Approved loads go to Full Circle's test system for now."}</span>
        ${seen && Date.now() - new Date(seen) > 30 * 60_000 && x`<span class="warn small strong">New emails may be missing. The Gmail script hasn't checked in for ${ago(seen).replace(" ago", "")}.</span>`}</div>
        <div class="row"><${Btn} on=${() => { S.pasting = !S.pasting; draw(); }}>Paste an email<//>${!app.P().demo && x`<${Btn} on=${() => { S.connecting = !S.connecting; draw(); }}>${seen ? "Email setup" : "Connect Gmail"}<//>`}</div></div>
      ${S.connecting && x`<${Connect} />`}
      ${S.pasting && x`<section class="panel"><header><h2>Paste an email</h2></header><div class="in"><${F} f="pastemail" n="text" l="The whole email, with its From and Subject lines if you have them" type="area" rows="10" />
        <div class="row"><${Btn} cls="go" k="pastemail" on=${() => act("pastemail", async () => { const t = form("pastemail").text?.trim(); if (!t) throw new Error("Paste the email first."); const r = await app.P().intake.paste(t); closeForm("pastemail"); S.pasting = false; go(`mail-${r.id}`); })}>${app.busy.has("pastemail") ? "Reading…" : "Make a draft"}<//></div></div></section>`}
      <div class="picks">${INBOX_VIEWS.map(([k, t]) => x`<button type="button" aria-pressed=${view === k} onClick=${() => { S.inbox = k; draw(); }}>${t} ${all.filter((d) => d.view === k).length}</button>`)}</div>
      <section class="panel" aria-label="Loads from email">${shown.length ? x`<ul class="loads">${shown.map((d) => x`<${Row} key=${d.id} d=${d} />`)}</ul>`
        : x`<div class="in"><p>${{ open: "Nothing is waiting. New load emails show up here by themselves once Gmail is connected.", done: "Loads show up here once they have a Full Circle order number.", closed: "Nothing has been closed.", not: "Emails NightAgent read and decided weren't loads show up here, so you can check it." }[view]}</p></div>`}</section>`;
  }

  function Connect() {
    if (!I.script) app.P().intake.key().then((k) => { I.script = k ? gmailScript({ ...k, groups: GROUPS, domain: D.user.email.split("@")[1].toLowerCase() }) : "none"; draw(); }, (e) => { console.warn(e); I.script = "none"; draw(); });
    return x`<section class="panel"><header><h2>Connect Gmail</h2></header><div class="in">
      <p>One person does this once, from the mailbox that receives every group address. New load emails then arrive here about every minute, with NightAgent closed or open.</p>
      <ol><li>Copy the script below.</li><li>Open <a href="https://script.google.com/home/projects/create" target="_blank" rel="noopener">a new Google script</a>, delete what's there, paste, and press Save.</li><li>Choose <b>start</b> at the top, press Run, and allow it. Google asks for full Gmail access because it has no smaller one for scripts like this. The script only reads.</li></ol>
      <div class="row"><${Btn} cls="go" off=${!I.script || I.script === "none"} on=${() => navigator.clipboard.writeText(I.script).then(() => toast("Copied. Paste it into the Google script."), () => toast("Copying is blocked here. Select the text below instead."))}>Copy the script<//></div>
      <p class="small warn">It holds a private key, so don't send it to anyone.</p>
      <details><summary>See the script</summary><pre class="scroll small">${I.script === "none" ? "The key didn't load. Close this and try again." : I.script ?? "Loading…"}</pre></details></div></section>`;
  }

  // ---------- one draft ----------
  function DraftPage({ id }) {
    extras();
    const d = drafts().find((y) => y.id === id);
    if (!d) return x`<p>${I.docs.length ? "This email isn't here any more." : "Loading…"} <a href="#inbox">Back to the inbox</a></p>`;
    const k = `draft:${d.id}`;
    const f = (S.forms[k] ??= toForm(d));
    if (!f.customerNo && !f.guessed) {
      const g = guessCustomer(d.email, I.senders, I.customers);
      if (g) Object.assign(f, { customer: g.name, customerNo: g.number, guessed: true });
    }
    let values = null; let bad = null;
    try { values = fromForm(f); } catch (e) { bad = e.message; }
    const left = values ? gaps(values) : [];
    const sending = app.busy.has(`post:${d.id}`);
    const done = d.view === "done";
    const mail = conversation(d);
    const stale = f.readAt !== d.readAt;
    const p = d.post;
    return x`<p><a href="#inbox">Back to the inbox</a></p>
      <div class="head"><div><h1>${d.view === "not" ? d.subject : d.lane}</h1><p class="soft">${d.from}. ${d.count} ${d.count === 1 ? "email" : "emails"}, last ${when(d.lastAt)}</p></div>
        <div class="row"><span class="tag ${tone(d)}">${d.closed ? `Closed: ${d.closed.why}` : d.view === "not" ? "Not a load" : d.stageLabel}</span><${Shield} d=${d} /></div></div>
      ${d.screen === "red" && !done && x`<p class="note bad">The fraud screen marked this sender red. Call them back on a number you already had before you do anything with it.</p>`}
      ${d.screen === "yellow" && !done && x`<p class="note warn">The fraud screen marked this sender yellow. Check who they are before you book it.</p>`}
      ${d.stage === "called off" && !done && !d.closed && x`<p class="note warn">The customer called this one off.</p>`}
      ${d.twin && x`<div class="note warn"><p>Full Circle already has order ${d.twin.ref} from ${d.twin.originCity} to ${d.twin.destCity}. Is it this load?</p><div class="row"><${Btn} cls="go" k=${`twin:${d.id}`} on=${() => act(`twin:${d.id}`, () => save(d.id, { edit: { orderNumber: d.twin.ref } }))}>Yes, same load<//><${Btn} k=${`two:${d.id}`} on=${() => act(`two:${d.id}`, () => save(d.id, { edit: { notOrders: { [d.twin.ref]: 1 } } }))}>No, it's another one<//></div></div>`}
      ${p.state === "unsure" && x`<div class="note warn"><p>Full Circle didn't answer when this was sent, so it may or may not be there.</p><div class="row"><${Btn} k=${`look:${d.id}`} on=${() => act(`look:${d.id}`, () => look(d))}>Look for it in Full Circle<//>${p.looked && x`<${Btn} k=${`post:${d.id}`} on=${() => act(`post:${d.id}`, () => send(d, true))}>It isn't there, send it again<//>`}</div></div>`}
      ${p.state === "sent" && p.customerOk === false && x`<p class="note bad">Full Circle put this order under a different customer. Open order ${p.order} there and fix the customer.</p>`}
      ${p.copies > 1 && x`<p class="note bad">Full Circle has ${p.copies} orders with reference ${p.ref}. Cancel the extra one there.</p>`}
      ${p.state === "sent" && x`<div class="note"><p>${p.mode === "test" ? "Sent to Full Circle's test system" : "Created in Full Circle"} by ${who(p.by)}, ${when(p.sentAt)}, with reference ${p.ref}. ${p.order || d.order ? `It is order ${p.order ?? d.order}.` : p.mode === "live" ? "Its order number shows here within about 10 minutes." : ""} It is a draft order there, so open it in Full Circle to finish it.</p>
        ${p.mode === "live" && d.order && D.docs.has(`o-${d.order}`) && x`<a href=${`#load-o-${d.order}`}>Open it on the board</a>`}${!p.order && p.mode === "test" && x`<${Btn} k=${`look:${d.id}`} on=${() => act(`look:${d.id}`, () => look(d))}>Look for its number<//>`}</div>`}
      ${p.state === "failed" && p.message && x`<p class="note bad">${p.message} Nothing was made. ${p.detail ? `It said: ${p.detail.slice(0, 200)}` : ""}</p>`}
      ${stale && !done && x`<div class="note warn row"><span>A new email changed this draft while you had it open.</span><${Btn} on=${() => { closeForm(k); draw(); }}>Show the new version<//></div>`}
      <div class="cols load"><div class="stack2">
        ${d.view === "not" ? x`<section class="panel"><div class="in"><p>NightAgent read this and decided it isn't a load.</p><div class="row"><${Btn} k=${`is:${d.id}`} on=${() => act(`is:${d.id}`, () => save(d.id, { edit: { isLoad: true } }))}>It is a load<//></div></div></section>`
        : done && p.state !== "sent" ? x`<section class="panel"><div class="in"><p>This one is Full Circle order ${d.order}.</p>${D.docs.has(`o-${d.order}`) && x`<a href=${`#load-o-${d.order}`}>Open it on the board</a>`}</div></section>`
        : !done && x`<${Review} d=${d} k=${k} f=${f} left=${left} bad=${bad} sending=${sending} />`}
      </div><div class="stack2"><section class="panel"><header><h2>The emails</h2>${d.by && x`<span class="soft small">Read by ${d.by === "claude" ? "Claude" : "NightAgent"}</span>`}</header><div class="in">
        ${mail == null ? x`<p class="soft">Loading…</p>` : !mail.length ? x`<p class="soft">The emails didn't load.</p>` : [...mail].reverse().map((m, i) => x`<details open=${i === 0 || i === mail.length - 1} key=${m.at + i}><summary><span class="strong">${m.from}</span> <span class="soft small">${when(m.at)}</span></summary><p class="said small">${m.text}</p></details>`)}</div></section></div></div>`;
  }

  function Review({ d, k, f, left, bad, sending }) {
    const customers = [...I.customers, ...Object.values(I.senders).map((s) => ({ name: s.customer, number: s.customerNo }))];
    const pickCustomer = (e) => { const c = customers.find((y) => y.name === e.target.value); f.customer = e.target.value; f.customerNo = c?.number ?? ""; /* never keep the last customer's number under a new name */ f.guessed = true; draw(); };
    const line = (i, n) => (e) => { f.lines[i][n] = e.target.value; draw(); };
    const flag = (n, l) => x`<label class="check"><input type="checkbox" checked=${f[n]} onChange=${(e) => { f[n] = e.target.checked; draw(); }} /> ${l}</label>`;
    const stop = (s, name) => x`<h3>${name}</h3><div class="grid"><${F} f=${k} n=${`${s}Company`} l="Company" /><${F} f=${k} n=${`${s}Street`} l="Street" /><${F} f=${k} n=${`${s}City`} l="City" /><${F} f=${k} n=${`${s}State`} l="State or province" maxlength="3" /><${F} f=${k} n=${`${s}Zip`} l="ZIP" />
<${F} f=${k} n=${`${s}Country`} l="Country" options=${COUNTRIES.map((c) => [c, { US: "United States", CA: "Canada", MX: "Mexico" }[c]])} /></div><div class="grid times">
      ${s === "pick" ? x`<${F} f=${k} n="pickFrom" l="Ready from" type="datetime-local" hint="As the clock reads there" /><${F} f=${k} n="pickTo" l="Pick up by" type="datetime-local" />` : x`<${F} f=${k} n="dropFrom" l="Not before" type="datetime-local" hint="As the clock reads there" /><${F} f=${k} n="dropBy" l="Deliver by" type="datetime-local" />`}</div>`;
    return x`<section class="panel"><header><h2>Check the load</h2></header><div class="in">
      ${(d.f.doubts ?? []).map((t) => x`<p class="note warn">${t}</p>`)}
      <div class="grid"><label for="i-customer">Customer<input id="i-customer" list="i-customers" value=${f.customer} onInput=${pickCustomer} autocomplete="off" />${f.guessed && f.customerNo && x`<small>Check this is who pays</small>`}</label><datalist id="i-customers">${customers.map((c) => x`<option value=${c.name} />`)}</datalist>
        <${F} f=${k} n="customerNo" l="Customer number" hint="From Full Circle" /><${F} f=${k} n="reference" l="Their reference" /><${F} f=${k} n="sell" l="Sell rate" inputmode="decimal" /><${F} f=${k} n="vehicle" l="Truck" options=${[["", "Choose"], ...Object.entries(VEHICLE_LABEL)]} /></div>
      <div class="row">${flag("team", "Team drivers")}${flag("dockHigh", "Dock high")}${flag("hazmat", "Hazmat")}</div>
      ${stop("pick", "Pickup")}${stop("drop", "Delivery")}
      <h3>Freight</h3><div class="scroll"><table class="lines"><thead><tr>${["Count", "Kind", "Length", "Width", "Height", "Weight, lb"].map((t) => x`<th class="l">${t}</th>`)}</tr></thead><tbody>${f.lines.map((l, i) => x`<tr>${Object.keys(LINE_BLANK).map((n) => x`<td class="l"><input aria-label=${`${n} for line ${i + 1}`} value=${l[n]} onInput=${line(i, n)} inputmode=${n === "type" ? null : "numeric"} /></td>`)}</tr>`)}</tbody></table></div>
      <div class="row"><${Btn} on=${() => { f.lines.push({ ...LINE_BLANK }); draw(); }}>Add a line<//>${f.lines.length > 1 && x`<${Btn} on=${() => { f.lines.pop(); draw(); }}>Remove the last line<//>`}</div>
      <div class="grid"><${F} f=${k} n="weightLbs" l="Total weight, lb" inputmode="numeric" /><${F} f=${k} n="commodity" l="What it is" /><${F} f=${k} n="notes" l="Notes for the order" type="area" cls="wide" /></div>
      ${d.screen === "red" && flag("calledBack", "I called them back on a number we already had, and it's real")}
      ${bad ? x`<p class="note warn">${bad}</p>` : left.length > 0 && x`<p class="note">Still needed for Full Circle: ${left.join(", ")}.</p>`}
      ${d.stage !== "approved" && !left.length && !bad && x`<p class="note warn">The emails don't show the customer saying yes to this price yet.</p>`}
      <div class="row"><${Btn} cls="go" off=${sending || Boolean(d.twin) || Boolean(bad) || left.length > 0 || ["sending", "unsure"].includes(d.post.state) || d.tested} on=${() => act(`post:${d.id}`, () => send(d))}>${sending ? "Sending to Full Circle…" : d.tested ? "Already in the test system" : live() ? "Approve and create in Full Circle" : "Approve and send to the test system"}<//>
        <${Btn} k=${`save:${d.id}`} off=${Boolean(bad)} on=${() => act(`save:${d.id}`, async () => { await keep(d); toast("Saved."); })}>Save<//></div></div></section>
      <section class="panel"><header><h2>Or finish it another way</h2></header><div class="in">
        <div class="row" style="flex-wrap:nowrap;align-items:end"><div style="flex:1"><${F} f=${`has:${d.id}`} n="number" l="Already in Full Circle? Its order number" inputmode="numeric" /></div><${Btn} k=${`has:${d.id}`} on=${() => act(`has:${d.id}`, async () => { const n = form(`has:${d.id}`).number?.trim(); if (!/^\d{7}$/.test(n ?? "")) throw new Error("A Full Circle order number has seven digits."); await save(d.id, { edit: { orderNumber: n } }); closeForm(`has:${d.id}`); })}>Link it<//></div>
        <div class="row">${d.closed ? x`<${Btn} k=${`close:${d.id}`} on=${() => act(`close:${d.id}`, () => save(d.id, { closed: null }))}>Open it again<//>` : ["Lost it", "No truck", "Called off", "Not a load"].map((why) => x`<${Btn} k=${`close:${d.id}`} on=${() => act(`close:${d.id}`, async () => { await save(d.id, { closed: { why, at: new Date().toISOString(), by: D.me ?? null } }); go("inbox"); })}>${why}<//>`)}</div></div></section>`;
  }

  async function keep(d) {
    const values = fromForm(S.forms[`draft:${d.id}`]);
    const edit = changes(d, values);
    if (Object.keys(edit).length) await save(d.id, { edit });
    return values;
  }
  async function send(d, again = false) {
    const f = S.forms[`draft:${d.id}`];
    const values = await keep(d);
    if (values.pickFrom && values.pickTo && values.pickTo < values.pickFrom) throw new Error("The pickup window ends before it starts.");
    const r = await app.P().intake.post({ id: d.id, load: toLoad(values, d, { calledBack: f.calledBack }), again });
    toast(r.state === "unsure" ? "Full Circle didn't answer. Look for the order before you try again." : r.order ? `Order ${r.order} is in Full Circle${r.mode === "test" ? "'s test system" : ""}.` : `It's in Full Circle${r.mode === "test" ? "'s test system" : ""}. The order number follows.`);
  }
  async function look(d) {
    const r = await app.P().intake.post({ id: d.id, look: true });
    toast(r.busy ? "Full Circle is busy. Try again in two minutes." : r.found ? `Found it: order ${r.found.number}.` : "It isn't in Full Circle's report.");
  }
  const localText = (s) => new Intl.DateTimeFormat("en-US", { timeZone: "UTC", weekday: "short", month: "short", day: "numeric", hour: "numeric", minute: "2-digit" }).format(zonedToUtc(s, "UTC"));

  return { open, count, Inbox, DraftPage };
}
