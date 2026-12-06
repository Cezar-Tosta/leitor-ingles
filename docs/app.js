"use strict";

// ============================================================ Supabase
const sb = window.supabase.createClient(window.APP_CONFIG.supabaseUrl, window.APP_CONFIG.supabaseKey);

// ============================================================ estado
const state = {
  words: [],            // vocabulário salvo (com .contexts)
  formIndex: new Map(), // forma normalizada -> palavra (termos de 1 palavra)
  phrases: [],          // [{tokens:[...], word}] (termos com 2+ palavras)
  text: null,           // texto aberto
  toks: [],             // tokens de palavra do texto aberto
  paras: [],
};

const $app = document.getElementById("app");
const $popup = document.getElementById("popup");
const WORD_RE = /[A-Za-zÀ-ÿ]+(?:['’][A-Za-zÀ-ÿ]+)*/g;

// ============================================================ utilidades
const esc = (s) => String(s ?? "").replace(/[&<>"']/g, (c) => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;" })[c]);
const norm = (s) => s.toLowerCase().replace(/’/g, "'");
const reEsc = (s) => s.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
const isMobile = () => window.matchMedia("(max-width: 640px)").matches;

function toast(msg) {
  const t = document.getElementById("toast");
  t.textContent = msg;
  t.hidden = false;
  clearTimeout(toast._t);
  toast._t = setTimeout(() => (t.hidden = true), 2400);
}

function store(key, val) {
  try {
    if (val === undefined) return localStorage.getItem(key);
    localStorage.setItem(key, val);
  } catch { /* armazenamento indisponível */ }
  return null;
}

function speak(text) {
  if (!("speechSynthesis" in window)) return;
  speechSynthesis.cancel();
  const u = new SpeechSynthesisUtterance(text);
  u.lang = "en-US";
  u.rate = 0.9;
  speechSynthesis.speak(u);
}

// Formas flexionadas simples de uma palavra (plural, passado, gerúndio...)
function forms(w) {
  const f = new Set([w]);
  const add = (...xs) => xs.forEach((x) => f.add(x));
  add(w + "s", w + "es", w + "ed", w + "d", w + "ing", w + "er", w + "est", w + "ly", w + "'s");
  if (w.endsWith("y")) { const s = w.slice(0, -1); add(s + "ies", s + "ied", s + "ier", s + "iest", s + "ily"); }
  if (w.endsWith("e")) { const s = w.slice(0, -1); add(s + "ing", s + "er", s + "est"); }
  if (/[^aeiou][aeiou][bdgklmnprt]$/.test(w)) { const l = w.at(-1); add(w + l + "ed", w + l + "ing", w + l + "er"); }
  if (w.endsWith("ie")) add(w.slice(0, -2) + "ying");
  return f;
}

// Destaca o termo (e suas formas) dentro de uma frase
function markTerm(sentence, term) {
  const t = norm(term);
  let pattern;
  if (t.includes(" ")) {
    pattern = t.split(/\s+/).map(reEsc).join("\\s+") + "\\w*";
  } else {
    pattern = [...forms(t)].sort((a, b) => b.length - a.length).map(reEsc).join("|");
  }
  pattern = pattern.replace(/'/g, "['’]");
  const re = new RegExp(`(^|[^A-Za-zÀ-ÿ])(${pattern})(?![A-Za-zÀ-ÿ])`, "gi");
  let out = "", last = 0;
  for (const m of sentence.matchAll(re)) {
    const s = m.index + m[1].length;
    out += esc(sentence.slice(last, s)) + "<mark>" + esc(m[2]) + "</mark>";
    last = s + m[2].length;
  }
  return out + esc(sentence.slice(last));
}

// ============================================================ dados (Supabase)
function check({ data, error }) {
  if (error) {
    toast("Erro: " + error.message);
    throw error;
  }
  return data;
}

const db = {
  async listTexts() {
    return check(await sb.from("ingles_textos").select("id, num, titulo, conteudo").order("num"));
  },
  async getText(id) {
    return check(await sb.from("ingles_textos").select("*").eq("id", id).single());
  },
  async addText(titulo, conteudo) {
    const last = check(await sb.from("ingles_textos").select("num").order("num", { ascending: false }).limit(1));
    const num = (last[0]?.num || 0) + 1;
    return check(await sb.from("ingles_textos").insert({ num, titulo, conteudo }).select().single());
  },
  async deleteText(id) {
    check(await sb.from("ingles_textos").delete().eq("id", id));
  },
  async listWords() {
    const rows = check(await sb.from("ingles_palavras").select("*, contexts:ingles_contextos(*)").order("created_at", { ascending: false }));
    rows.forEach((w) => w.contexts.sort((a, b) => a.id - b.id));
    return rows;
  },
  async saveWord(d) {
    const term = d.term.replace(/\s+/g, " ").trim();
    const existing = state.words.find((w) => norm(w.term) === norm(term));
    let id;
    if (existing) {
      id = existing.id;
      const fields = {};
      for (const k of ["translation", "meaning", "notes"]) if (d[k]) fields[k] = d[k];
      if (Object.keys(fields).length) check(await sb.from("ingles_palavras").update(fields).eq("id", id));
    } else {
      const row = check(await sb.from("ingles_palavras").insert({
        term, translation: d.translation || "", meaning: d.meaning || "", notes: d.notes || "",
      }).select("id").single());
      id = row.id;
    }
    if (d.context) {
      check(await sb.from("ingles_contextos").upsert(
        { palavra_id: id, sentence: d.context, source: d.source || "" },
        { onConflict: "palavra_id,sentence", ignoreDuplicates: true },
      ));
    }
  },
  async updateWord(id, fields) {
    check(await sb.from("ingles_palavras").update(fields).eq("id", id));
  },
  async reviewWord(w, ok) {
    check(await sb.from("ingles_palavras").update({
      reviews: w.reviews + 1, correct: w.correct + (ok ? 1 : 0), last_review: new Date().toISOString(),
    }).eq("id", w.id));
  },
  async deleteWord(id) {
    check(await sb.from("ingles_palavras").delete().eq("id", id));
  },
  async deleteContext(id) {
    check(await sb.from("ingles_contextos").delete().eq("id", id));
  },
};

// ============================================================ consultas (tradução / dicionário)
async function getJson(url) {
  try {
    const r = await fetch(url);
    if (r.status === 404) return { notFound: true };
    if (!r.ok) return null;
    return await r.json();
  } catch {
    return null;
  }
}

async function cachedLookup(kind, q, fetcher) {
  const key = `lk:${kind}:${q.toLowerCase()}`;
  const hit = store(key);
  if (hit) { try { return JSON.parse(hit); } catch { /* ignora */ } }
  const data = await fetcher(q);
  if (data.ok) store(key, JSON.stringify(data));
  return data;
}

// Google Tradutor (endpoint público "gtx"): ótimo para frases
async function fetchGoogle(q) {
  const d = await getJson("https://translate.googleapis.com/translate_a/single?" + new URLSearchParams({ client: "gtx", sl: "en", tl: "pt", dt: "t", q }));
  const main = Array.isArray(d?.[0]) ? d[0].map((x) => x?.[0] || "").join("").trim() : "";
  return { ok: !!main, main, alternatives: [] };
}

async function fetchSentence(q) {
  const g = await fetchGoogle(q);
  return g.ok ? g : fetchMyMemory(q);
}

async function fetchTranslation(q) {
  const m = await fetchMyMemory(q);
  if (m.ok) return m;
  const g = await fetchGoogle(q);
  return g.ok ? { ...g, alternatives: m.alternatives } : m;
}

async function fetchMyMemory(q) {
  const d = await getJson("https://api.mymemory.translated.net/get?" + new URLSearchParams({ q, langpair: "en|pt-br" }));
  if (!d || d.notFound) return { ok: false, main: "", alternatives: [] };
  let main = d.responseData?.translatedText || "";
  if (/MYMEMORY WARNING|QUERY LENGTH LIMIT/i.test(main) || d.responseStatus === 429) main = "";
  const alts = [];
  for (const m of d.matches || []) {
    const t = String(m.translation || "").trim();
    if (t && t.toLowerCase() !== main.toLowerCase() && !alts.some((a) => a.toLowerCase() === t.toLowerCase())) alts.push(t);
  }
  return { ok: !!main, main, alternatives: alts.slice(0, 5) };
}

async function fetchDefinition(q) {
  const d = await getJson("https://api.dictionaryapi.dev/api/v2/entries/en/" + encodeURIComponent(q.toLowerCase()));
  if (d?.notFound) return { ok: true, phonetic: "", meanings: [] };
  if (!Array.isArray(d)) return { ok: false, phonetic: "", meanings: [] };
  let phonetic = "";
  const meanings = [];
  for (const e of d) {
    phonetic ||= e.phonetic || (e.phonetics || []).find((p) => p.text)?.text || "";
    for (const m of e.meanings || []) {
      meanings.push({
        pos: m.partOfSpeech || "",
        definitions: (m.definitions || []).slice(0, 3).map((x) => ({ definition: x.definition || "", example: x.example || "" })),
      });
    }
  }
  return { ok: true, phonetic, meanings: meanings.slice(0, 4) };
}

async function lookup(q, withDef = true) {
  q = q.replace(/\s+/g, " ").trim().slice(0, 500);
  const [translation, definition] = await Promise.all([
    withDef ? cachedLookup("tr", q, fetchTranslation) : cachedLookup("sent", q, fetchSentence),
    withDef ? cachedLookup("def", q, fetchDefinition) : Promise.resolve(null),
  ]);
  return { translation, definition };
}

// ============================================================ vocabulário
async function loadWords() {
  state.words = await db.listWords();
  state.formIndex = new Map();
  state.phrases = [];
  for (const w of state.words) {
    const toks = norm(w.term).match(WORD_RE) || [];
    if (toks.length === 1) {
      for (const f of forms(toks[0])) if (!state.formIndex.has(f) || f === toks[0]) state.formIndex.set(f, w);
    } else if (toks.length > 1) {
      state.phrases.push({ tokens: toks, word: w });
    }
  }
  state.phrases.sort((a, b) => b.tokens.length - a.tokens.length);
  document.getElementById("vocab-count").textContent = state.words.length;
}

const wordById = (id) => state.words.find((w) => w.id === Number(id));

// ============================================================ login
function viewLogin(msg = "") {
  document.getElementById("top").hidden = true;
  $app.innerHTML = `
    <form class="login" id="login">
      <h1>📖 Leitor de Inglês</h1>
      <p class="muted small">Entre com o usuário criado no Supabase.</p>
      <div class="field"><label>E-mail</label><input id="email" type="email" autocomplete="username" required></div>
      <div class="field"><label>Senha</label><input id="pass" type="password" autocomplete="current-password" required></div>
      <button class="btn primary" type="submit">Entrar</button>
      <div class="error" id="err">${esc(msg)}</div>
    </form>`;
  document.getElementById("login").addEventListener("submit", async (e) => {
    e.preventDefault();
    const btn = e.target.querySelector("button");
    btn.disabled = true;
    const { error } = await sb.auth.signInWithPassword({
      email: document.getElementById("email").value.trim(),
      password: document.getElementById("pass").value,
    });
    btn.disabled = false;
    if (error) document.getElementById("err").textContent = error.message === "Invalid login credentials" ? "E-mail ou senha incorretos." : error.message;
  });
}

document.getElementById("logout").onclick = async () => {
  await sb.auth.signOut();
};

// ============================================================ roteamento
async function route() {
  closePopup();
  endPick();
  document.onkeydown = null;
  const h = location.hash.replace(/^#\/?/, "");
  const [view, arg] = h.split("/");
  document.querySelectorAll("[data-nav]").forEach((a) => {
    a.classList.toggle("active", a.dataset.nav === (view === "read" ? "texts" : view || "texts"));
  });
  try {
    if (view === "read") return await viewReader(Number(arg));
    if (view === "vocab") return await viewVocab();
    if (view === "review") return await viewReview();
    return await viewTexts();
  } catch (e) {
    console.error(e);
    $app.innerHTML = `<p class="error">Algo deu errado: ${esc(e.message || e)}</p><p><a href="#/">Voltar</a></p>`;
  }
}

// ============================================================ lista de textos
function titleFromFile(name) {
  const t = name.replace(/\.txt$/i, "").replace(/^\d+[\s._-]*/, "").replace(/[_-]+/g, " ").trim() || name;
  return t[0].toUpperCase() + t.slice(1);
}

async function viewTexts() {
  const texts = await db.listTexts();
  const last = Number(store("lastText"));
  const lastT = texts.find((t) => t.id === last);
  $app.innerHTML = `
    <h1>Textos</h1>
    <div class="toolbar">
      <label class="btn primary">＋ Enviar .txt
        <input id="upload" type="file" accept=".txt,text/plain" multiple hidden>
      </label>
      <button class="btn" id="paste-btn">✎ Colar texto</button>
      ${lastT ? `<a class="btn" href="#/read/${lastT.id}">Continuar: #${lastT.num} ${esc(lastT.titulo)}</a>` : ""}
    </div>
    <form class="paste" id="paste" hidden>
      <div class="field"><label>Título</label><input id="p-title" required></div>
      <div class="field"><label>Texto em inglês</label><textarea id="p-body" required></textarea></div>
      <div class="row" style="margin-top:10px"><button class="btn primary" type="submit">Salvar texto</button><button class="btn" type="button" id="p-cancel">Cancelar</button></div>
    </form>
    ${texts.length ? `<ul class="text-list">${texts.map((t) => `
      <li class="text-item"><a href="#/read/${t.id}">
        <span class="num">#${t.num}</span>
        <span class="spacer"><b>${esc(t.titulo)}</b></span>
        <span class="muted small">${(t.conteudo.match(WORD_RE) || []).length} palavras</span>
      </a></li>`).join("")}</ul>`
    : `<div class="empty muted">Nenhum texto ainda. Envie um arquivo .txt ou cole um texto para começar.</div>`}
  `;
  document.getElementById("upload").addEventListener("change", async (e) => {
    for (const file of e.target.files) await db.addText(titleFromFile(file.name), await file.text());
    toast("Texto(s) adicionado(s)");
    viewTexts();
  });
  const $paste = document.getElementById("paste");
  document.getElementById("paste-btn").onclick = () => { $paste.hidden = false; document.getElementById("p-title").focus(); };
  document.getElementById("p-cancel").onclick = () => { $paste.hidden = true; };
  $paste.addEventListener("submit", async (e) => {
    e.preventDefault();
    const t = await db.addText(document.getElementById("p-title").value.trim(), document.getElementById("p-body").value);
    location.hash = `#/read/${t.id}`;
  });
}

