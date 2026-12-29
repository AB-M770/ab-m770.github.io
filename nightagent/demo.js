// A try-it copy: the same screens over made-up loads kept in this browser. Every name, number and rate here is invented.
const KEY = "nightagent-try-it-2";

export function demo() {
  let store = read() ?? seed();
  const listeners = new Map();
  const list = (name) => Object.entries(store[name] ?? {}).map(([id, data]) => ({ id, data: structuredClone(data) }));
  const save = (name) => { try { localStorage.setItem(KEY, JSON.stringify({ day: today(), store })); } catch { /* private window: it lasts until the tab closes */ } listeners.get(name)?.(list(name)); };
  const at = (path) => path.split("/");
  const merge = (a, b) => { const o = { ...a }; for (const [k, v] of Object.entries(b)) o[k] = v && typeof v === "object" && !Array.isArray(v) && o[k] && typeof o[k] === "object" ? merge(o[k], v) : v; return o; };
  const plain = (v) => JSON.parse(JSON.stringify(v));
  return {
    demo: true,
    auth: { onChange: (fn) => setTimeout(() => fn({ id: "you", email: null })), signOut: async () => {} },
    db: {
      all: async (name) => list(name),
      listen: (name, on) => { listeners.set(name, on); setTimeout(() => on(list(name))); },
      get: async (path) => { const [c, id] = at(path); return store[c]?.[id] ? plain(store[c][id]) : null; },
      create: async (path, data) => { const [c, id] = at(path); if (store[c]?.[id]) throw Object.assign(new Error("exists"), { code: "exists" }); (store[c] ??= {})[id] = plain(data); save(c); },
      merge: async (path, patch) => { const [c, id] = at(path); (store[c] ??= {})[id] = merge(store[c][id] ?? {}, plain(patch)); save(c); },
    },
    intake: {
      customers: async () => [{ name: "Sample Forwarding", number: "100001", loads: 40 }, { name: "Sample Auto Parts", number: "100002", loads: 12 }],
      key: async () => null,
      paste: async () => { throw new Error("Pasting an email works in the real app, not in this copy."); },
      post: async ({ id, load }) => {
        const post = { state: "sent", mode: "test", by: "you", order: "9900100", customerOk: true, ref: load?.reference ?? "NA-SAMPLE", sentAt: new Date().toISOString() };
        store.intake[id] = merge(store.intake[id], { post }); save("intake");
        return { state: "sent", order: "9900100", mode: "test" };
      },
    },
    team: async () => ({ you: "You", night: "Night desk" }),
    claude: async () => null,
    startOver: () => { store = seed(); for (const n of listeners.keys()) save(n); },
  };
}
const today = () => new Date().toISOString().slice(0, 10);
/** Yesterday's made-up loads would all be late by now, so a new day starts fresh. */
function read() { try { const s = JSON.parse(localStorage.getItem(KEY)); return s?.day === today() ? s.store : null; } catch { return null; } }

