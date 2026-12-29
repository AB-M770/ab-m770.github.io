// The small script that runs inside the owner's Gmail and hands new load emails to NightAgent. The page shows it with the
// key filled in, to signed-in people only. It reads mail and sends nothing from the mailbox.
export const gmailScript = ({ url, key, groups, domain }) => `// NightAgent: sends new load emails to the team's inbox in NightAgent.
// It reads mail sent to the group addresses below. It never sends, changes or deletes mail.
// Run "start" once. To turn it off, run "stop".
const NIGHTAGENT = ${JSON.stringify(url)};
const KEY = ${JSON.stringify(key)}; // Keep this private.
const DOMAIN = ${JSON.stringify(`@${domain}`)};
const GROUPS = ${JSON.stringify(groups.map((g) => `${g}@${domain}`))};
const MINUTE = 60 * 1000;

function start() {
  stop();
  ScriptApp.newTrigger("sendNewMail").timeBased().everyMinutes(1).create();
  sendNewMail();
}
function stop() {
  ScriptApp.getProjectTriggers().filter((t) => t.getHandlerFunction() === "sendNewMail").forEach((t) => ScriptApp.deleteTrigger(t));
}

function sendNewMail() {
  const lock = LockService.getScriptLock();
  if (!lock.tryLock(1000)) return;
  try {
    const memory = PropertiesService.getScriptProperties();
    const now = Date.now();
    // The first run goes back two days. After that it overlaps by ten minutes, and "done" stops repeats.
    const since = Number(memory.getProperty("since")) || now - 2 * 24 * 60 * MINUTE;
    const from = since - 10 * MINUTE;
    const done = JSON.parse(memory.getProperty("done") || "[]");
    const query = "after:" + Math.floor(from / 1000) + " {" + GROUPS.map((g) => "to:" + g + " cc:" + g + " from:" + g).join(" ") + "}";
    const mail = [];
    let waiting = false;
    GmailApp.search(query, 0, 100).forEach((thread) => {
      const labels = thread.getLabels().map((l) => l.getName());
      if (labels.indexOf("Screen/Noise") >= 0) return;
      const screened = labels.some((l) => l.indexOf("Screen/") === 0);
      thread.getMessages().forEach((m) => {
        const at = m.getDate().getTime();
        if (at < from || m.isDraft() || done.indexOf(m.getId()) >= 0) return;
        // Give the fraud screen three minutes to label it first. A group passes on outside mail under its own address, as "Pat via Expedite".
        const ours = m.getFrom().toLowerCase().indexOf(DOMAIN) >= 0 && !/ via /i.test(m.getFrom());
        if (!screened && now - at < 3 * MINUTE && !ours) { waiting = true; return; }
        mail.push({ m: m, at: at, thread: thread.getId(), labels: labels });
      });
    });
    mail.sort((a, b) => a.at - b.at);
    const beat = Number(memory.getProperty("beat")) || 0;
    if (!mail.length && now - beat < 10 * MINUTE) { if (!waiting) memory.setProperty("since", String(now)); return; }

    let failed = false;
    for (let i = 0; (i < mail.length || i === 0) && Date.now() - now < 4 * MINUTE; i += 5) {
      const some = mail.slice(i, i + 5);
      const answer = UrlFetchApp.fetch(NIGHTAGENT, {
        method: "post", contentType: "application/json", headers: { "x-intake-key": KEY }, muteHttpExceptions: true,
        payload: JSON.stringify({ messages: some.map(pack) }),
      });
      if (answer.getResponseCode() !== 200) throw new Error("NightAgent answered " + answer.getResponseCode());
      const did = JSON.parse(answer.getContentText()).did;
      some.forEach((x, j) => { if (did[j] && did[j].did !== "failed") done.push(x.m.getId()); else if (now - x.at < 60 * MINUTE) failed = true; });
      memory.setProperty("done", JSON.stringify(done.slice(-350)));
      if (i + 5 < mail.length && Date.now() - now >= 4 * MINUTE) failed = true;
    }
    memory.setProperty("beat", String(now));
    if (!failed && !waiting) memory.setProperty("since", String(now));
  } finally {
    lock.releaseLock();
  }
}

function pack(x) {
  const m = x.m;
  const files = m.getAttachments({ includeInlineImages: false }).filter((f) => f.getContentType() === "application/pdf" && f.getSize() < 5000000).slice(0, 3);
  return {
    id: m.getHeader("Message-ID") || m.getId(), thread: x.thread, refs: (m.getHeader("References") + " " + m.getHeader("In-Reply-To")).split(/\\s+/).filter(String),
    from: m.getFrom(), originalFrom: m.getHeader("X-Original-From") || m.getHeader("X-Original-Sender"), replyTo: m.getReplyTo(), subject: m.getSubject(), at: new Date(x.at).toISOString(), text: m.getPlainBody().slice(0, 12000), labels: x.labels,
    files: files.map((f) => ({ name: f.getName(), type: f.getContentType(), data: Utilities.base64Encode(f.getBytes()) })),
  };
}
`;
