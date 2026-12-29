// Check calls go out from the Gmail account of the person who sends them. The page opens the message ready to go,
// and that person presses Send in Gmail.
export const isEmail = (s) => /^[^\s@<>,;]+@[^\s@<>,;]+\.[^\s@<>,;]+$/.test((s ?? "").trim());
const gmail = (email) => `https://mail.google.com/mail/?${email ? `authuser=${encodeURIComponent(email)}` : ""}`;

export const composeLink = (from, { to, subject, body }) =>
  `${gmail(from)}&view=cm&fs=1&tf=1&to=${encodeURIComponent(to.trim())}&su=${encodeURIComponent(subject)}&body=${encodeURIComponent(body)}`;
/** Everything recent about one order. Carriers and customers both write with the order number in the subject. */
export const repliesLink = (from, ref) => `${gmail(from)}#search/${encodeURIComponent(`"${ref}" newer_than:7d`)}`;