// ============================================================ leitor
async function viewReader(id) {
  const [t, all] = await Promise.all([db.getText(id).catch(() => null), db.listTexts()]);
  if (!t) {
    $app.innerHTML = `<p>Texto não encontrado. <a href="#/">Voltar</a></p>`;
    return;
  }
  const idx = all.findIndex((x) => x.id === t.id);
  const prev = all[idx - 1], next = all[idx + 1];
  state.text = t;
  store("lastText", String(t.id));

  $app.innerHTML = `
    <div class="reader-head">
      <div class="spacer">
        <div class="muted small">Texto #${t.num}</div>
        <h1>${esc(t.titulo)}</h1>
        <div class="muted small" id="reader-stats"></div>
      </div>
      <div class="row">
        <button class="btn sm" id="pick-btn" title="Selecionar uma expressão: toque na primeira e na última palavra">⇔ Expressão</button>
        <button class="btn sm" id="all-tr" title="Mostrar/ocultar a tradução de todas as frases">⤵ Traduzir tudo</button>
        <button class="btn sm" id="font-dec" title="Diminuir fonte">A−</button>
        <button class="btn sm" id="font-inc" title="Aumentar fonte">A+</button>
        ${prev ? `<a class="btn sm" href="#/read/${prev.id}">← #${prev.num}</a>` : ""}
        ${next ? `<a class="btn sm" href="#/read/${next.id}">#${next.num} →</a>` : ""}
      </div>
    </div>
    <article class="reader" id="reader"></article>
    <div class="legend">
      <span class="l-saved">palavra salva</span>
      <span class="l-phrase">expressão salva</span>
      <span class="l-learned">já aprendida</span>
      <span>Toque numa palavra para traduzir. Para uma expressão: arraste sobre as palavras,
        segure o dedo numa palavra e deslize, ou use ⇔ Expressão. ⤵ traduz a frase.</span>
    </div>
    <div class="row" style="margin-top:24px">
      <span class="spacer"></span>
      <button class="btn sm danger" id="del-text">Excluir este texto</button>
    </div>
  `;
  renderText(t.conteudo);
  highlight();

  setFont(Number(store("fontSize")) || 20);
  document.getElementById("font-dec").onclick = () => setFont(getFont() - 1);
  document.getElementById("font-inc").onclick = () => setFont(getFont() + 1);
  setupReaderInput(document.getElementById("reader"));
  document.getElementById("pick-btn").onclick = () => (pick.active ? endPick() : startPick(null));
  document.getElementById("all-tr").onclick = toggleAllTranslations;
  document.getElementById("del-text").onclick = async (e) => {
    const b = e.currentTarget;
    if (b.dataset.confirm !== "1") { b.dataset.confirm = "1"; b.textContent = "Confirmar: excluir texto (o vocabulário fica)"; return; }
    await db.deleteText(t.id);
    location.hash = "#/";
  };
}

const getFont = () => Number(getComputedStyle(document.documentElement).getPropertyValue("--reader-size").replace("px", "")) || 20;
function setFont(px) {
  px = Math.max(14, Math.min(32, px));
  document.documentElement.style.setProperty("--reader-size", px + "px");
  store("fontSize", String(px));
}

// Abreviações que não encerram frase
const ABBR = new Set(["mr", "mrs", "ms", "dr", "st", "jr", "sr", "vs", "etc", "e.g", "i.e", "prof", "mt", "no"]);

// Divide o parágrafo em frases: [[início, fim], ...]
function sentenceRanges(p) {
  const out = [];
  let s = 0;
  for (const m of p.matchAll(/[.!?]+["”’')\]]*(?=\s|$)/g)) {
    const e = m.index + m[0].length;
    const prevWord = p.slice(s, m.index).match(/([\w.]+)$/)?.[1]?.toLowerCase();
    if (m[0] === "." && prevWord && (ABBR.has(prevWord) || /^[a-z]$/i.test(prevWord))) continue;
    if (/^\s*[a-z]/.test(p.slice(e, e + 3))) continue; // “Hello!” he said. / 5 p.m. today
    while (s < e && /\s/.test(p[s])) s++;
    if (s < e) out.push([s, e]);
    s = e;
  }
  while (s < p.length && /\s/.test(p[s])) s++;
  if (s < p.length) out.push([s, p.length]);
  return out;
}

function renderText(content) {
  const reader = document.getElementById("reader");
  const paras = content.replace(/\r\n?/g, "\n").split(/\n\s*\n/).map((p) => p.trim()).filter(Boolean);
  state.toks = [];
  state.sents = [];
  state.paras = paras;
  state.allOpen = false;
  const frag = document.createDocumentFragment();
  paras.forEach((p, pi) => {
    const el = document.createElement("p");
    const appendWords = (a, b) => {
      let last = a;
      for (const m of p.slice(a, b).matchAll(WORD_RE)) {
        const start = a + m.index;
        if (start > last) el.append(p.slice(last, start));
        const span = document.createElement("span");
        span.className = "w";
        span.textContent = m[0];
        span.dataset.i = state.toks.length;
        state.toks.push({ el: span, norm: norm(m[0]), para: pi, start, end: start + m[0].length });
        el.append(span);
        last = start + m[0].length;
      }
      if (last < b) el.append(p.slice(last, b));
    };
    let pos = 0;
    for (const [s, e] of sentenceRanges(p)) {
      if (s > pos) {
        const gap = document.createElement("span"); // espaço entre frases (some quando a tradução aparece)
        gap.className = "gap";
        gap.textContent = p.slice(pos, s);
        el.append(gap);
      }
      appendWords(s, e);
      const btn = document.createElement("button");
      btn.className = "sent-btn";
      btn.textContent = "⤵";
      btn.title = "Traduzir esta frase";
      btn.dataset.s = state.sents.length;
      const out = document.createElement("span");
      out.className = "sent-out";
      out.hidden = true;
      el.append(btn, out);
      state.sents.push({ text: p.slice(s, e).replace(/\s+/g, " ").trim(), btn, out });
      pos = e;
    }
    if (pos < p.length) el.append(p.slice(pos));
    frag.append(el);
  });
  reader.replaceChildren(frag);
}

// ---------- tradução por frase
async function toggleSentence(k, show) {
  const s = state.sents[k];
  if (!s) return;
  show ??= s.out.hidden;
  s.out.hidden = !show;
  s.btn.classList.toggle("open", show);
  if (show && !s.out.dataset.done) {
    s.out.textContent = "traduzindo…";
    const d = await lookup(s.text, false);
    s.out.textContent = d.translation?.main || "(sem tradução — verifique a internet)";
    if (d.translation?.ok) s.out.dataset.done = "1";
  }
}

async function toggleAllTranslations() {
  state.allOpen = !state.allOpen;
  const show = state.allOpen;
  document.getElementById("all-tr").classList.toggle("primary", show);
  const queue = state.sents.map((_, k) => k);
  const worker = async () => { while (queue.length) await toggleSentence(queue.shift(), show); };
  await Promise.all([worker(), worker(), worker()]);
}

// Marca no texto todas as palavras/expressões do vocabulário
function highlight() {
  const toks = state.toks;
  if (!toks.length) return;
  for (const t of toks) {
    t.el.classList.remove("saved", "phrase", "learned");
    delete t.el.dataset.wid;
  }
  const found = new Set();
  for (let i = 0; i < toks.length; i++) {
    for (const ph of state.phrases) {
      const n = ph.tokens.length;
      if (i + n > toks.length) continue;
      let ok = true;
      for (let k = 0; k < n; k++) {
        const tk = toks[i + k];
        if (tk.para !== toks[i].para || tk.el.dataset.wid) { ok = false; break; }
        const want = ph.tokens[k];
        if (!(tk.norm === want || ((k === 0 || k === n - 1) && forms(want).has(tk.norm)))) { ok = false; break; }
      }
      if (ok) {
        for (let k = 0; k < n; k++) mark(toks[i + k].el, ph.word, true);
        found.add(ph.word.id);
      }
    }
  }
  for (const t of toks) {
    if (t.el.dataset.wid) continue;
    const w = state.formIndex.get(t.norm);
    if (w) { mark(t.el, w, false); found.add(w.id); }
  }
  const stats = document.getElementById("reader-stats");
  if (stats) stats.textContent = `${toks.length} palavras · ${found.size} do seu vocabulário aparecem aqui`;
}

function mark(el, w, phrase) {
  el.classList.add("saved");
  if (phrase) el.classList.add("phrase");
  if (w.learned) el.classList.add("learned");
  el.dataset.wid = w.id;
}

// Frase (contexto) que contém o trecho [start, end) do parágrafo
function sentenceAround(paraIdx, start, end) {
  const p = state.paras[paraIdx];
  let s = start;
  while (s > 0 && !(/[.!?]/.test(p[s - 1]) && /\s/.test(p[s])) && p[s - 1] !== "\n") s--;
  let e = end;
  while (e < p.length && !/[.!?\n]/.test(p[e])) e++;
  while (e < p.length && /[.!?"”’')\]]/.test(p[e])) e++;
  let out = p.slice(s, e).replace(/\s+/g, " ").trim();
  if (out.length > 400) {
    const a = Math.max(0, start - s - 180);
    out = (a ? "…" : "") + out.slice(a, a + 360).trim() + "…";
  }
  return out;
}

// Consulta um intervalo de tokens [i, j]
function lookupRange(i, j) {
  const first = state.toks[i], last = state.toks[j];
  const term = first.para === last.para
    ? state.paras[first.para].slice(first.start, last.end).replace(/\s+/g, " ")
    : state.toks.slice(i, j + 1).map((t) => t.el.textContent).join(" ");
  const context = sentenceAround(first.para, first.start, last.end);
  const els = state.toks.slice(i, j + 1).map((t) => t.el);
  openLookup(term, context, first.el, els, [i, j]);
}

// ---------- seleção de palavras e expressões
// Mouse: clique = palavra; arrastar = expressão (sempre palavras inteiras); Shift+clique estende.
// Toque: toque = palavra; segurar ~0,4 s e deslizar = expressão; segurar e soltar = escolhe a última palavra com outro toque.
// Botão "⇔ Expressão": toque na primeira e na última palavra.
const pick = { active: false, anchor: null };
let gesture = null;
let lastTap = null;

function setupReaderInput(reader) {
  reader.addEventListener("pointerdown", onPointerDown);
  reader.addEventListener("contextmenu", (e) => { if (e.target.closest(".w")) e.preventDefault(); });
  reader.addEventListener("touchmove", (e) => { if (gesture?.selecting) e.preventDefault(); }, { passive: false });
  reader.addEventListener("click", (e) => {
    const b = e.target.closest(".sent-btn");
    if (b) toggleSentence(Number(b.dataset.s));
  });
}
document.addEventListener("pointermove", onPointerMove);
document.addEventListener("pointerup", onPointerUp);
document.addEventListener("pointercancel", () => {
  const g = gesture;
  if (!g) return;
  clearTimeout(g.timer);
  gesture = null;
  if (g.selecting) startPick(g.anchor); // o navegador interrompeu: segue com "toque na última"
});

const wordAt = (x, y) => document.elementFromPoint(x, y)?.closest?.("#reader .w") || null;

function preview(a, b) {
  clearPreview();
  const [i, j] = a <= b ? [a, b] : [b, a];
  for (let k = i; k <= j; k++) state.toks[k].el.classList.add("sel");
}
function clearPreview() {
  document.querySelectorAll("#reader .w.sel").forEach((e) => e.classList.remove("sel"));
}

function onPointerDown(e) {
  const el = e.target.closest(".w");
  if (!el) return;
  const i = Number(el.dataset.i);
  if (e.pointerType === "mouse") {
    if (e.button !== 0) return;
    e.preventDefault();
    if (e.shiftKey && lastTap != null) { finishRange(lastTap, i); return; }
    gesture = { mouse: true, anchor: i, cur: i };
    return;
  }
  gesture = {
    anchor: i, cur: i, x: e.clientX, y: e.clientY, selecting: false,
    timer: setTimeout(() => {
      if (!gesture) return;
      gesture.selecting = true;
      navigator.vibrate?.(15);
      preview(i, i);
      showHint("Deslize até a última palavra (ou solte e toque nela)");
    }, 400),
  };
}

function onPointerMove(e) {
  const g = gesture;
  if (!g) return;
  if (g.mouse || g.selecting) {
    const el = wordAt(e.clientX, e.clientY);
    if (!el) return;
    const i = Number(el.dataset.i);
    if (i !== g.cur) { g.cur = i; preview(g.anchor, i); }
    return;
  }
  if (Math.hypot(e.clientX - g.x, e.clientY - g.y) > 10) { clearTimeout(g.timer); gesture = null; } // rolando a página
}

function onPointerUp() {
  const g = gesture;
  if (!g) return;
  clearTimeout(g.timer);
  gesture = null;
  if (g.anchor !== g.cur) return finishRange(g.anchor, g.cur);
  if (g.selecting) return startPick(g.anchor);
  tapWord(g.anchor);
}

function tapWord(i) {
  if (pick.active) {
    if (pick.anchor == null) {
      pick.anchor = i;
      preview(i, i);
      showHint("Agora toque na última palavra da expressão");
      return;
    }
    return finishRange(pick.anchor, i);
  }
  lastTap = i;
  const tok = state.toks[i];
  if (tok.el.dataset.wid) openSaved(wordById(tok.el.dataset.wid), sentenceAround(tok.para, tok.start, tok.end), tok.el);
  else lookupRange(i, i);
}

function finishRange(a, b) {
  endPick();
  const [i, j] = a <= b ? [a, b] : [b, a];
  lastTap = i;
  lookupRange(i, j);
}

function startPick(anchor) {
  closePopup();
  pick.active = true;
  pick.anchor = anchor;
  document.getElementById("pick-btn")?.classList.add("primary");
  if (anchor != null) preview(anchor, anchor);
  showHint(anchor == null ? "Toque na primeira palavra da expressão" : "Agora toque na última palavra da expressão");
}

function endPick() {
  pick.active = false;
  pick.anchor = null;
  document.getElementById("pick-btn")?.classList.remove("primary");
  clearPreview();
  hideHint();
}

function showHint(msg) {
  document.getElementById("hint-text").textContent = msg;
  document.getElementById("hint").hidden = false;
}
function hideHint() {
  document.getElementById("hint").hidden = true;
}
document.getElementById("hint-cancel").onclick = endPick;

// ============================================================ popup
let activeEls = [];
function placePopup(anchor) {
  $popup.hidden = false;
  if (isMobile()) return; // vira painel inferior via CSS
  const r = anchor.getBoundingClientRect();
  const pw = $popup.offsetWidth, ph = $popup.offsetHeight;
  let left = r.left + window.scrollX + r.width / 2 - pw / 2;
  left = Math.max(12 + window.scrollX, Math.min(left, window.scrollX + document.documentElement.clientWidth - pw - 12));
  let top = r.bottom + window.scrollY + 8;
  if (r.bottom + ph + 16 > window.innerHeight && r.top - ph - 8 > 0) top = r.top + window.scrollY - ph - 8;
  $popup.style.left = left + "px";
  $popup.style.top = top + "px";
}

function closePopup() {
  $popup.hidden = true;
  $popup.innerHTML = "";
  activeEls.forEach((e) => e.classList.remove("active"));
  activeEls = [];
}

function showPopup(html, anchor, els) {
  activeEls.forEach((e) => e.classList.remove("active"));
  activeEls = els || [];
  activeEls.forEach((e) => e.classList.add("active"));
  $popup.innerHTML = `<button class="close-x" data-act="close" aria-label="Fechar">×</button>` + html;
  $popup.scrollTop = 0;
  placePopup(anchor);
}

function summarizeDefs(def) {
  if (!def?.meanings?.length) return "";
  return def.meanings.slice(0, 3).map((m) => `(${m.pos}) ${m.definitions[0]?.definition || ""}`).join(" | ");
}

const sourceLabel = () => (state.text ? `#${state.text.num} ${state.text.titulo}` : "");

async function openLookup(term, context, anchor, els, range) {
  const existing = state.words.find((w) => norm(w.term) === norm(term));
  showPopup(`<span class="term">${esc(term)}</span><div class="loading">Consultando…</div>`, anchor, els);
  const { translation: tr, definition: def } = await lookup(term);
  if ($popup.hidden) return;
  const offline = !tr.main && !def.meanings?.length;
  const [i, j] = range || [];
  const canPrev = range && i > 0 && state.toks[i - 1].para === state.toks[i].para;
  const canNext = range && j < state.toks.length - 1 && state.toks[j + 1].para === state.toks[j].para;
  showPopup(`
    <div><span class="term">${esc(term)}</span> <span class="phon">${esc(def.phonetic || "")}</span>
      <button class="btn sm" data-act="speak" title="Ouvir">🔊</button></div>
    ${range ? `<div class="row small range-row">
      <span class="muted">Ajustar:</span>
      <button class="btn sm" data-act="ext-prev" ${canPrev ? "" : "disabled"} title="Incluir a palavra anterior">＋←</button>
      ${j > i ? `<button class="btn sm" data-act="shr-start" title="Tirar a primeira palavra">−←</button>
      <button class="btn sm" data-act="shr-end" title="Tirar a última palavra">→−</button>` : ""}
      <button class="btn sm" data-act="ext-next" ${canNext ? "" : "disabled"} title="Incluir a próxima palavra">→＋</button>
    </div>` : ""}
    <h4>Tradução</h4>
    <div class="tr-main">${esc(tr.main || "—")}</div>
    ${tr.alternatives?.length ? `<div class="chips">${tr.alternatives.map((a) => `<button class="chip" data-act="pick" data-v="${esc(a)}">${esc(a)}</button>`).join("")}</div>` : ""}
    ${offline ? `<p class="muted small">Sem resposta dos serviços de tradução (está sem internet?). Você pode digitar a tradução abaixo.</p>` : ""}
    ${def.meanings?.length ? `<h4>Significado (inglês)</h4>${def.meanings.map((m) => `
      <div class="pos">${esc(m.pos)}</div>
      <ol class="defs">${m.definitions.map((d) => `<li>${esc(d.definition)}${d.example ? `<br><span class="example">“${esc(d.example)}”</span>` : ""}</li>`).join("")}</ol>`).join("")}` : ""}
    ${context ? `<h4>Contexto</h4><div class="context">${markTerm(context, term)}</div>
      <button class="btn sm" data-act="tr-ctx">Traduzir frase</button><div id="ctx-tr" class="muted small"></div>` : ""}
    <div class="field"><label>Tradução para salvar</label><input id="f-tr" value="${esc(existing?.translation || tr.main || "")}"></div>
    <div class="field"><label>Significado</label><textarea id="f-mean">${esc(existing?.meaning || summarizeDefs(def))}</textarea></div>
    <div class="field"><label>Notas</label><textarea id="f-notes" placeholder="opcional">${esc(existing?.notes || "")}</textarea></div>
    <div class="actions">
      <button class="btn primary" data-act="save">${existing ? "Atualizar / adicionar contexto" : "★ Salvar no vocabulário"}</button>
      <a class="btn sm" target="_blank" rel="noopener" href="https://translate.google.com/?sl=en&tl=pt&text=${encodeURIComponent(term)}">Google Tradutor ↗</a>
    </div>
  `, anchor, els);

  $popup.onclick = async (e) => {
    const btn = e.target.closest("[data-act]");
    const act = btn?.dataset.act;
    if (!act || btn.disabled) return;
    if (act === "close") closePopup();
    if (act === "speak") speak(term);
    if (act === "pick") document.getElementById("f-tr").value = btn.dataset.v;
    if (act === "tr-ctx") translateContext(context);
    if (act === "ext-prev") lookupRange(i - 1, j);
    if (act === "ext-next") lookupRange(i, j + 1);
    if (act === "shr-start") lookupRange(i + 1, j);
    if (act === "shr-end") lookupRange(i, j - 1);
    if (act === "save") {
      btn.disabled = true;
      await db.saveWord({
        term,
        translation: document.getElementById("f-tr").value.trim(),
        meaning: document.getElementById("f-mean").value.trim(),
        notes: document.getElementById("f-notes").value.trim(),
        context,
        source: sourceLabel(),
      });
      await loadWords();
      highlight();
      closePopup();
      toast(`“${term}” salvo no vocabulário`);
    }
  };
}

async function translateContext(context) {
  const out = document.getElementById("ctx-tr");
  out.textContent = "Traduzindo…";
  const d = await lookup(context, false);
  out.textContent = d.translation?.main || "Sem tradução (verifique a internet).";
}

function openSaved(w, context, anchor) {
  const els = state.toks.filter((t) => t.el.dataset.wid === String(w.id)).map((t) => t.el);
  const hasCtx = w.contexts.some((c) => c.sentence === context);
  showPopup(`
    <div><span class="term">${esc(w.term)}</span>
      <button class="btn sm" data-act="speak" title="Ouvir">🔊</button>
      ${w.learned ? `<span class="muted small">✓ aprendida</span>` : ""}</div>
    <h4>Tradução</h4><div class="tr-main">${esc(w.translation || "—")}</div>
    ${w.meaning ? `<h4>Significado</h4><div>${esc(w.meaning)}</div>` : ""}
    ${w.notes ? `<h4>Notas</h4><div>${esc(w.notes)}</div>` : ""}
    <h4>Contexto atual</h4><div class="context">${markTerm(context, w.term)}</div>
    <button class="btn sm" data-act="tr-ctx">Traduzir frase</button><div id="ctx-tr" class="muted small"></div>
    ${w.contexts.length ? `<h4>Onde você já viu (${w.contexts.length})</h4>${w.contexts.slice(-3).map((c) => `
      <div class="context small">${markTerm(c.sentence, w.term)}<div class="ctx-src">${esc(c.source)}</div></div>`).join("")}` : ""}
    <div class="actions">
      ${hasCtx ? "" : `<button class="btn primary sm" data-act="add-ctx">＋ Guardar este contexto</button>`}
      <button class="btn sm" data-act="lookup">Dicionário / editar</button>
      <button class="btn sm ok" data-act="learned">${w.learned ? "Voltar a revisar" : "✓ Já aprendi"}</button>
    </div>
  `, anchor, els);

  $popup.onclick = async (e) => {
    const btn = e.target.closest("[data-act]");
    const act = btn?.dataset.act;
    if (!act || btn.disabled) return;
    if (act === "close") closePopup();
    if (act === "speak") speak(w.term);
    if (act === "tr-ctx") translateContext(context);
    if (act === "lookup") openLookup(w.term, context, anchor, els);
    if (act === "add-ctx") {
      btn.disabled = true;
      await db.saveWord({ term: w.term, context, source: sourceLabel() });
      await loadWords();
      closePopup();
      toast("Contexto guardado");
    }
    if (act === "learned") {
      await db.updateWord(w.id, { learned: !w.learned });
      await loadWords();
      highlight();
      closePopup();
    }
  };
}

document.addEventListener("keydown", (e) => { if (e.key === "Escape") closePopup(); });
document.addEventListener("pointerdown", (e) => {
  if (!$popup.hidden && !$popup.contains(e.target) && !e.target.closest(".w, .sent-btn, #hint")) closePopup();
});

// ============================================================ vocabulário (lista)
async function viewVocab() {
  await loadWords();
  const total = state.words.length;
  const learned = state.words.filter((w) => w.learned).length;
  $app.innerHTML = `
    <h1>Vocabulário</h1>
    <div class="stats muted">
      <div class="stat"><b>${total}</b>itens salvos</div>
      <div class="stat"><b>${total - learned}</b>para revisar</div>
      <div class="stat"><b>${learned}</b>aprendidos</div>
    </div>
    <div class="filters">
      <input id="q" type="search" placeholder="Buscar palavra, tradução ou nota…" value="${esc(store("vocabQ") || "")}">
      <select id="flt">
        <option value="todo">Para revisar</option>
        <option value="all">Todos</option>
        <option value="learned">Aprendidos</option>
      </select>
      <select id="ord">
        <option value="new">Mais recentes</option>
        <option value="az">A → Z</option>
        <option value="hard">Mais erradas</option>
      </select>
    </div>
    <div class="cards" id="cards"></div>
  `;
  const $q = document.getElementById("q"), $f = document.getElementById("flt"), $o = document.getElementById("ord");
  $f.value = store("vocabF") || "todo";
  $o.value = store("vocabO") || "new";
  const render = () => {
    store("vocabQ", $q.value); store("vocabF", $f.value); store("vocabO", $o.value);
    const q = norm($q.value.trim());
    const list = state.words.filter((w) =>
      ($f.value === "all" || ($f.value === "learned" ? w.learned : !w.learned)) &&
      (!q || norm(`${w.term} ${w.translation} ${w.notes} ${w.meaning}`).includes(q)));
    if ($o.value === "az") list.sort((a, b) => a.term.localeCompare(b.term));
    if ($o.value === "hard") list.sort((a, b) => (b.reviews - b.correct) - (a.reviews - a.correct));
    document.getElementById("cards").innerHTML = list.length ? list.map(cardHtml).join("") : `<div class="empty muted">Nada aqui ainda.</div>`;
  };
  $q.oninput = render; $f.onchange = render; $o.onchange = render;
  render();

  document.getElementById("cards").onclick = async (e) => {
    const btn = e.target.closest("[data-act]");
    if (!btn) return;
    const card = btn.closest(".card");
    const w = wordById(card.dataset.id);
    const act = btn.dataset.act;
    if (act === "speak") return speak(w.term);
    if (act === "edit") {
      card.querySelector(".view").hidden = true;
      card.querySelector(".edit").hidden = false;
      return;
    }
    if (act === "cancel") return render();
    if (act === "del") {
      if (btn.dataset.confirm !== "1") { btn.dataset.confirm = "1"; btn.textContent = "Confirmar exclusão"; return; }
      await db.deleteWord(w.id);
    }
    if (act === "learned") await db.updateWord(w.id, { learned: !w.learned });
    if (act === "del-ctx") await db.deleteContext(Number(btn.dataset.cid));
    if (act === "save") {
      await db.updateWord(w.id, {
        translation: card.querySelector("[name=tr]").value.trim(),
        meaning: card.querySelector("[name=mean]").value.trim(),
        notes: card.querySelector("[name=notes]").value.trim(),
      });
    }
    await loadWords();
    render();
  };
}

function cardHtml(w) {
  const pct = w.reviews ? Math.round((100 * w.correct) / w.reviews) : null;
  return `
  <div class="card ${w.learned ? "learned" : ""}" data-id="${w.id}">
    <div class="row">
      <span class="term">${esc(w.term)}</span>
      <button class="btn sm" data-act="speak" title="Ouvir">🔊</button>
      <span class="tr">${esc(w.translation)}</span>
      <span class="spacer"></span>
      <span class="muted small">${w.reviews ? `${w.reviews} revisões · ${pct}% acertos` : "nunca revisada"}</span>
    </div>
    <div class="view">
      ${w.meaning ? `<div class="small">${esc(w.meaning)}</div>` : ""}
      ${w.notes ? `<div class="small"><b>Notas:</b> ${esc(w.notes)}</div>` : ""}
      ${w.contexts.map((c) => `
        <div class="context small">${markTerm(c.sentence, w.term)}
          <div class="ctx-src">${esc(c.source)} <button class="btn sm danger" data-act="del-ctx" data-cid="${c.id}" title="Remover contexto">×</button></div>
        </div>`).join("")}
    </div>
    <div class="edit" hidden>
      <div class="field"><label>Tradução</label><input name="tr" value="${esc(w.translation)}"></div>
      <div class="field"><label>Significado</label><textarea name="mean">${esc(w.meaning)}</textarea></div>
      <div class="field"><label>Notas</label><textarea name="notes">${esc(w.notes)}</textarea></div>
      <div class="row" style="margin-top:8px"><button class="btn primary sm" data-act="save">Salvar</button><button class="btn sm" data-act="cancel">Cancelar</button></div>
    </div>
    <div class="row" style="margin-top:8px">
      <button class="btn sm" data-act="edit">Editar</button>
      <button class="btn sm ok" data-act="learned">${w.learned ? "Voltar a revisar" : "✓ Aprendida"}</button>
      <button class="btn sm danger" data-act="del">Excluir</button>
    </div>
  </div>`;
}

// ============================================================ revisão (flashcards)
async function viewReview() {
  await loadWords();
  // prioridade: menos acertos relativos (com um pouco de aleatoriedade)
  const queue = state.words
    .filter((w) => !w.learned)
    .map((w) => ({ w, score: (w.correct + 1) / (w.reviews + 2) + Math.random() * 0.15 }))
    .sort((a, b) => a.score - b.score)
    .slice(0, 20)
    .map((x) => x.w);
  let i = 0, right = 0;

  const show = () => {
    if (!queue.length) {
      $app.innerHTML = `<h1>Revisar</h1><div class="empty muted">Nada para revisar. Salve palavras enquanto lê um texto.</div>`;
      return;
    }
    if (i >= queue.length) {
      $app.innerHTML = `<h1>Revisar</h1><div class="flash"><div class="term">Fim da sessão 🎉</div>
        <p>${right} de ${queue.length} lembradas.</p><div class="row"><button class="btn primary" id="again">Nova sessão</button><a class="btn" href="#/">Ir para os textos</a></div></div>`;
      document.getElementById("again").onclick = viewReview;
      return;
    }
    const w = queue[i];
    const ctx = w.contexts.length ? w.contexts[Math.floor(Math.random() * w.contexts.length)] : null;
    $app.innerHTML = `
      <h1>Revisar</h1>
      <div class="muted small">${i + 1} / ${queue.length} · Você lembra o significado?</div>
      <div class="flash">
        <div class="term">${esc(w.term)} <button class="btn sm" id="sp">🔊</button></div>
        ${ctx ? `<div class="context">${markTerm(ctx.sentence, w.term)}<div class="ctx-src">${esc(ctx.source)}</div></div>` : ""}
        <div class="answer" id="ans" hidden>
          <div class="tr">${esc(w.translation || "—")}</div>
          ${w.meaning ? `<p class="small">${esc(w.meaning)}</p>` : ""}
          ${w.notes ? `<p class="small muted">${esc(w.notes)}</p>` : ""}
        </div>
        <div class="row" id="b1"><button class="btn primary" id="reveal">Mostrar resposta</button></div>
        <div class="row" id="b2" hidden>
          <button class="btn danger" id="no">✗ Não lembrei</button>
          <button class="btn ok" id="yes">✓ Lembrei</button>
          <button class="btn" id="learn">Já sei bem — marcar aprendida</button>
        </div>
      </div>`;
    const reveal = () => { document.getElementById("ans").hidden = false; document.getElementById("b1").hidden = true; document.getElementById("b2").hidden = false; };
    let busy = false;
    const answer = async (ok, learned = false) => {
      if (busy) return;
      busy = true;
      await db.reviewWord(w, ok);
      if (learned) await db.updateWord(w.id, { learned: true });
      if (ok) right++;
      i++;
      show();
    };
    document.getElementById("sp").onclick = () => speak(w.term);
    document.getElementById("reveal").onclick = reveal;
    document.getElementById("no").onclick = () => answer(false);
    document.getElementById("yes").onclick = () => answer(true);
    document.getElementById("learn").onclick = () => answer(true, true);
    document.onkeydown = (e) => {
      if (e.key === " " && !document.getElementById("b1").hidden) { e.preventDefault(); reveal(); }
      else if (e.key === "1" && !document.getElementById("b2").hidden) answer(false);
      else if (e.key === "2" && !document.getElementById("b2").hidden) answer(true);
    };
  };
  show();
}

// ============================================================ início
let started = false;
async function start(session) {
  if (!session) {
    started = false;
    viewLogin();
    return;
  }
  if (started) return;
  started = true;
  document.getElementById("top").hidden = false;
  const email = session.user?.email || "";
  const $email = document.getElementById("user-email");
  $email.textContent = email.split("@")[0];
  $email.title = email;
  await loadWords();
  route();
}

window.addEventListener("hashchange", () => { if (started) route(); });
sb.auth.onAuthStateChange((_event, session) => {
  // adia para fora do callback (recomendação do supabase-js)
  setTimeout(() => start(session), 0);
});
