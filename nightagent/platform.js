// The team's shared data, sign-in and Claude, behind one small interface. demo.js offers the same one with made-up loads.
import { SUPABASE_KEY, SUPABASE_URL } from "./config.js";
import { demo } from "./demo.js";

const wantsDemo = !SUPABASE_URL || new URLSearchParams(location.search).has("demo");

export async function connect() {
  if (wantsDemo) return demo();
  // The library is a plain script that sets a global, so it can't be imported.
  await new Promise((resolve, reject) => {
    const s = document.createElement("script");
    Object.assign(s, { src: "vendor/supabase.js", onload: resolve, onerror: () => reject(new Error("The database library didn't load.")) });
    document.head.append(s);
  });
  // An emailed invite or reset link signs the person in through the address. This has to be read before the library clears it.
  const link = new URLSearchParams(location.hash.slice(1));
  const from = { invited: ["invite", "recovery"].includes(link.get("type")), badLink: link.has("error_code") || link.has("error") };
  if (from.badLink) history.replaceState(null, "", location.pathname);
  return live(globalThis.supabase.createClient(SUPABASE_URL, SUPABASE_KEY), from);
}

/** Older drafts stay in the database, but the page doesn't download them again every minute. */
const RECENT_DAYS = { intake: 7 };
const split = (path) => { const [collection, id] = path.split("/"); return { p_collection: collection, p_id: id }; };
function check({ data, error }) {
  if (!error) return data;
  const code = error.code === "42501" ? "no_access" : error.code === "23505" ? "exists" : /fetch|network/i.test(error.message ?? "") ? "offline" : "failed";
  throw Object.assign(new Error(error.message), { code });
}

function live(sb, from) {
  const all = async (name) => {
    const out = [];
    // The database returns at most 1,000 rows a call.
    for (let from = 0; ; from += 1000) {
      let q = sb.from("docs").select("id,data").eq("collection", name);
      if (RECENT_DAYS[name]) q = q.gt("changed_at", new Date(Date.now() - RECENT_DAYS[name] * 86_400_000).toISOString());
      const rows = check(await q.order("id").range(from, from + 999));
      out.push(...rows);
      if (rows.length < 1000) return out;
    }
  };
  const listeners = new Map();
  const pending = new Map();
  function refresh(name) {
    // A burst of changes becomes one read.
    if (pending.has(name)) return;
    pending.set(name, setTimeout(async () => {
      pending.delete(name);
      const l = listeners.get(name);
      if (!l) return;
      try { l.on(await all(name)); } catch (e) { l.lost(e); }
    }, 150));
  }
  let channel = null;
  function hear() {
    channel ??= sb.channel("docs").on("postgres_changes", { event: "*", schema: "public", table: "docs" }, (m) => refresh(m.new?.collection ?? m.old?.collection))
      .subscribe((s) => { if (s === "SUBSCRIBED") for (const n of listeners.keys()) refresh(n); });
  }
  // Live changes can be missed while a laptop sleeps, so everything is read again on return and once a minute.
  const again = () => { if (document.visibilityState === "visible") for (const n of listeners.keys()) refresh(n); };
  setInterval(again, 60_000);
  addEventListener("visibilitychange", again);
  addEventListener("online", again);

  const ask = async (prompt) => {
    const { data, error } = await sb.functions.invoke("claude", { body: { prompt } });
    if (error || typeof data?.text !== "string") throw Object.assign(new Error("Claude didn't answer."), { code: error?.context?.status === 429 ? "rate_limited" : "claude_failed" });
    return data.text;
  };

  /** Calls a function that answers in sentences, and passes its sentence on when it says no. */
  const invoke = async (name, body) => {
    const { data, error } = await sb.functions.invoke(name, { body });
    if (!error) return data;
    const said = await error.context?.json?.().catch(() => null);
    throw new Error(said?.message ?? "There's no answer right now. Check your connection and try again.");
  };

  return {
    demo: false,
    auth: {
      ...from,
      onChange: (fn) => sb.auth.onAuthStateChange((_e, session) => setTimeout(() => fn(session ? { id: session.user.id, email: session.user.email } : null))),
      signIn: async (email, password) => {
        const { error } = await sb.auth.signInWithPassword({ email: email.trim(), password });
        if (error) throw new Error(/invalid/i.test(error.message) ? "That email and password don't match." : "Sign-in didn't work. Check your connection and try again.");
      },
      setPassword: async (password) => { const { error } = await sb.auth.updateUser({ password }); if (error) throw new Error(error.message); },
      signOut: () => sb.auth.signOut(),
    },
    db: {
      all,
      listen: (name, on, lost) => { listeners.set(name, { on, lost }); hear(); refresh(name); },
      get: async (path) => { const { p_collection, p_id } = split(path); return check(await sb.from("docs").select("data").eq("collection", p_collection).eq("id", p_id).maybeSingle())?.data ?? null; },
      create: async (path, data) => { const { p_collection, p_id } = split(path); check(await sb.from("docs").insert({ collection: p_collection, id: p_id, data })); refresh(p_collection); },
      /** Changes only the fields given, inside the database, so two people saving at once don't undo each other. */
      merge: async (path, patch) => { check(await sb.rpc("merge_doc", { ...split(path), p_patch: patch })); refresh(split(path).p_collection); },
    },
    intake: {
      paste: (text) => invoke("intake", { paste: text }),
      post: (body) => invoke("post-load", body),
      customers: async () => check(await sb.rpc("known_customers")) ?? [],
      key: async () => { const key = check(await sb.rpc("intake_key")); return key ? { key, url: `${SUPABASE_URL}/functions/v1/intake` } : null; },
    },
    team: async () => Object.fromEntries((check(await sb.rpc("team_names")) ?? []).map((p) => [p.id, p.name])),
    /** Null until a Claude key is set up. Everything that uses it has a plain fallback. */
    claude: async () => {
      const { data } = await sb.functions.invoke("claude", { body: { check: true } }).catch(() => ({}));
      if (!data?.ready) return null;
      return { write: ask, json: async (p) => { const t = await ask(p); return JSON.parse(t.slice(t.indexOf("{"), t.lastIndexOf("}") + 1)); } };
    },
  };
}
