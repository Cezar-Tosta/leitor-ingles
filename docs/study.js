"use strict";
// Estudo: repetição espaçada, tela "Hoje", palavras conhecidas, áudio do texto,
// ditado, tradução PT→EN e importação de artigos por link.
// Depende de app.js (sb, state, db, esc, norm, ...) e lemma.js.

// ============================================================ datas
const DAY_MS = 86400000;
const startOfDay = (d = new Date()) => { const x = new Date(d); x.setHours(0, 0, 0, 0); return x; };
const dateStr = (d = new Date()) => `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, "0")}-${String(d.getDate()).padStart(2, "0")}`;
const endOfToday = () => new Date(startOfDay().getTime() + DAY_MS - 1);

// ============================================================ repetição espaçada
// Notas: 1 = errei, 2 = difícil, 3 = bom, 4 = fácil (inspirado no algoritmo do Anki)
function schedule(w, grade, jitter = true) {
  let ease = w.ease || 2.5, iv = w.interval_days || 0, lapses = w.lapses || 0;
  let due;
  if (grade === 1) {
    if (iv >= 1) lapses++;
    ease = Math.max(1.3, ease - 0.2);
    iv = 0;
    due = new Date(Date.now() + 10 * 60000); // volta em 10 minutos
  } else {
    if (iv < 1) {
      iv = grade === 4 ? 4 : 1;
    } else {
      const mult = grade === 2 ? 1.2 : grade === 3 ? ease : ease * 1.3;
      const fuzz = jitter ? 0.95 + Math.random() * 0.1 : 1;
      iv = Math.max(iv + 1, Math.round(iv * mult * fuzz));
    }
    if (grade === 2) ease = Math.max(1.3, ease - 0.15);
    if (grade === 4) ease += 0.15;
    due = new Date(startOfDay().getTime() + iv * DAY_MS + 3 * 3600000); // disponível desde as 3h daquele dia
  }
  return { ease: Math.round(ease * 100) / 100, interval_days: iv, lapses, due: due.toISOString() };
}

function intervalLabel(w, grade) {
  if (grade === 1) return "10 min";
  const iv = schedule(w, grade, false).interval_days;
  if (iv < 30) return iv + (iv === 1 ? " dia" : " dias");
  if (iv < 365) return Math.round(iv / 30) + (Math.round(iv / 30) === 1 ? " mês" : " meses");
  return (iv / 365).toFixed(1).replace(".0", "") + " ano(s)";
}

const isDue = (w) => !w.learned && new Date(w.due || 0) <= endOfToday();
const dueWords = () => state.words.filter(isDue).sort((a, b) => new Date(a.due) - new Date(b.due));

// Registra a revisão de uma palavra (aceita nota 1–4 ou true/false)
async function reviewWordSRS(w, grade) {
  if (grade === true) grade = 3;
  if (grade === false) grade = 1;
  const fields = {
    reviews: (w.reviews || 0) + 1,
    correct: (w.correct || 0) + (grade > 1 ? 1 : 0),
    last_review: new Date().toISOString(),
    ...schedule(w, grade),
  };
  Object.assign(w, fields);
  check(await sb.from("ingles_palavras").update(fields).eq("id", w.id));
  bumpDay(grade > 1);
}

// ============================================================ dias de estudo (meta e sequência)
const days = { today: null, list: [] };

async function loadDays() {
  const since = dateStr(new Date(Date.now() - 400 * DAY_MS));
  days.list = check(await sb.from("ingles_dias").select("*").gte("dia", since).order("dia", { ascending: false }));
  days.today = days.list.find((r) => r.dia === dateStr()) || null;
  if (!days.today) {
    days.today = { dia: dateStr(), revisoes: 0, acertos: 0 };
    days.list.unshift(days.today);
  }
}

async function bumpDay(ok) {
  if (!days.today || days.today.dia !== dateStr()) await loadDays();
  days.today.revisoes++;
  if (ok) days.today.acertos++;
  const { error } = await sb.from("ingles_dias").upsert(
    { dia: days.today.dia, revisoes: days.today.revisoes, acertos: days.today.acertos },
    { onConflict: "user_id,dia" },
  );
  if (error) console.warn(error);
}

