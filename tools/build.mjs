// Encrypts quests.source.json (SECRET, never committed) into quests.enc.json (public).
//
// How the lock chain works:
//   - The password unlocks key K0.          K0 decrypts riddle #1.
//   - The answer to riddle #1 unlocks K1.   K1 decrypts reward #1 + riddle #2.
//   - ... and so on until the final reward (the destination reveal).
// So even if she opens the page source, she can only read a riddle once she
// has solved the one before it, and the destination only after the very last.
//
// Usage:  node tools/build.mjs
import { readFile, writeFile } from "node:fs/promises";
import { webcrypto as crypto } from "node:crypto";

const ITER = 150000;
const enc = new TextEncoder();
const b64 = (buf) => Buffer.from(buf).toString("base64");

// Must match normalize() in app.js
const normalize = (s) =>
  s.normalize("NFD").replace(/[\u0300-\u036f]/g, "").toLowerCase().replace(/œ/g, "oe").replace(/æ/g, "ae").replace(/ß/g, "ss").replace(/[^a-z0-9]/g, "");

async function encryptWith(keyBytes, obj) {
  const key = await crypto.subtle.importKey("raw", keyBytes, "AES-GCM", false, ["encrypt"]);
  const iv = crypto.getRandomValues(new Uint8Array(12));
  const ct = await crypto.subtle.encrypt({ name: "AES-GCM", iv }, key, enc.encode(JSON.stringify(obj)));
  return { iv: b64(iv), ct: b64(ct) };
}

// Wrap a random day key under each accepted spelling of a password/answer.
async function wrap(keyBytes, secrets) {
  const out = [];
  for (const s of secrets) {
    const n = normalize(s);
    if (!n) throw new Error(`Empty answer after normalizing: "${s}"`);
    const salt = crypto.getRandomValues(new Uint8Array(16));
    const base = await crypto.subtle.importKey("raw", enc.encode(n), "PBKDF2", false, ["deriveKey"]);
    const k = await crypto.subtle.deriveKey(
      { name: "PBKDF2", salt, iterations: ITER, hash: "SHA-256" },
      base, { name: "AES-GCM", length: 256 }, false, ["encrypt"]
    );
    const iv = crypto.getRandomValues(new Uint8Array(12));
    const ct = await crypto.subtle.encrypt({ name: "AES-GCM", iv }, k, keyBytes);
    out.push({ salt: b64(salt), iv: b64(iv), ct: b64(ct) });
  }
  // shuffle so the order doesn't leak which spelling is "main"
  return out.sort(() => Math.random() - 0.5);
}

const addDays = (iso, n) => {
  const d = new Date(iso + "T00:00:00Z");
  d.setUTCDate(d.getUTCDate() + n);
  return d.toISOString().slice(0, 10);
};

const src = JSON.parse(await readFile(new URL("../quests.source.json", import.meta.url), "utf8"));
const days = src.days;
if (!days?.length) throw new Error("No days in quests.source.json");

// Keys are kept in a secret local file so rebuilding (e.g. to fix a typo or
// change the password) does NOT invalidate the progress saved in her browser.
const KEYFILE = new URL("../quests.keys.json", import.meta.url);
let saved = [];
try { saved = JSON.parse(await readFile(KEYFILE, "utf8")); } catch { /* first build */ }
const keys = Array.from({ length: days.length + 1 }, (_, i) =>
  saved[i] ? new Uint8Array(Buffer.from(saved[i], "base64")) : crypto.getRandomValues(new Uint8Array(32)));
await writeFile(KEYFILE, JSON.stringify(keys.map(b64)));

const out = {
  title: src.title,
  heroName: src.heroName,
  iterations: ITER,
  entry: await wrap(keys[0], [src.password, ...(src.passwordAlternatives || [])]),
  days: [],
};

for (let i = 0; i < days.length; i++) {
  const d = days[i];
  const isLast = i === days.length - 1;
  out.days.push({
    unlock: d.unlock || addDays(src.startDate, i),
    payload: await encryptWith(keys[i], { title: d.title, riddle: d.riddle, hint: d.hint || null }),
    wraps: await wrap(keys[i + 1], d.answers),
    // trail = earlier places/clues, so progress can be rebuilt from the latest key alone
    reward: await encryptWith(keys[i + 1], {
      ...d.reward, final: isLast,
      trail: days.slice(0, i).map((x) => ({ place: x.reward.place, fragment: x.reward.fragment })),
    }),
    decoys: await Promise.all((d.decoys || []).map(async (dc) => {
      const dk = crypto.getRandomValues(new Uint8Array(32));
      return { wraps: await wrap(dk, dc.answers), box: await encryptWith(dk, { message: dc.message }) };
    })),
  });
}

await writeFile(new URL("../quests.enc.json", import.meta.url), JSON.stringify(out));
console.log(`Built ${days.length} quests:`);
out.days.forEach((d, i) => console.log(`  Day ${i + 1}: unlocks ${d.unlock}  (${days[i].answers.length} accepted answer(s))`));