function seed() {
  const now = Date.now();
  const t = (minutes) => new Date(now + minutes * 60_000).toISOString();
  const load = (ref, o) => [`o-${ref}`, { ref, checkCallMinutes: 60, originCountry: "US", destCountry: "US", createdAt: t(-900), log: { a: { at: t(-600), by: "night", kind: "created", text: o.status === "booked" ? "Added, needs a carrier" : "Added, already dispatched" } }, ...o }];
  const loads = Object.fromEntries([
    load("9900003", { customer: "Sample Auto Parts", originCity: "Laredo", originState: "TX", destCity: "Detroit", destState: "MI", carrier: "Bluebird Vans", carrierContact: "Dana Example", carrierPhone: "555-0142", status: "dispatched", equipment: "cargo_van", dispatchedAt: t(-200), pickupAt: t(-25), deliverAt: t(1900), pieces: 2, weightLbs: 640, miles: 1690, sell: 3950, buy: 2900 }),
    load("9900001", { customer: "Sample Forwarding", originCity: "Grandview", originState: "MO", destCity: "Windsor", destState: "ON", destCountry: "CA", carrier: "Quickline Expedite", carrierContact: "Pat Example", carrierEmail: "dispatch@quickline.example", carrierPhone: "555-0118", driverName: "Lee Example", driverPhone: "555-0119", unit: "214", status: "in_transit", equipment: "sprinter", dispatchedAt: t(-600), pickupAt: t(-540), arrivedPickupAt: t(-545), deliverAt: t(330), lastUpdateAt: t(-95), location: "Columbia, MO", milesToGo: 640, positionAt: t(-95), pieces: 1, weightLbs: 1180, miles: 790, sell: 2150, buy: 1500, customerRef: "PO-55120" }),
    load("9900006", { customer: "Sample Forwarding", originCity: "Gary", originState: "IN", destCity: "Tulsa", destState: "OK", carrier: "Bluebird Vans", carrierContact: "Dana Example", carrierPhone: "555-0142", status: "in_transit", equipment: "cargo_van", dispatchedAt: t(-300), pickupAt: t(-240), arrivedPickupAt: t(-245), deliverAt: t(700), lastUpdateAt: t(-72), location: "Springfield, IL", milesToGo: 480, positionAt: t(-72), miles: 700, sell: 1700, buy: 1190 }),
    load("9900002", { customer: "Sample Aerospace", originCity: "Toledo", originState: "OH", destCity: "Dallas", destState: "TX", carrier: "Quickline Expedite", carrierContact: "Pat Example", carrierEmail: "dispatch@quickline.example", status: "in_transit", equipment: "straight_truck", dispatchedAt: t(-420), pickupAt: t(-360), arrivedPickupAt: t(-365), deliverAt: t(1080), lastUpdateAt: t(-18), location: "Louisville, KY", milesToGo: 845, positionAt: t(-18), etaAt: t(960), etaSetAt: t(-18), miles: 1140, sell: 3300, buy: 2380 }),
    load("9900007", { customer: "Sample Auto Parts", originCity: "Erie", originState: "PA", destCity: "Akron", destState: "OH", carrier: "Lakeside Hotshot", status: "at_delivery", equipment: "hotshot", dispatchedAt: t(-300), pickupAt: t(-240), arrivedPickupAt: t(-250), deliverAt: t(20), arrivedDeliveryAt: t(-6), lastUpdateAt: t(-6), miles: 130, sell: 650, buy: 430 }),
    load("9900004", { customer: "Sample Aerospace", originCity: "Wichita", originState: "KS", destCity: "Tulsa", destState: "OK", status: "booked", equipment: "cargo_van", pickupAt: t(240), deliverAt: t(480), miles: 180, sell: 780 }),
    load("9900005", { customer: "Sample Forwarding", originCity: "Gary", originState: "IN", destCity: "Peoria", destState: "IL", status: "booked", pickupAt: t(-4000), deliverAt: t(-3700), miles: 170 }),
  ]);
  const customers = ["Sample Forwarding", "Sample Auto Parts", "Sample Aerospace", "Sample Medical"];
  const carriers = ["Quickline Expedite", "Bluebird Vans", "Lakeside Hotshot", "Northgate Cargo", "Two Rivers Express"];
  const lanes = [["Toledo, OH", "Dallas, TX", 1140], ["Laredo, TX", "Detroit, MI", 1690], ["Erie, PA", "Akron, OH", 130], ["Grandview, MO", "Windsor, ON", 790], ["Gary, IN", "Tulsa, OK", 700]];
  const history = {};
  for (let i = 0; i < 260; i++) {
    const date = new Date(now - (i * 1.35 + 1) * 86_400_000).toISOString().slice(0, 10);
    const [from, to, miles] = lanes[(i * 7) % 5];
    const revenue = Math.round(miles * (1.9 + ((i * 37) % 70) / 100) + 300);
    const cost = Math.round(revenue * (0.66 + ((i * 13) % 34) / 100));
    (history[date.slice(0, 7)] ??= { rows: [] }).rows.push({
      ref: String(9_899_999 - i), date, customer: customers[(i * 5 + (i % 3)) % 4], carrier: carriers[(i * 3 + (i % 4)) % 5], lane: `${from} to ${to}`, originState: from.slice(-2), destState: to.slice(-2),
      equipment: ["Cargo Van", "Sprinter Van", "Straight Truck"][i % 3], border: to.endsWith("ON") ? "Canada" : "Domestic", bookedBy: i % 3 ? "Night desk" : "Day desk", status: "Complete", billing: i < 9 ? "NotRated" : i < 24 ? "Audited" : "Posted", revenue, cost, margin: revenue - cost, miles,
    });
  }
  return {
    loads, history, reports: {},
    carriers: { "quickline-expedite": { name: "Quickline Expedite", contact: "Pat Example", email: "dispatch@quickline.example", phone: "555-0118" } },
    notes: { n1: { text: "9900003: the driver says the Laredo dock opens at 6. Call before you go.", by: "night", at: t(-50), acks: {} } },
    settings: {}, ...emails(now, t), senders: {},
  };
}