function streak() {
  const active = new Set(days.list.filter((r) => r.revisoes > 0).map((r) => r.dia));
  let d = new Date();
  if (!active.has(dateStr(d))) d = new Date(Date.now() - DAY_MS); // hoje ainda não conta
  let n = 0;
  while (active.has(dateStr(d))) { n++; d = new Date(d.getTime() - DAY_MS); }
  return n;
}

// ============================================================ palavras conhecidas
state.known = new Set();
state.knownLemmas = new Set();

async function loadKnown() {
  const all = [];
  for (let from = 0; ; from += 1000) {
    const rows = check(await sb.from("ingles_conhecidas").select("palavra").range(from, from + 999));
    all.push(...rows.map((r) => r.palavra));
    if (rows.length < 1000) break;
  }
  state.known = new Set(all);
  state.knownLemmas = new Set();
  for (const k of state.known) for (const l of lemmas(k)) state.knownLemmas.add(l);
  knownCache.clear();
}

const knownCache = new Map();
function isKnownWord(n) {
  if (knownCache.has(n)) return knownCache.get(n);
  let ok = false;
  for (const l of lemmas(n)) if (state.knownLemmas.has(l)) { ok = true; break; }
  knownCache.set(n, ok);
  return ok;
}

async function addKnown(words) {
  const fresh = [...new Set(words.map(baseForm))].filter((w) => w && !state.known.has(w));
  for (let i = 0; i < fresh.length; i += 500) {
    check(await sb.from("ingles_conhecidas").upsert(
      fresh.slice(i, i + 500).map((palavra) => ({ palavra })),
      { onConflict: "user_id,palavra", ignoreDuplicates: true },
    ));
  }
  for (const w of fresh) { state.known.add(w); for (const l of lemmas(w)) state.knownLemmas.add(l); }
  knownCache.clear();
  return fresh.length;
}

async function removeKnown(word) {
  const b = baseForm(word);
  check(await sb.from("ingles_conhecidas").delete().in("palavra", [b, norm(word)]));
  await loadKnown();
}

// Situação de uma palavra do texto: saved | learning-phrase | known | new
function classifyToken(n, raw, first) {
  const w = state.formIndex.get(n);
  if (w) return w.learned ? "known" : "saved";
  if (n.length === 1) return "known";
  if (!first && /^[A-Z]/.test(raw)) return "known"; // nome próprio no meio da frase
  return isKnownWord(n) ? "known" : "new";
}

function splitParagraphs(content) {
  return content.replace(/\r\n?/g, "\n").split(/\n\s*\n/).map((p) => p.trim()).filter(Boolean);
}

// Estatísticas de um texto: % de palavras conhecidas, em estudo e novas
function textStats(content) {
  let total = 0, known = 0, saved = 0;
  const fresh = new Set();
  for (const p of splitParagraphs(content)) {
    for (const [s, e] of sentenceRanges(p)) {
      let first = true;
      for (const m of p.slice(s, e).matchAll(WORD_RE)) {
        const n = norm(m[0]);
        const c = classifyToken(n, m[0], first);
        first = false;
        total++;
        if (c === "known") known++;
        else if (c === "saved") saved++;
        else fresh.add(baseForm(n));
      }
    }
  }
  return { total, known, saved, newTypes: fresh.size, pct: total ? Math.floor((100 * known) / total) : 0 };
}

function statsBadge(st) {
  const cls = st.pct >= 95 ? "lvl-ok" : st.pct >= 85 ? "lvl-mid" : "lvl-hard";
  return `<span class="lvl ${cls}" title="Ideal para leitura: 95% ou mais">${st.pct}% conhecido</span>
    <span class="muted small">${st.newTypes} novas · ${st.saved} em estudo</span>`;
}

