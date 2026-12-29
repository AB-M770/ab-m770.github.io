// Freight rules for NightAgent: services, times, check calls, delivery risk and reading replies.
// Plain functions with no page or network in them, so test/ can run them in Node.

// Ground expedite is listed first everywhere on purpose: it is the primary service.
export const SERVICES = ["ground_expedite", "hand_carry", "air_freight"];
export const SERVICE_LABEL = {
  ground_expedite: "Ground expedite",
  hand_carry: "Hand carry",
  air_freight: "Air freight",
};
export const EQUIPMENT = [
  "cargo_van",
  "sprinter",
  "straight_truck",
  "hotshot",
  "flatbed_expedite",
  "tractor_trailer",
];
export const EQUIPMENT_LABEL = {
  cargo_van: "Cargo van",
  sprinter: "Sprinter",
  straight_truck: "Straight truck",
  hotshot: "Hotshot",
  flatbed_expedite: "Flatbed",
  tractor_trailer: "Tractor trailer",
};
export const LOAD_STATUSES = [
  "booked",
  "dispatched",
  "at_pickup",
  "in_transit",
  "at_delivery",
  "delivered",
  "ready_to_bill",
  "invoiced",
  "cancelled",
];
export const LOAD_STATUS_LABEL = {
  booked: "Not dispatched",
  dispatched: "Dispatched",
  at_pickup: "At pickup",
  in_transit: "In transit",
  at_delivery: "At delivery",
  delivered: "Delivered",
  ready_to_bill: "Ready to bill",
  invoiced: "Invoiced",
  cancelled: "Cancelled",
};
/** Statuses where a carrier has the freight or is on the way to it. */
export const MOVING_STATUSES = ["dispatched", "at_pickup", "in_transit", "at_delivery"];
/** The next status a dispatcher can move to. Tendering and billing stay in Full Circle for now. */
export const NEXT_STATUS = {
  dispatched: "at_pickup",
  at_pickup: "in_transit",
  in_transit: "at_delivery",
  at_delivery: "delivered",
};
export const round2 = (n) => Math.round((n + Number.EPSILON) * 100) / 100;
export const COUNTRIES = ["US", "CA", "MX"];
export const HOME_TZ = "America/New_York";
const STATE_TZ = {};
const assign = (tz, states) => states.split(" ").forEach((s) => (STATE_TZ[s] = tz));
assign("America/New_York", "CT DE DC FL GA IN KY ME MD MA MI NH NJ NY NC OH PA RI SC VT VA WV");
assign("America/Chicago", "AL AR IL IA KS LA MN MS MO NE ND OK SD TN TX WI");
assign("America/Denver", "CO ID MT NM UT WY");
assign("America/Phoenix", "AZ");
assign("America/Los_Angeles", "CA NV OR WA");
assign("America/Anchorage", "AK");
assign("Pacific/Honolulu", "HI");
assign("America/Toronto", "ON QC");
assign("America/Winnipeg", "MB");
assign("America/Regina", "SK");
assign("America/Edmonton", "AB");
assign("America/Vancouver", "BC");
assign("America/Halifax", "NB NS PE");
assign("America/St_Johns", "NL");
/**
* Best guess for a stop's time zone. States that straddle two zones get the more common one,
* so the stop's zone stays editable on the load.
*/
export function guessTimeZone(state, country) {
  const s = (state ?? "").trim().toUpperCase();
  if (country === "MX") {
    if (["BC", "BCN", "BAJA CALIFORNIA"].includes(s))
      return "America/Tijuana";
    if (["SON", "SO", "SONORA"].includes(s))
      return "America/Hermosillo";
    return "America/Mexico_City";
  }
  return STATE_TZ[s] ?? HOME_TZ;
}
function offsetMs(at, tz) {
  const parts = Object.fromEntries(new Intl.DateTimeFormat("en-US", {
    timeZone: tz,
    hourCycle: "h23",
    year: "numeric",
    month: "2-digit",
    day: "2-digit",
    hour: "2-digit",
    minute: "2-digit",
    second: "2-digit",
  })
    .formatToParts(at)
    .map((p) => [p.type, p.value]));
  const asUtc = Date.UTC(+parts.year, +parts.month - 1, +parts.day, +parts.hour, +parts.minute, +parts.second);
  return asUtc - Math.floor(at.getTime() / 1000) * 1000;
}
/** "2026-12-28T15:30" as the wall clock reads in `tz`, converted to an instant. */
export function zonedToUtc(local, tz) {
  const naive = new Date(`${local.slice(0, 16)}:00Z`).getTime();
  const first = naive - offsetMs(new Date(naive), tz);
  return new Date(naive - offsetMs(new Date(first), tz));
}
/** The reverse, in the shape an <input type="datetime-local"> wants. */
export function utcToZoned(at, tz) {
  const d = new Date(at);
  return new Date(d.getTime() + offsetMs(d, tz)).toISOString().slice(0, 16);
}
export function formatInZone(at, tz, withDate = true) {
  return new Intl.DateTimeFormat("en-US", {
    timeZone: tz,
    ...(withDate ? { weekday: "short", month: "short", day: "numeric" } : {}),
    hour: "numeric",
    minute: "2-digit",
    timeZoneName: "short",
  }).format(new Date(at));
}
/** Nights are 6 PM to 7 AM Eastern; weekends run Saturday and Sunday. */
export function isAfterHours(at) {
  const local = new Date(at.getTime() + offsetMs(at, HOME_TZ));
  const day = local.getUTCDay();
  const hour = local.getUTCHours();
  return day === 0 || day === 6 || hour < 7 || hour >= 18;
}
export function minutesBetween(a, b) {
  return Math.round((new Date(b).getTime() - new Date(a).getTime()) / 60_000);
}
export function formatDuration(minutes) {
  const m = Math.abs(Math.round(minutes));
  if (m < 60)
    return `${m}m`;
  if (m < 48 * 60)
    return `${Math.floor(m / 60)}h ${m % 60}m`;
  return `${Math.floor(m / 1440)}d ${Math.floor((m % 1440) / 60)}h`;
}
const MINUTE = 60_000;
const ms = (at) => new Date(at).getTime();
/** Every 15 minutes at a stop, every 30 on the way to pickup or when delivery is at risk, otherwise the load's own interval. */
export function checkInterval(load) {
  if (load.status === "at_pickup" || load.status === "at_delivery")
    return 15;
  if (load.status === "dispatched")
    return Math.min(30, load.checkCallMinutes);
  return tooLateToDeliver(load) ? Math.min(30, load.checkCallMinutes) : load.checkCallMinutes;
}
export function checkCall(load, now = new Date()) {
  const from = load.lastUpdateAt ?? load.dispatchedAt;
  if (!MOVING_STATUSES.includes(load.status) || !from)
    return { state: "none", dueAt: null, minutesLeft: null };
  let due = ms(from) + checkInterval(load) * MINUTE;
  // Before pickup there is nothing to chase until two hours ahead of the appointment.
  if (load.status === "dispatched" && load.pickupAt)
    due = Math.max(due, ms(load.pickupAt) - 120 * MINUTE);
  const dueAt = new Date(due);
  const minutesLeft = minutesBetween(now, dueAt);
  return { dueAt, minutesLeft, state: dueAt <= now ? "overdue" : minutesLeft <= 10 ? "soon" : "ok" };
}
export const FREE_MINUTES = 60;
export function loadAlerts(load, now = new Date()) {
  const out = [];
  const call = checkCall(load, now);
  if (call.state === "overdue") {
    out.push({
      code: "check_call",
      severity: call.minutesLeft <= -30 ? "critical" : "warning",
      text: `No update for ${formatDuration(minutesBetween(load.lastUpdateAt ?? load.dispatchedAt, now))}`,
    });
  }
  if (load.status === "booked" && load.carrier && load.pickupAt && new Date(load.pickupAt) < now && minutesBetween(load.pickupAt, now) < 24 * 60) {
    out.push({ code: "late_pickup", severity: "critical", text: `Pickup is ${formatDuration(minutesBetween(load.pickupAt, now))} late and it isn't dispatched` });
  }
  if (load.status === "dispatched" && load.pickupAt && new Date(load.pickupAt) < now) {
    out.push({ code: "late_pickup", severity: "critical", text: `Pickup is ${formatDuration(minutesBetween(load.pickupAt, now))} late` });
  }
  const beforeDelivery = load.status === "dispatched" || load.status === "at_pickup" || load.status === "in_transit";
  if (beforeDelivery && load.deliverAt) {
    if (new Date(load.deliverAt) < now) {
      out.push({ code: "late_delivery", severity: "critical", text: `Delivery is ${formatDuration(minutesBetween(load.deliverAt, now))} late` });
    }
    else if (load.etaAt && new Date(load.etaAt) > new Date(load.deliverAt)) {
      out.push({ code: "late_delivery", severity: "critical", text: `ETA is ${formatDuration(minutesBetween(load.deliverAt, load.etaAt))} after the delivery time` });
    }
    else if (tooLateToDeliver(load)) {
      out.push({ code: "late_delivery", severity: "critical", text: `${load.milesToGo} miles to go is too far to make the delivery time` });
    }
  }
  const waitingSince = load.status === "at_pickup" ? load.arrivedPickupAt : load.status === "at_delivery" ? load.arrivedDeliveryAt : null;
  if (waitingSince && minutesBetween(waitingSince, now) > FREE_MINUTES) {
    out.push({ code: "detention", severity: "warning", text: `Waiting ${formatDuration(minutesBetween(waitingSince, now))}, free time is over` });
  }
  if (load.status === "delivered" && !load.podReceivedAt && load.deliveredAt && minutesBetween(load.deliveredAt, now) > 60) {
    out.push({ code: "pod", severity: "warning", text: `POD missing for ${formatDuration(minutesBetween(load.deliveredAt, now))}` });
  }
  return out.sort((a, b) => Number(b.severity === "critical") - Number(a.severity === "critical"));
}
/** A door-to-door average this high is not believable, even for a van with two drivers. */
const TOP_MPH = 68;
/** From the last known position, the delivery time is out of reach or the ETA is already past it. */
export function tooLateToDeliver(load) {
  if (!load.deliverAt || load.status === "at_delivery" || load.status === "delivered")
    return false;
  if (load.etaAt && load.status !== "dispatched" && ms(load.etaAt) > ms(load.deliverAt))
    return true;
  if (load.milesToGo == null || !load.positionAt || load.status !== "in_transit")
    return false;
  return ms(load.positionAt) + (load.milesToGo / TOP_MPH) * 60 * MINUTE > ms(load.deliverAt);
}
/** Reasons not to take an update at its word. Plain arithmetic, so it works with or without Claude. */
export function doubts(load, u) {
  const out = [];
  const status = u.status ?? load.status;
  if (status === "delivered" || status === "at_delivery")
    return out;
  const heading = status === "dispatched" ? load.pickupAt : load.deliverAt;
  const stop = status === "dispatched" ? "pickup" : "delivery";
  if (u.milesToGo != null) {
    if (load.milesToGo != null && load.positionAt && load.status === "in_transit" && status === "in_transit") {
      const minutes = minutesBetween(load.positionAt, u.at);
      const covered = load.milesToGo - u.milesToGo;
      const mph = minutes > 0 ? (covered / minutes) * 60 : 0;
      if (covered < -10)
        out.push(`The truck is ${-covered} miles further away than at the last update.`);
      else if (covered > 20 && (minutes <= 0 || mph > 80))
        out.push(`It covered ${covered} miles in ${formatDuration(Math.max(0, minutes))}, which is not possible.`);
      else if (minutes >= 60 && mph < 25)
        out.push(`It covered only ${Math.max(0, covered)} miles in ${formatDuration(minutes)}.`);
    }
    if (u.etaAt) {
      const minutes = minutesBetween(u.at, u.etaAt);
      if (u.milesToGo > 20 && (minutes <= 0 || (u.milesToGo / minutes) * 60 > TOP_MPH + 5)) {
        out.push(`${u.milesToGo} miles cannot be driven by that ETA.`);
      }
      else if (u.milesToGo > 650 && minutes < (u.milesToGo / 60 + 10) * 60) {
        out.push("The ETA leaves no time for the driver's 10-hour rest. Confirm there are two drivers.");
      }
    }
  }
  if (u.etaAt && heading && ms(u.etaAt) > ms(heading)) {
    out.push(`The ETA is ${formatDuration(minutesBetween(heading, u.etaAt))} after the ${stop} time.`);
  }
  return out;
}
/** Why someone should be woken for this load, or null. Being quiet is only a reason once delivery is close. */
export function deliveryRisk(load, now = new Date()) {
  const alerts = loadAlerts(load, now);
  const late = alerts.find((a) => a.code === "late_delivery");
  if (late)
    return late.text;
  if (load.status === "dispatched" && load.pickupAt && minutesBetween(load.pickupAt, now) >= 30) {
    return alerts.find((a) => a.code === "late_pickup").text;
  }
  const call = checkCall(load, now);
  if (call.state === "overdue" && call.minutesLeft <= -60 && load.status === "in_transit" && load.deliverAt && minutesBetween(now, load.deliverAt) <= 240) {
    return `${alerts.find((a) => a.code === "check_call").text}, and it delivers in ${formatDuration(minutesBetween(now, load.deliverAt))}`;
  }
  return null;
}
const TROUBLE = /\b(break ?down|broke down|broken|accident|crash|flat tire|tow|mechanical|delay(?:ed)?|late|stuck|refus\w*|damage\w*|short(?:age)?|missing|seal|detention|layover|tonu|extra|charge|rate|\$\s?\d|cancel\w*|police|dot inspection|sleep|out of hours|can(?:'|no)t|won't|unable)\b/i;
const NEGATED = /\b(not|hasn'?t|haven'?t|isn'?t|will|should|expect\w*|eta|before|until|once|when|if|after)\b[^.\n]{0,40}$/i;
const STATUS_WORDS = [
  [/\b(delivery complete|delivered|unloaded|pod attached)\b/i, "delivered"],
  [/\b(at (?:the )?(?:delivery|consignee|receiver)|arrived (?:at|for) (?:the )?(?:delivery|consignee|receiver))\b/i, "at_delivery"],
  [/\b(loaded|picked up|departed (?:the )?(?:pickup|shipper))\b/i, "in_transit"],
  [/\b(at (?:the )?(?:pickup|shipper)|arrived (?:at|for) (?:the )?(?:pickup|shipper))\b/i, "at_pickup"],
];
/** Drops quoted history and signatures so old locations are not read as new ones. */
export function newestText(raw) {
  const cut = raw.search(/^\s*(>|On .+wrote:|-{2,}\s*Original Message|From: .+@)/im);
  return (cut > 0 ? raw.slice(0, cut) : raw).trim();
}
/**
* Reads a plain check-call reply such as "Mayview, MO 62 miles to go ETA 10:15 am LT".
* This is the fallback when Claude is not connected. It leaves anything unclear empty, and a person confirms
* every reading before it changes a load.
*/
export function readReplyByRule(raw, ctx) {
  const text = newestText(raw);
  const place = text.match(/\b([A-Z][A-Za-z.'-]+(?: [A-Z][A-Za-z.'-]+){0,3}),\s*([A-Z]{2})\b/);
  const miles = text.match(/([\d,]+)\s*(?:mi|miles)\b/i);
  // Carriers often mistype ETA as EAT.
  const eta = text.match(/\b(?:ETA|EAT)\b[^\d\n]{0,25}(\d{1,2})(?::(\d{2}))?\s*(am|pm|a\.m\.|p\.m\.)?\s*(ET|EST|EDT|CT|CST|CDT|MT|MST|MDT|PT|PST|PDT|LT|local)?/i);
  let etaAt = null;
  if (eta) {
    let hour = Number(eta[1]);
    const minute = Number(eta[2] ?? 0);
    const half = eta[3]?.toLowerCase().replace(/\./g, "");
    if (half === "pm" && hour < 12)
      hour += 12;
    if (half === "am" && hour === 12)
      hour = 0;
    const zone = (eta[4] ?? "").toUpperCase();
    const tz = zone.startsWith("E") ? "America/New_York"
      : zone.startsWith("C") ? "America/Chicago"
        : zone.startsWith("M") ? "America/Denver"
          : zone.startsWith("P") ? "America/Los_Angeles"
            : ctx.destTz;
    // A bare hour such as "ETA 6" could be either half of the day, so it is left for a person.
    const clear = Boolean(half) || hour > 12 || eta[2] != null;
    if (clear && hour < 24 && minute < 60) {
      const clock = `${String(hour).padStart(2, "0")}:${String(minute).padStart(2, "0")}`;
      let at = zonedToUtc(`${utcToZoned(ctx.now, tz).slice(0, 10)}T${clock}`, tz);
      if (at.getTime() < ctx.now.getTime() - 30 * 60_000)
        at = new Date(at.getTime() + 24 * 3_600_000);
      etaAt = at.toISOString();
    }
  }
  let status = null;
  for (const [re, s] of STATUS_WORDS) {
    const m = re.exec(text);
    if (m && !NEGATED.test(text.slice(0, m.index)) && !text.slice(m.index).split(/[.\n]/)[0].includes("?")) {
      status = s;
      break;
    }
  }
  const location = place ? `${place[1]}, ${place[2]}` : null;
  const milesToGo = miles ? Number(miles[1].replace(/,/g, "")) : null;
  const understood = Boolean(location || etaAt || status);
  return {
    location,
    milesToGo,
    etaAt,
    status,
    needsPerson: TROUBLE.test(text) || text.includes("?") || !understood,
    summary: text.split("\n")[0].slice(0, 160),
  };
}