/** Two made-up load emails, one of them approved, and one that isn't a load. */
function emails(now, t) {
  const day = (n) => new Date(now + n * 86_400_000).toISOString().slice(0, 10);
  const stop = (side, [Company, Street, City, State, Zip]) => Object.fromEntries(Object.entries({ Company, Street, City, State, Zip, Country: "US" }).map(([k, v]) => [side + k, v]));
  const sent = (from, ours, minutes, subject, text) => ({ from, ours, at: t(minutes), subject, text });
  const ask = "Pickup at tomorrow:\n\nSample Paste LLC\n100 Example Rd\nLouisville, KY 40211\n\nDeliver to:\n\nSample Coatings\n200 Example Rd\nFront Royal, VA 22630\n\n2 pallets 48x45x45, 2080 lbs.\nPickup between 10am and 3pm.";
  const base = { by: "rules", seen: {}, keys: {} };
  return {
    intake: {
      "m-demo1": { ...base, subject: "QUOTE FROM KY-VA", from: "Pat Example", email: "pat@sampleforwarding.example", count: 3, firstAt: t(-70), lastAt: t(-9), readAt: t(-9), screen: "green",
        read: { isLoad: true, stage: "approved", contact: "Pat Example", vehicle: "sprinterVan", sell: 945, weightLbs: 2080, commodity: "Paste", lines: [{ pieces: 2, type: "Pallets", length: 48, width: 45, height: 45, weightLbs: null }],
          ...stop("pick", ["Sample Paste LLC", "100 Example Rd", "Louisville", "KY", "40211"]), ...stop("drop", ["Sample Coatings", "200 Example Rd", "Front Royal", "VA", "22630"]), pickFrom: `${day(1)}T10:00`, pickTo: `${day(1)}T15:00`, dropBy: `${day(2)}T08:00`, doubts: [] } },
      "m-demo2": { ...base, subject: "27804 to 14127", from: "Sam Example", email: "sam@home.example", count: 1, firstAt: t(-22), lastAt: t(-22), readAt: t(-22), screen: "yellow",
        read: { isLoad: true, stage: "asked", contact: "Sam Example", weightLbs: 400, lines: [{ pieces: 1, type: "Pieces", length: 82, width: 48, height: 36, weightLbs: 400 }], pickZip: "27804", dropZip: "14127", pickCountry: "US", dropCountry: "US", doubts: ["The places come from the subject line. Check that pickup and delivery aren't reversed."] } },
      "m-demo3": { ...base, subject: "Vans open this week", from: "Lakeside Hotshot", email: "ops@lakeside.example", count: 1, firstAt: t(-140), lastAt: t(-140), readAt: t(-140), read: { isLoad: false, stage: "asked", lines: [], doubts: [] } },
    },
    mail: {
      "m-demo1": { messages: [sent("Pat Example", false, -70, "QUOTE FROM KY-VA", ask), sent("Night desk", true, -40, "Re: QUOTE FROM KY-VA", "Sprinter to pick up tomorrow 10AM and deliver the day after by 8AM.\n\nRate $945"), sent("Pat Example", false, -9, "Re: QUOTE FROM KY-VA", "This is approved. Who is the carrier?")] },
      "m-demo2": { messages: [sent("Sam Example", false, -22, "27804 to 14127", "Need a price to move one small cart, 82x48x36, 400 lbs, today if you can.")] },
      "m-demo3": { messages: [sent("Lakeside Hotshot", false, -140, "Vans open this week", "We have two vans open near Erie.")] },
    },
  };
}