// ============================================================ tela "Hoje"
async function viewToday() {
  const [texts] = await Promise.all([db.listTexts(), loadWords(), loadDays()]);
  const due = dueWords();
  const goal = Number(store("dailyGoal")) || 20;
  const done = days.today.revisoes;
  const pct = Math.min(100, Math.round((100 * done) / goal));
  const st = streak();
  const lastT = texts.find((t) => t.id === Number(store("lastText")));
  const savedToday = state.words.filter((w) => dateStr(new Date(w.created_at)) === dateStr()).length;

  // previsão: revisões nos próximos 7 dias
  const fc = [];
  for (let k = 1; k <= 7; k++) {
    const d0 = startOfDay(new Date(Date.now() + k * DAY_MS)).getTime();
    const n = state.words.filter((w) => !w.learned && new Date(w.due) >= d0 && new Date(w.due) < d0 + DAY_MS).length;
    fc.push({ label: k === 1 ? "amanhã" : new Date(d0).toLocaleDateString("pt-BR", { weekday: "short" }).replace(".", ""), n });
  }
  // últimos 7 dias
  const active = new Set(days.list.filter((r) => r.revisoes > 0).map((r) => r.dia));
  const week = [];
  for (let k = 6; k >= 0; k--) {
    const d = new Date(Date.now() - k * DAY_MS);
    week.push({ on: active.has(dateStr(d)), label: d.toLocaleDateString("pt-BR", { weekday: "narrow" }), today: k === 0 });
  }
  // sugestão de texto: o mais "legível" que não é o atual
  const suggestion = texts
    .filter((t) => t.id !== lastT?.id)
    .map((t) => ({ t, st: textStats(t.conteudo) }))
    .filter((x) => x.st.pct < 100)
    .sort((a, b) => b.st.pct - a.st.pct)[0];

  const hour = new Date().getHours();
  $app.innerHTML = `
    <h1>${hour < 12 ? "Bom dia" : hour < 18 ? "Boa tarde" : "Boa noite"} 👋</h1>
    <p class="muted">${new Date().toLocaleDateString("pt-BR", { weekday: "long", day: "numeric", month: "long" })}</p>

    <div class="today-grid">
      <section class="tcard">
        <div class="tlabel">Sequência</div>
        <div class="tbig">🔥 ${st} ${st === 1 ? "dia" : "dias"}</div>
        <div class="week">${week.map((d) => `<span class="wd ${d.on ? "on" : ""} ${d.today ? "today" : ""}" title="${d.on ? "estudou" : "sem estudo"}">${esc(d.label)}</span>`).join("")}</div>
      </section>

      <section class="tcard">
        <div class="tlabel">Meta de hoje</div>
        <div class="tbig">${done} <span class="muted">/ <button class="goal-btn" id="goal" title="Alterar meta">${goal}</button> revisões</span></div>
        <div class="progress"><span style="width:${pct}%"></span></div>
        <div class="muted small">${pct >= 100 ? "Meta cumprida! 🎉" : `faltam ${goal - done}`}</div>
      </section>
    </div>

    <section class="tcard main">
      <div class="row">
        <div class="spacer">
          <div class="tlabel">Revisões para hoje</div>
          <div class="tbig">${due.length}</div>
          <div class="muted small">${due.length ? "palavras no ponto certo para revisar" : "Tudo em dia! ✓"} · ${savedToday} salvas hoje</div>
        </div>
        ${due.length ? `<a class="btn primary big" href="#/review">Revisar agora</a>` : `<a class="btn" href="#/ex">Fazer exercícios</a>`}
      </div>
      <div class="forecast small muted">Próximos dias: ${fc.map((f) => `<span><b>${f.n}</b> ${esc(f.label)}</span>`).join(" · ")}</div>
    </section>

    <div class="today-grid">
      <section class="tcard">
        <div class="tlabel">Leitura</div>
        ${lastT ? `<div><b>#${lastT.num} ${esc(lastT.titulo)}</b></div><div class="lvl-line">${statsBadge(textStats(lastT.conteudo))}</div>
          <a class="btn sm" href="#/read/${lastT.id}">Continuar lendo →</a>` : `<p class="muted small">Nenhum texto aberto ainda.</p>`}
        ${suggestion ? `<div class="sugg muted small">Sugestão: <a href="#/read/${suggestion.t.id}">#${suggestion.t.num} ${esc(suggestion.t.titulo)}</a> (${suggestion.st.pct}% conhecido)</div>` : ""}
        <a class="btn sm" href="#/texts" style="margin-top:6px">Todos os textos</a>
      </section>
      <section class="tcard">
        <div class="tlabel">Praticar</div>
        <div class="row">
          <a class="btn sm" href="#/ex">✍ Exercícios</a>
          <a class="btn sm" href="#/ex" data-mode="dictation">🎧 Ditado</a>
          <a class="btn sm" href="#/ex" data-mode="translate">PT→EN Traduzir</a>
        </div>
        <p class="muted small">Ordem sugerida: revisões → leitura (com áudio) → exercícios.</p>
      </section>
    </div>
  `;
  document.getElementById("goal").onclick = () => {
    const opts = [10, 20, 30, 50];
    const next = opts[(opts.indexOf(goal) + 1) % opts.length];
    store("dailyGoal", String(next));
    viewToday();
  };
  $app.querySelectorAll("[data-mode]").forEach((a) => a.addEventListener("click", () => store("exMode", a.dataset.mode)));
}

// ============================================================ revisão (repetição espaçada)
async function viewReviewSRS(extra = false) {
  await Promise.all([loadWords(), days.today ? null : loadDays()]);
  let queue = dueWords();
  if (!queue.length && extra) {
    queue = state.words.filter((w) => !w.learned).sort((a, b) => new Date(a.due) - new Date(b.due)).slice(0, 10);
  }
  const total = queue.length;
  let doneCount = 0, right = 0;

  const show = () => {
    document.onkeydown = null;
    if (!queue.length) {
      $app.innerHTML = total
        ? `<h1>Revisar</h1><div class="flash"><div class="term">Revisões concluídas 🎉</div>
            <p>${right} de ${doneCount} lembradas de primeira.</p>
            <div class="row"><a class="btn primary" href="#/">Voltar para Hoje</a><a class="btn" href="#/ex">Fazer exercícios</a></div></div>`
        : `<h1>Revisar</h1><div class="empty muted">
            ${state.words.length ? "Nenhuma palavra para revisar hoje. ✓<br>O próximo lote aparece na tela Hoje." : "Salve palavras durante a leitura para começar."}
            ${state.words.length ? `<div class="row" style="justify-content:center;margin-top:12px"><button class="btn" id="extra">Revisar mesmo assim (adiantar 10)</button></div>` : ""}</div>`;
      const ex = document.getElementById("extra");
      if (ex) ex.onclick = () => viewReviewSRS(true);
      return;
    }
    const w = queue[0];
    const ctx = w.contexts.length ? w.contexts[Math.floor(Math.random() * w.contexts.length)] : null;
    $app.innerHTML = `
      <h1>Revisar</h1>
      <div class="muted small">${queue.length} restante(s) · Você lembra o significado?</div>
      <div class="flash">
        <div class="term">${esc(w.term)} <button class="btn sm" id="sp">🔊</button></div>
        ${w.pos ? `<div class="pos-line" style="justify-content:center">${posBadges(w.pos)}</div>` : ""}
        ${ctx ? `<div class="context">${markTerm(ctx.sentence, w.term)}<div class="ctx-src">${esc(ctx.source)}</div></div>` : ""}
        <div class="answer" id="ans" hidden>
          <div class="tr">${esc(w.translation || "—")}</div>
          ${w.meaning ? `<p class="small">${esc(w.meaning)}</p>` : ""}
          ${w.notes ? `<p class="small muted">${esc(w.notes)}</p>` : ""}
        </div>
        <div class="row" id="b1"><button class="btn primary" id="reveal">Mostrar resposta</button></div>
        <div class="srs-btns" id="b2" hidden>
          ${[[1, "Errei", "bad"], [2, "Difícil", "hard"], [3, "Bom", "good"], [4, "Fácil", "easy"]].map(([g, l, c]) =>
            `<button class="srs ${c}" data-g="${g}"><b>${l}</b><span>${intervalLabel(w, g)}</span><kbd>${g}</kbd></button>`).join("")}
        </div>
        <div class="row" id="b3" hidden><button class="btn sm" id="learn">Já sei muito bem — tirar das revisões</button></div>
      </div>`;
    const reveal = () => {
      document.getElementById("ans").hidden = false;
      document.getElementById("b1").hidden = true;
      document.getElementById("b2").hidden = false;
      document.getElementById("b3").hidden = false;
    };
    let busy = false;
    const answer = async (g) => {
      if (busy) return;
      busy = true;
      queue.shift();
      if (!w._seen) { doneCount++; if (g > 1) right++; }
      w._seen = true;
      if (g === 1) queue.push(w); // errou: volta no fim desta sessão
      await reviewWordSRS(w, g);
      show();
    };
    document.getElementById("sp").onclick = () => speak(w.term);
    document.getElementById("reveal").onclick = reveal;
    document.getElementById("b2").onclick = (e) => { const b = e.target.closest("[data-g]"); if (b) answer(Number(b.dataset.g)); };
    document.getElementById("learn").onclick = async () => {
      queue.shift();
      await db.updateWord(w.id, { learned: true });
      await addKnown([w.term]).catch(() => 0);
      w.learned = true;
      show();
    };
    document.onkeydown = (e) => {
      if (e.target.matches("input, textarea")) return;
      if ((e.key === " " || e.key === "Enter") && !document.getElementById("b1").hidden) { e.preventDefault(); reveal(); }
      else if (/^[1-4]$/.test(e.key) && !document.getElementById("b2").hidden) answer(Number(e.key));
    };
  };
  show();
}

// ============================================================ áudio do texto (leitura em voz alta)
const player = { playing: false, idx: 0, token: 0, timer: null };

function englishVoices() {
  return (speechSynthesis?.getVoices() || []).filter((v) => /^en[-_]/i.test(v.lang));
}

function pickVoice() {
  const voices = englishVoices();
  const saved = store("voice");
  return voices.find((v) => v.voiceURI === saved)
    || voices.find((v) => /en[-_]US/i.test(v.lang) && /natural|google|samantha|aria|jenny/i.test(v.name))
    || voices.find((v) => /en[-_]US/i.test(v.lang)) || voices[0] || null;
}

function playerBarHtml() {
  if (!("speechSynthesis" in window)) return "";
  const rate = store("rate") || "0.9";
  return `
    <div class="player" id="player">
      <button class="btn sm primary" id="pl-play" title="Ouvir o texto">▶ Ouvir</button>
      <button class="btn sm" id="pl-prev" title="Frase anterior">⏮</button>
      <button class="btn sm" id="pl-again" title="Repetir a frase">⟲</button>
      <button class="btn sm" id="pl-next" title="Próxima frase">⏭</button>
      <select id="pl-rate" title="Velocidade">
        ${["0.6", "0.75", "0.9", "1", "1.15"].map((r) => `<option value="${r}" ${r === rate ? "selected" : ""}>${r}×</option>`).join("")}
      </select>
      <label class="small pl-shadow" title="Pausa depois de cada frase para você repetir em voz alta"><input type="checkbox" id="pl-shadow" ${store("shadow") === "1" ? "checked" : ""}> repetir junto</label>
      <select id="pl-voice" title="Voz"></select>
    </div>`;
}

function setupPlayer() {
  const $bar = document.getElementById("player");
  if (!$bar) return;
  const fillVoices = () => {
    const sel = document.getElementById("pl-voice");
    if (!sel) return;
    const v = pickVoice();
    sel.innerHTML = englishVoices().map((x) => `<option value="${esc(x.voiceURI)}" ${x === v ? "selected" : ""}>${esc(x.name.replace(/Microsoft |Google /, ""))} (${esc(x.lang)})</option>`).join("");
    sel.hidden = !sel.options.length;
  };
  fillVoices();
  speechSynthesis.onvoiceschanged = fillVoices;
  document.getElementById("pl-voice").onchange = (e) => store("voice", e.target.value);
  document.getElementById("pl-rate").onchange = (e) => store("rate", e.target.value);
  document.getElementById("pl-shadow").onchange = (e) => store("shadow", e.target.checked ? "1" : "0");
  document.getElementById("pl-play").onclick = () => {
    if (player.playing) return stopPlayer(true);
    const fromTap = lastTap != null ? state.toks[lastTap]?.sent : null;
    playFrom(fromTap ?? player.idx ?? 0);
  };
  document.getElementById("pl-again").onclick = () => playFrom(player.idx, true);
  document.getElementById("pl-prev").onclick = () => playFrom(Math.max(0, player.idx - 1), !player.playing);
  document.getElementById("pl-next").onclick = () => playFrom(Math.min(state.sents.length - 1, player.idx + 1), !player.playing);
}

function highlightSentence(k) {
  document.querySelectorAll("#reader .w.reading").forEach((e) => e.classList.remove("reading"));
  if (k == null) return;
  const toks = state.toks.filter((t) => t.sent === k);
  toks.forEach((t) => t.el.classList.add("reading"));
  const el = toks[0]?.el;
  if (el) {
    const r = el.getBoundingClientRect();
    if (r.top < 80 || r.bottom > window.innerHeight - 140) el.scrollIntoView({ block: "center", behavior: "smooth" });
  }
}

function playFrom(k, single = false) {
  if (!state.sents?.length) return;
  speechSynthesis.cancel();
  clearTimeout(player.timer);
  player.playing = true;
  player.idx = k;
  const my = ++player.token;
  document.getElementById("pl-play")?.replaceChildren("⏸ Pausar");
  const s = state.sents[k];
  const u = new SpeechSynthesisUtterance(s.text);
  const v = pickVoice();
  if (v) u.voice = v;
  u.lang = v?.lang || "en-US";
  u.rate = Number(store("rate") || "0.9");
  highlightSentence(k);
  const t0 = performance.now();
  u.onend = () => {
    if (my !== player.token || !player.playing) return;
    if (single || k + 1 >= state.sents.length) return stopPlayer(true, single ? k : 0);
    const wait = store("shadow") === "1" ? Math.max(1200, (performance.now() - t0) * 1.1) : 250;
    player.timer = setTimeout(() => { if (my === player.token && player.playing) playFrom(k + 1); }, wait);
  };
  u.onerror = () => { if (my === player.token) stopPlayer(true); };
  speechSynthesis.speak(u);
}

function stopPlayer(keepPos = false, pos) {
  player.playing = false;
  player.token++;
  clearTimeout(player.timer);
  if ("speechSynthesis" in window) speechSynthesis.cancel();
  if (!keepPos) player.idx = 0;
  if (pos != null) player.idx = pos;
  highlightSentence(null);
  document.getElementById("pl-play")?.replaceChildren("▶ Ouvir");
}

// ============================================================ comparação palavra a palavra (ditado / tradução)
const wordsOf = (s) => (norm(s).match(/[a-zà-ÿ0-9]+(?:'[a-zà-ÿ]+)?/g) || []);

// Alinha as palavras esperadas com as digitadas (LCS) e marca acertos/erros
function wordDiff(expected, typed) {
  const a = wordsOf(expected), b = wordsOf(typed);
  const dp = Array.from({ length: a.length + 1 }, () => new Array(b.length + 1).fill(0));
  for (let i = a.length - 1; i >= 0; i--) for (let j = b.length - 1; j >= 0; j--) {
    dp[i][j] = a[i] === b[j] ? dp[i + 1][j + 1] + 1 : Math.max(dp[i + 1][j], dp[i][j + 1]);
  }
  const ok = new Array(a.length).fill(false);
  const extra = [];
  let i = 0, j = 0;
  while (i < a.length && j < b.length) {
    if (a[i] === b[j]) { ok[i] = true; i++; j++; }
    else if (dp[i + 1][j] >= dp[i][j + 1]) i++;
    else { extra.push(b[j]); j++; }
  }
  while (j < b.length) extra.push(b[j++]);
  const hits = ok.filter(Boolean).length;
  return { words: a, ok, extra, score: a.length ? hits / Math.max(a.length, b.length) : 0 };
}

// Frase original com cada palavra marcada (verde = acertou, vermelho = faltou/errou)
function diffHtml(expected, d) {
  let k = 0;
  return esc(expected).replace(/[A-Za-zÀ-ÿ0-9]+(?:(?:'|&#39;|’)[A-Za-zÀ-ÿ]+)?/g, (m) => {
    const cls = d.ok[k++] ? "d-ok" : "d-miss";
    return `<span class="${cls}">${m}</span>`;
  });
}

function speakSentence(text, rate) {
  if (!("speechSynthesis" in window)) return;
  speechSynthesis.cancel();
  const u = new SpeechSynthesisUtterance(text);
  const v = pickVoice();
  if (v) u.voice = v;
  u.lang = v?.lang || "en-US";
  u.rate = rate;
  speechSynthesis.speak(u);
}

// ============================================================ exercício: ditado
// Trecho curto do contexto para o ditado: o termo + vizinhos, no máximo `max` palavras
function dictationSnippet(cloze, max = 3) {
  const W = /[A-Za-zÀ-ÿ0-9]+(?:['’][A-Za-zÀ-ÿ]+)?/g;
  const out = cloze.answer.match(W) || [cloze.answer];
  const before = cloze.before.match(W) || [], after = cloze.after.match(W) || [];
  let b = before.length - 1, a = 0, turn = 0;
  while (out.length < max && (b >= 0 || a < after.length)) {
    if ((turn++ % 2 === 0 && b >= 0) || a >= after.length) out.unshift(before[b--]);
    else out.push(after[a++]);
  }
  return out.join(" ");
}

function renderDictation($ex, head, { w, cloze }, next) {
  const sentence = dictationSnippet(cloze);
  $ex.innerHTML = `
    <div class="flash ex">
      ${head}
      <h3>Ditado</h3>
      <p class="small">Ouça e escreva o trecho (até 3 palavras). Ele contém <b>${esc(w.term)}</b>.</p>
      <div class="row">
        <button class="btn primary" id="play">🔊 Ouvir</button>
        <button class="btn" id="slow">🐢 Devagar</button>
      </div>
      <input id="txt" class="ex-text" placeholder="Escreva o que ouviu…" autocapitalize="off" autocorrect="off" spellcheck="false">
      <div id="fb" class="ex-fb"></div>
      <div class="row"><button class="btn primary" id="check">Verificar</button><button class="btn" id="skip">Pular</button></div>
    </div>`;
  const $txt = document.getElementById("txt"), $check = document.getElementById("check");
  let done = false, ok = false;
  document.getElementById("play").onclick = () => speakSentence(sentence, 0.9);
  document.getElementById("slow").onclick = () => speakSentence(sentence, 0.6);
  document.getElementById("skip").onclick = () => next(false);
  setTimeout(() => speakSentence(sentence, 0.9), 300);
  $check.onclick = async () => {
    if (done) return next(ok);
    const typed = $txt.value.trim();
    if (!typed) return $txt.focus();
    done = true;
    const d = wordDiff(sentence, typed);
    ok = d.score >= 0.9;
    const pct = Math.round(d.score * 100);
    document.getElementById("fb").innerHTML = `
      <p class="${ok ? "ok-text" : "bad-text"}">${ok ? "✓" : "✗"} ${pct}% das palavras certas</p>
      <div class="context diff">${diffHtml(sentence, d)}</div>
      ${d.extra.length ? `<p class="small muted">Palavras a mais ou escritas diferente: ${d.extra.map((x) => `<s>${esc(x)}</s>`).join(" ")}</p>` : ""}
      <p class="small muted" id="fb-tr">traduzindo…</p>
      <p class="small muted ctx-src">Frase completa: ${esc(cloze.sentence)}</p>`;
    $check.textContent = "Próximo →";
    $txt.disabled = true;
    reviewWordSRS(w, ok);
    const t = await lookup(sentence, false);
    const $tr = document.getElementById("fb-tr");
    if ($tr) $tr.textContent = t.translation?.main || "";
  };
  $txt.addEventListener("keydown", (e) => { if (e.key === "Enter" && !e.shiftKey) { e.preventDefault(); $check.click(); } });
}

// ============================================================ exercício: traduzir PT → EN
async function renderTranslate($ex, head, { w, cloze }, next) {
  const sentence = cloze.sentence;
  $ex.innerHTML = `<div class="flash ex">${head}<h3>Traduza para o inglês</h3><p class="muted">Carregando…</p></div>`;
  const t = await lookup(sentence, false);
  const pt = t.translation?.main;
  if (!pt) { $ex.innerHTML = `<div class="flash ex">${head}<p class="muted">Sem tradução disponível agora.</p><button class="btn" id="skip">Pular</button></div>`; document.getElementById("skip").onclick = () => next(false); return; }
  $ex.innerHTML = `
    <div class="flash ex">
      ${head}
      <h3>Traduza para o inglês</h3>
      <div class="context pt">${esc(pt)}</div>
      <p class="small">Use <b>${esc(w.term)}</b> <span class="muted">(${esc(w.translation || "")})</span>. ${posBadges(w.pos)}</p>
      <textarea id="txt" class="ex-text" rows="3" placeholder="Your translation…" autocapitalize="sentences"></textarea>
      <div id="fb" class="ex-fb"></div>
      <div class="row" id="act"><button class="btn primary" id="check">Verificar</button><button class="btn" id="skip">Pular</button></div>
    </div>`;
  const $txt = document.getElementById("txt");
  $txt.focus();
  document.getElementById("skip").onclick = () => next(false);
  document.getElementById("check").onclick = async () => {
    const typed = $txt.value.trim();
    if (!typed) return $txt.focus();
    $txt.disabled = true;
    const d = wordDiff(sentence, typed);
    const used = termRegex(w.term).test(typed);
    const auto = d.score >= 0.8 && used;
    const errs = await grammarCheck(typed);
    document.getElementById("fb").innerHTML = `
      <p class="${used ? "ok-text" : "bad-text"}">${used ? `✓ Você usou <b>${esc(w.term)}</b>.` : `⚠ Você não usou <b>${esc(w.term)}</b>.`}</p>
      ${errs?.length ? `<div class="context">${markErrors(typed, errs)}</div><ul class="ex-errs">${errs.map((e) => `<li><b>“${esc(e.bad)}”</b> ${e.fixes.length ? "→ " + e.fixes.map(esc).join(" / ") : ""}<br><span class="muted small">${esc(e.msg)}</span></li>`).join("")}</ul>` : errs ? `<p class="ok-text">✓ Sem erros de gramática encontrados.</p>` : ""}
      <p class="small">Frase original (${Math.round(d.score * 100)}% igual):</p>
      <div class="context diff">${diffHtml(sentence, d)}<div class="ctx-src">${esc(cloze.source)}</div></div>
      <p class="small muted">Existem várias traduções corretas — compare o sentido, não só as palavras.</p>`;
    document.getElementById("act").innerHTML = auto
      ? `<button class="btn primary" id="go-ok">Próximo →</button>`
      : `<span class="small">Sua versão estava certa?</span>
         <button class="btn danger" id="go-bad">✗ Não</button>
         <button class="btn ok" id="go-ok">✓ Sim</button>`;
    const finish = (ok) => { reviewWordSRS(w, ok); next(ok); };
    document.getElementById("go-ok").onclick = () => finish(true);
    const bad = document.getElementById("go-bad");
    if (bad) bad.onclick = () => finish(false);
  };
}

// ============================================================ importar artigo por link
// Usa o serviço público r.jina.ai para extrair o texto principal da página.
async function importFromUrl(url) {
  const r = await fetch("https://r.jina.ai/" + url, { headers: { Accept: "text/plain" } });
  if (!r.ok) throw new Error("não foi possível abrir o link (" + r.status + ")");
  const raw = await r.text();
  const title = (raw.match(/^Title:\s*(.+)$/m)?.[1] || "").trim();
  const body = raw.split(/^Markdown Content:\s*$/m)[1] ?? raw;
  return { title, text: cleanMarkdown(body) };
}

function cleanMarkdown(md) {
  const paras = md
    .replace(/!\[[^\]]*\]\([^)]*\)/g, "")              // imagens
    .replace(/\[([^\]]*)\]\([^)]*\)/g, "$1")             // links → texto
    .replace(/<[^>]+>/g, "")
    .replace(/^\s*#{1,6}\s*/gm, "")                      // títulos
    .replace(/(\*\*|__|\*|_|`)/g, "")
    .replace(/\[\d+\]/g, "")                              // notas [1]
    .split(/\n\s*\n/)
    .map((p) => p.replace(/\s*\n\s*/g, " ").trim())
    .filter((p) => {
      if (p.length < 40) return false;                    // menus, legendas
      if (/^[|=\-\s]+$/.test(p) || p.startsWith("|")) return false; // tabelas
      const letters = (p.match(/[A-Za-z]/g) || []).length;
      return letters / p.length > 0.6 && /[.!?]["”)]?$/.test(p);
    });
  return paras.join("\n\n");
}

// Texto recebido pelo "Compartilhar" do celular (PWA share target)
function takeSharedPayload() {
  const q = new URLSearchParams(location.search);
  if (!q.has("text") && !q.has("url") && !q.has("title")) return null;
  const payload = { title: q.get("title") || "", text: q.get("text") || "", url: q.get("url") || "" };
  const m = payload.text.match(/https?:\/\/\S+/);
  if (!payload.url && m && payload.text.trim() === m[0]) { payload.url = m[0]; payload.text = ""; }
  history.replaceState(null, "", location.pathname + "#/texts");
  return payload;
}
