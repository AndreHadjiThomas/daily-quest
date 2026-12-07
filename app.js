(() => {
  "use strict";
  const $ = (s) => document.querySelector(s);
  const SVGNS = "http://www.w3.org/2000/svg";
  const STORE = "quest-progress-v1";
  const te = new TextEncoder(), td = new TextDecoder();

  // ---------- crypto (mirror of tools/build.mjs) ----------
  const fromB64 = (s) => Uint8Array.from(atob(s), (c) => c.charCodeAt(0));
  const toB64 = (u8) => btoa(String.fromCharCode(...u8));
  const normalize = (s) =>
    s.normalize("NFD").replace(/[\u0300-\u036f]/g, "").toLowerCase().replace(/œ/g, "oe").replace(/æ/g, "ae").replace(/ß/g, "ss").replace(/[^a-z0-9]/g, "");

  async function aesDecrypt(keyBytes, box) {
    const key = await crypto.subtle.importKey("raw", keyBytes, "AES-GCM", false, ["decrypt"]);
    const pt = await crypto.subtle.decrypt({ name: "AES-GCM", iv: fromB64(box.iv) }, key, fromB64(box.ct));
    return JSON.parse(td.decode(pt));
  }
  async function unwrap(guess, wraps, iterations) {
    const n = normalize(guess);
    if (!n) return null;
    const base = await crypto.subtle.importKey("raw", te.encode(n), "PBKDF2", false, ["deriveKey"]);
    for (const w of wraps) {
      try {
        const k = await crypto.subtle.deriveKey(
          { name: "PBKDF2", salt: fromB64(w.salt), iterations, hash: "SHA-256" },
          base, { name: "AES-GCM", length: 256 }, false, ["decrypt"]
        );
        return new Uint8Array(await crypto.subtle.decrypt({ name: "AES-GCM", iv: fromB64(w.iv) }, k, fromB64(w.ct)));
      } catch { /* wrong guess for this wrap */ }
    }
    return null;
  }

  // ---------- dates ----------
  const iso = (d) => `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, "0")}-${String(d.getDate()).padStart(2, "0")}`;
  // For testing on your own computer only: http://localhost:8000/?today=2026-12-10
  const devToday = ["localhost", "127.0.0.1"].includes(location.hostname)
    ? new URLSearchParams(location.search).get("today") : null;
  const todayISO = () => devToday || iso(new Date());
  const prettyDate = (s) =>
    new Date(s + "T00:00:00").toLocaleDateString(undefined, { weekday: "long", day: "numeric", month: "long" });

  // ---------- state ----------
  let data, state, quest = null, wrongCount = 0, busy = false;
  // Progress lives in localStorage, with a backup cookie holding just the latest key.
  // If either survives, she picks up exactly where she left off.
  const COOKIE = "qp", cookiePath = location.pathname.replace(/[^/]*$/, "");
  const load = () => { try { return JSON.parse(localStorage.getItem(STORE)) || null; } catch { return null; } };
  function save() {
    try { localStorage.setItem(STORE, JSON.stringify(state)); } catch { /* private mode */ }
    const n = solvedCount();
    document.cookie = `${COOKIE}=${encodeURIComponent(JSON.stringify({ n, k: state.keys[n] }))}; max-age=31536000; path=${cookiePath}; SameSite=Lax${location.protocol === "https:" ? "; Secure" : ""}`;
  }
  function clearSaved() {
    localStorage.removeItem(STORE);
    document.cookie = `${COOKIE}=; max-age=0; path=${cookiePath}`;
  }
  function readCookie() {
    const m = document.cookie.match(new RegExp(`(?:^|; )${COOKIE}=([^;]*)`));
    try { return m ? JSON.parse(decodeURIComponent(m[1])) : null; } catch { return null; }
  }
  // Rebuild the full state from "n quests solved" + the key that opens quest n+1.
  async function restoreFrom(n, k, hints = {}) {
    const keys = [...Array(n).fill(""), k];
    let rewards = [];
    if (n > 0) {
      const r = await aesDecrypt(fromB64(k), data.days[n - 1].reward);
      rewards = [...(r.trail || []), r];
    } else {
      await aesDecrypt(fromB64(k), data.days[0].payload); // validates the key
    }
    return { keys, rewards, hints };
  }
  const solvedCount = () => state.keys.length - 1;
  const keyFor = (i) => fromB64(state.keys[i]);

  async function init() {
    // Open the page with ?reset to wipe progress in this browser and return to the login.
    if (new URLSearchParams(location.search).has("reset")) {
      clearSaved();
      history.replaceState(null, "", location.pathname);
    }
    SPRITE.drawOn($("#portrait"));
    data = await (await fetch("quests.enc.json", { cache: "no-store" })).json();
    document.title = data.title;
    $("#login-title").textContent = data.title;
    $("#game-title").textContent = data.title;
    navigator.storage?.persist?.().catch(() => {});
    state = load();
    if (!state?.keys?.length) {
      const c = readCookie();
      state = null;
      if (c && Number.isInteger(c.n) && c.k) {
        try { state = await restoreFrom(c.n, c.k); } catch { /* stale cookie */ }
      }
    }
    state = state || { keys: [], rewards: [], hints: {} };
    if (state.keys.length) { save(); startGame(); } else show("#login");
  }

  function show(sel) {
    document.querySelectorAll(".screen").forEach((s) => s.classList.add("hidden"));
    $(sel).classList.remove("hidden");
  }

  // ---------- login ----------
  $("#login-form").addEventListener("submit", async (e) => {
    e.preventDefault();
    if (busy) return;
    busy = true;
    const msg = $("#login-msg");
    msg.textContent = "The gate is listening…";
    const k0 = await unwrap($("#password").value, data.entry, data.iterations);
    busy = false;
    if (!k0) {
      msg.textContent = "The gate stays shut. Try again.";
      shake($(".scroll-card"));
      return;
    }
    state = { keys: [toB64(k0)], rewards: [], hints: {} };
    save();
    startGame();
  });

  // ---------- game ----------
  let stops = [], pathEl, pathLen, hero, heroFlip = false;

  function startGame() {
    show("#game");
    buildMap();
    placeHero(stops[solvedCount()].len);
    renderAll();
  }

  function renderAll() {
    const n = data.days.length, s = solvedCount();
    $("#progress-pill").textContent = s >= n ? "Treasure found!" : `Day ${s + 1} / ${n}`;
    renderStops();
    renderClues();
    renderQuest();
  }

  async function renderQuest() {
    const box = $("#quest");
    const i = solvedCount();
    clearInterval(renderQuest.timer);

    if (i >= data.days.length) {
      const final = state.rewards[data.days.length - 1];
      box.innerHTML = `<h2>The quest is complete ✨</h2>
        <p>You followed every clue to the end of the map.</p>
        <button id="reveal-again">See the treasure again</button>`;
      $("#reveal-again").onclick = () => showFinale(final);
      return;
    }

    const day = data.days[i];
    if (todayISO() < day.unlock) {
      box.innerHTML = `<h2>Rest, traveller 🌙</h2>
        <p>The next quest appears on <b>${prettyDate(day.unlock)}</b>.</p>
        <p class="countdown" id="countdown"></p>`;
      const tick = () => {
        const ms = new Date(day.unlock + "T00:00:00") - new Date();
        if (ms <= 0 && !devToday) { clearInterval(renderQuest.timer); renderQuest(); return; }
        const h = Math.floor(ms / 3.6e6), m = Math.floor(ms / 6e4) % 60, sec = Math.floor(ms / 1e3) % 60;
        const el = $("#countdown");
        if (el) el.textContent = devToday ? "(dev mode)" : `${h}h ${String(m).padStart(2, "0")}m ${String(sec).padStart(2, "0")}s`;
      };
      tick();
      renderQuest.timer = setInterval(tick, 1000);
      return;
    }

    quest = await aesDecrypt(keyFor(i), day.payload);
    wrongCount = 0;
    const hintShown = state.hints[i];
    const behind = data.days.some((d, j) => j > i && d.unlock <= todayISO());
    box.innerHTML = `
      <p class="eyebrow">Quest ${i + 1} of ${data.days.length}</p>
      <h2>${esc(quest.title)}</h2>
      <blockquote class="riddle">${esc(quest.riddle).replace(/\n/g, "<br>")}</blockquote>
      <form id="answer-form" autocomplete="off">
        <input id="answer" placeholder="Your answer" autocapitalize="none" spellcheck="false" />
        <button type="submit">Answer</button>
      </form>
      <p id="answer-msg" class="msg" role="status"></p>
      ${behind ? `<p class="catchup">Already solved some of these on another phone or browser? Type your most recent answer to skip ahead.</p>` : ""}
      ${quest.hint ? `<div id="hint-zone">${hintShown
        ? `<p class="hint">💡 ${esc(quest.hint)}</p>`
        : `<button class="ghost" id="hint-btn">Need a hint?</button>`}</div>` : ""}`;
    $("#answer-form").addEventListener("submit", onAnswer);
    const hb = $("#hint-btn");
    if (hb) hb.onclick = () => {
      state.hints[i] = true; save();
      $("#hint-zone").innerHTML = `<p class="hint">💡 ${esc(quest.hint)}</p>`;
    };
  }

  const WRONG = [
    "Not quite… the map stays silent.",
    "Hmm, no. Think again, adventurer.",
    "The path doesn't move. Try another word.",
    "So close? Maybe. Try again!",
    "Nope! But I believe in you.",
  ];

  async function onAnswer(e) {
    e.preventDefault();
    if (busy) return;
    const i = solvedCount();
    const input = $("#answer"), msg = $("#answer-msg");
    busy = true;
    msg.textContent = "…";
    let j = i, next = await unwrap(input.value, data.days[i].wraps, data.iterations);
    // a later quest's answer (already unlocked) skips ahead: progress lost on this device
    for (let x = i + 1; !next && x < data.days.length; x++) {
      if (data.days[x].unlock > todayISO()) break;
      const k = await unwrap(input.value, data.days[x].wraps, data.iterations);
      if (k) { j = x; next = k; }
    }
    if (!next) {
      // decoy answers (e.g. the wrong city) get their own teasing reply
      for (const d of data.days[i].decoys || []) {
        const dk = await unwrap(input.value, d.wraps, data.iterations);
        if (dk) {
          busy = false;
          msg.textContent = (await aesDecrypt(dk, d.box)).message;
          shake($("#quest"));
          return;
        }
      }
      busy = false;
      msg.textContent = WRONG[wrongCount++ % WRONG.length];
      shake($("#quest"));
      return;
    }
    const from = stops[i].len;
    if (j === i) {
      const reward = await aesDecrypt(next, data.days[i].reward);
      state.keys.push(toB64(next));
      state.rewards[i] = reward;
      msg.textContent = "✨ Correct!";
    } else {
      state = await restoreFrom(j + 1, toB64(next), state.hints);
      msg.textContent = "✨ Welcome back! Picking up where you left off…";
    }
    save();
    const reward = state.rewards[j];
    await walkTo(from, stops[j + 1].len);
    busy = false;
    renderAll();
    if (reward.final) showFinale(reward);
    else openModal(`
      <p class="eyebrow">Quest ${j + 1} complete</p>
      <h2>${esc(reward.place || "Onward!")}</h2>
      <p>${esc(reward.message || "")}</p>
      ${reward.fragment ? `<div class="fragment">${esc(reward.fragment)}</div>` : ""}
      ${reward.image ? `<img class="reward-img" src="${esc(reward.image)}" alt="">` : ""}`);
  }

  function renderClues() {
    const ul = $("#clues");
    const items = state.rewards.filter(Boolean).map((r) => r.fragment).filter(Boolean);
    ul.innerHTML = items.length
      ? items.map((f) => `<li>${esc(f)}</li>`).join("")
      : `<li class="empty">Nothing yet. Solve today's riddle!</li>`;
  }

  function showFinale(r) {
    confetti();
    openModal(`
      <canvas id="finale-hero" width="128" height="208"></canvas>
      <p class="eyebrow">December 15th · The treasure</p>
      <h2 class="big">${esc(r.destination || r.place || "")}</h2>
      <p>${esc(r.message || "")}</p>
      ${r.image ? `<img class="reward-img" src="${esc(r.image)}" alt="">` : ""}
      ${r.details ? `<p class="details">${esc(r.details).replace(/\n/g, "<br>")}</p>` : ""}
      ${r.recap ? `<h3 class="recap-title">${esc(r.recapTitle || "Every clue was true")}</h3>
        <ul class="recap">${r.recap.map((x) => `<li>${esc(x)}</li>`).join("")}</ul>` : ""}`, "Pack your bags! 🧳");
    SPRITE.drawOn($("#finale-hero"));
  }

  // ---------- map ----------
  const ANCHORS = [
    [90, 620], [215, 560], [330, 615], [450, 545], [380, 440], [235, 400], [165, 290],
    [285, 205], [430, 245], [550, 335], [670, 270], [770, 165], [905, 105],
  ];

  function el(tag, attrs = {}, parent) {
    const e = document.createElementNS(SVGNS, tag);
    for (const [k, v] of Object.entries(attrs)) e.setAttribute(k, v);
    if (parent) parent.appendChild(e);
    return e;
  }

  function smoothPath(pts) {
    let d = `M${pts[0][0]},${pts[0][1]}`;
    for (let i = 0; i < pts.length - 1; i++) {
      const p0 = pts[i - 1] || pts[i], p1 = pts[i], p2 = pts[i + 1], p3 = pts[i + 2] || p2;
      const c1 = [p1[0] + (p2[0] - p0[0]) / 6, p1[1] + (p2[1] - p0[1]) / 6];
      const c2 = [p2[0] - (p3[0] - p1[0]) / 6, p2[1] - (p3[1] - p1[1]) / 6];
      d += ` C${c1},${c2} ${p2}`;
    }
    return d;
  }

  function buildMap() {
    const svg = $("#map");
    svg.innerHTML = `
      <defs>
        <filter id="paper"><feTurbulence type="fractalNoise" baseFrequency="0.9" numOctaves="2" seed="4"/>
          <feColorMatrix values="0 0 0 0 0.45  0 0 0 0 0.32  0 0 0 0 0.18  0 0 0 0.18 0"/>
          <feComposite in2="SourceGraphic" operator="in"/></filter>
        <radialGradient id="vignette" cx="50%" cy="50%" r="70%">
          <stop offset="60%" stop-color="#000" stop-opacity="0"/><stop offset="100%" stop-color="#5a3b1a" stop-opacity=".45"/></radialGradient>
        <pattern id="waves" width="40" height="20" patternUnits="userSpaceOnUse">
          <path d="M0 10 q10 -8 20 0 t20 0" fill="none" stroke="#6f97a8" stroke-width="2" opacity=".6"/></pattern>
      </defs>
      <rect width="1000" height="700" fill="#ecd9b0"/>
      <rect width="1000" height="700" fill="#ecd9b0" filter="url(#paper)"/>
      <path d="M1000 330 C 900 360 860 460 900 560 C 930 640 870 700 820 700 L1000 700 Z" fill="#b9d1d6"/>
      <path d="M1000 330 C 900 360 860 460 900 560 C 930 640 870 700 820 700 L1000 700 Z" fill="url(#waves)"/>
      <path d="M0 0 L180 0 C 150 60 70 90 0 120 Z" fill="#b9d1d6"/>
      <path d="M0 0 L180 0 C 150 60 70 90 0 120 Z" fill="url(#waves)"/>
      <g id="deco"></g>
      <rect width="1000" height="700" fill="url(#vignette)"/>
      <rect x="8" y="8" width="984" height="684" fill="none" stroke="#7a5530" stroke-width="3" rx="6"/>
      <rect x="16" y="16" width="968" height="668" fill="none" stroke="#7a5530" stroke-width="1" rx="4"/>`;
    const deco = $("#deco");
    // mountains
    [[560, 520], [610, 500], [660, 525], [380, 120], [430, 100], [480, 125]].forEach(([x, y]) => {
      el("path", { d: `M${x - 38},${y + 30} L${x},${y - 32} L${x + 38},${y + 30} Z`, fill: "#c9a978", stroke: "#7a5530", "stroke-width": 2 }, deco);
      el("path", { d: `M${x - 12},${y - 13} L${x},${y - 32} L${x + 12},${y - 13} L${x + 4},${y - 8} L${x},${y - 14} L${x - 5},${y - 8} Z`, fill: "#fbf6ea" }, deco);
    });
    // trees
    [[95, 420], [120, 445], [75, 455], [300, 330], [330, 315], [610, 140], [640, 120], [655, 160], [770, 420], [740, 445], [520, 640], [560, 655]].forEach(([x, y]) => {
      el("path", { d: `M${x},${y - 24} L${x - 13},${y + 4} L${x + 13},${y + 4} Z`, fill: "#7f9a63", stroke: "#4f6a3a", "stroke-width": 1.5 }, deco);
      el("rect", { x: x - 2, y: y + 4, width: 4, height: 7, fill: "#6b4a2b" }, deco);
    });
    // compass
    const cg = el("g", { transform: "translate(110 190)", opacity: .8 }, deco);
    el("circle", { r: 34, fill: "none", stroke: "#7a5530", "stroke-width": 2 }, cg);
    el("path", { d: "M0,-44 L8,0 L0,44 L-8,0 Z", fill: "#7a5530" }, cg);
    el("path", { d: "M-44,0 L0,8 L44,0 L0,-8 Z", fill: "#a07a52" }, cg);
    const N = el("text", { y: -50, "text-anchor": "middle", class: "map-label" }, cg); N.textContent = "N";
    // CN Tower, next to the starting point in Toronto
    const [tx, ty] = [ANCHORS[0][0] - 50, ANCHORS[0][1] + 20];
    const tw = el("g", { transform: `translate(${tx} ${ty})` }, deco);
    const towerStyle = { fill: "#c9a978", stroke: "#7a5530", "stroke-width": 2, "stroke-linejoin": "round" };
    el("ellipse", { cx: 0, cy: 2, rx: 18, ry: 4, fill: "#7a5530", opacity: .25 }, tw);
    el("path", { d: "M-13,0 L-3,-88 L3,-88 L13,0 Z", ...towerStyle }, tw);          // main shaft
    el("path", { d: "M-2.5,-100 L-2,-130 L2,-130 L2.5,-100 Z", ...towerStyle }, tw); // upper shaft
    el("rect", { x: -15, y: -100, width: 30, height: 12, rx: 5, ...towerStyle }, tw); // main pod
    el("line", { x1: -15, y1: -94, x2: 15, y2: -94, stroke: "#7a5530", "stroke-width": 1.5 }, tw);
    el("rect", { x: -5, y: -135, width: 10, height: 6, rx: 2, ...towerStyle }, tw);   // sky pod
    el("line", { x1: 0, y1: -135, x2: 0, y2: -172, stroke: "#7a5530", "stroke-width": 2.5, "stroke-linecap": "round" }, tw); // antenna
    el("circle", { cx: 0, cy: -173, r: 2.5, fill: "#b23a2e" }, tw);
    // sea monster, for fun
    el("path", { d: "M900 470 q12 -22 24 0 q12 -22 24 0", fill: "none", stroke: "#4c7484", "stroke-width": 4, "stroke-linecap": "round" }, deco);

    // route
    const d = smoothPath(ANCHORS);
    el("path", { d, fill: "none", stroke: "#8b5a2b", "stroke-width": 4, "stroke-dasharray": "2 12", "stroke-linecap": "round", opacity: .7 }, svg);
    const walked = el("path", { d, id: "walked", fill: "none", stroke: "#b23a2e", "stroke-width": 4, "stroke-linecap": "round" }, svg);
    pathEl = walked;
    pathLen = walked.getTotalLength();

    const n = data.days.length;
    const stopsG = el("g", { id: "stops" }, svg);
    stops = Array.from({ length: n + 1 }, (_, i) => {
      const len = (pathLen * i) / n;
      const p = pathEl.getPointAtLength(len);
      const g = el("g", { transform: `translate(${p.x} ${p.y})` }, stopsG);
      return { len, x: p.x, y: p.y, g };
    });

    // hero on top
    hero = el("g", { id: "hero" }, svg);
    const inner = el("g", { class: "bob" }, hero);
    el("ellipse", { cx: 0, cy: 2, rx: 16, ry: 5, fill: "#000", opacity: .2 }, inner);
    const img = el("image", { href: SPRITE.url.idle, x: -20, y: -65, width: 40, height: 65 }, inner);
    hero.img = img;
  }

  function renderStops() {
    const s = solvedCount(), n = data.days.length;
    stops.forEach((st, i) => {
      const g = st.g;
      g.innerHTML = "";
      const last = i === n;
      const visited = i <= s;
      const isNext = i === s + 1;
      g.setAttribute("class", `stop ${visited ? "visited" : ""} ${isNext ? "next" : ""}`);
      if (last) {
        el("path", { d: "M-16,-16 L16,16 M16,-16 L-16,16", stroke: "#b23a2e", "stroke-width": 8, "stroke-linecap": "round" }, g);
      } else {
        el("circle", { r: isNext ? 13 : 11, fill: visited ? "#b23a2e" : "#f6ecd2", stroke: "#7a5530", "stroke-width": 3 }, g);
        if (!visited) { const q = el("text", { y: 5, "text-anchor": "middle", class: "map-q" }, g); q.textContent = "?"; }
      }
      const name = i === 0 ? "Toronto" : state.rewards[i - 1]?.place;
      if (name) {
        const t = el("text", { y: last ? 38 : 30, "text-anchor": "middle", class: "map-label" }, g);
        t.textContent = name;
      }
      // fog over the far unknown
      if (i > s + 1 && !last) g.setAttribute("opacity", ".45");
    });
    $("#walked").setAttribute("stroke-dasharray", `${stops[Math.min(s, n)].len} ${pathLen}`);
  }

  function placeHero(len) {
    const p = pathEl.getPointAtLength(len);
    hero.setAttribute("transform", `translate(${p.x} ${p.y})${heroFlip ? " scale(-1 1)" : ""}`);
  }

  function walkTo(from, target) {
    return new Promise((resolve) => {
      const dur = 2600, t0 = performance.now();
      hero.classList.add("walking");
      const walked = $("#walked");
      function frame(now) {
        const t = Math.min(1, (now - t0) / dur);
        const e = t < .5 ? 2 * t * t : 1 - Math.pow(-2 * t + 2, 2) / 2;
        const len = from + (target - from) * e;
        const a = pathEl.getPointAtLength(len), b = pathEl.getPointAtLength(Math.min(pathLen, len + 2));
        heroFlip = b.x < a.x;
        placeHero(len);
        walked.setAttribute("stroke-dasharray", `${len} ${pathLen}`);
        hero.img.setAttribute("href", Math.floor(now / 140) % 2 ? SPRITE.url.walk : SPRITE.url.idle);
        if (t < 1) requestAnimationFrame(frame);
        else { hero.img.setAttribute("href", SPRITE.url.idle); hero.classList.remove("walking"); resolve(); }
      }
      requestAnimationFrame(frame);
    });
  }

  // ---------- ui helpers ----------
  function esc(s) {
    return String(s ?? "").replace(/[&<>"']/g, (c) => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;" }[c]));
  }
  function shake(node) {
    node.classList.remove("shake"); void node.offsetWidth; node.classList.add("shake");
  }
  function openModal(html, btn = "Continue") {
    $("#modal-body").innerHTML = html;
    $("#modal-close").textContent = btn;
    $("#modal").classList.remove("hidden");
  }
  $("#modal-close").onclick = () => $("#modal").classList.add("hidden");

  function confetti() {
    const box = $("#confetti");
    const colors = ["#b23a2e", "#e9b949", "#7f9a63", "#6f97a8", "#f2c9ab", "#fff"];
    for (let i = 0; i < 140; i++) {
      const c = document.createElement("i");
      c.style.left = Math.random() * 100 + "vw";
      c.style.background = colors[i % colors.length];
      c.style.animationDelay = Math.random() * 1.5 + "s";
      c.style.animationDuration = 2.5 + Math.random() * 2 + "s";
      c.style.transform = `rotate(${Math.random() * 360}deg)`;
      box.appendChild(c);
    }
    setTimeout(() => (box.innerHTML = ""), 6000);
  }

  init().catch((err) => {
    console.error(err);
    document.body.innerHTML = `<p style="padding:2rem;font-family:sans-serif">The map could not be loaded. Refresh the page.</p>`;
  });
})();
