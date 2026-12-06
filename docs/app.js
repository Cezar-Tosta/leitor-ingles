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
  if (typeof FORMS_OF !== "undefined" && FORMS_OF.has(w)) for (const x of FORMS_OF.get(w)) { add(x); if (!x.endsWith("s")) add(x + "s"); }
  return f;
}

// Regex que encontra o termo (e suas formas) numa frase: grupo 2 = o trecho encontrado
function termRegex(term) {
  const t = norm(term);
  let pattern;
  if (t.includes(" ")) {
    const parts = t.split(/\s+/);
    pattern = parts.map((p, k) => {
      if (p === "one's") return "(?:my|your|his|her|its|our|their|one's)";
      if (ANY_WORD.has(p)) return "[A-Za-zÀ-ÿ]+(?:'[A-Za-zÀ-ÿ]+)?";
      return (k === 0 || k === parts.length - 1)
        ? "(?:" + [...forms(p)].sort((a, b) => b.length - a.length).map(reEsc).join("|") + ")"
        : reEsc(p);
    }).join("\\s+");
  } else {
    pattern = [...forms(t)].sort((a, b) => b.length - a.length).map(reEsc).join("|");
  }
  pattern = pattern.replace(/'/g, "['’]");
  return new RegExp(`(^|[^A-Za-zÀ-ÿ])(${pattern})(?![A-Za-zÀ-ÿ])`, "gi");
}

// Destaca o termo (e suas formas) dentro de uma frase
function markTerm(sentence, term) {
  const re = termRegex(term);
  let out = "", last = 0;
  for (const m of sentence.matchAll(re)) {
    const s = m.index + m[1].length;
    out += esc(sentence.slice(last, s)) + "<mark>" + esc(m[2]) + "</mark>";
    last = s + m[2].length;
  }
  return out + esc(sentence.slice(last));
}

// ============================================================ classes gramaticais
const POS_PT = {
  noun: "substantivo", verb: "verbo", adjective: "adjetivo", adverb: "advérbio", pronoun: "pronome",
  preposition: "preposição", conjunction: "conjunção", interjection: "interjeição", article: "artigo",
  determiner: "determinante", "auxiliary verb": "verbo auxiliar", abbreviation: "abreviação",
  prefix: "prefixo", suffix: "sufixo", phrase: "expressão", idiom: "expressão idiomática",
  "phrasal verb": "phrasal verb", numeral: "numeral", particle: "partícula",
};
const POS_ALIAS = { exclamation: "interjection", number: "numeral", "proper noun": "noun" };
const posKey = (p) => { const k = String(p || "").toLowerCase().trim(); return POS_ALIAS[k] || k; };
const posLabel = (p) => POS_PT[posKey(p)] || posKey(p);
const posClass = (p) => "pos-" + (posKey(p).split(" ").at(-1) || "other");
const posBadge = (p, extra = "") => `<span class="pos-badge ${posClass(p)} ${extra}">${esc(posLabel(p))}</span>`;
const posList = (s) => String(s || "").split(",").map(posKey).filter(Boolean);
const posBadges = (s) => posList(s).map((p) => posBadge(p)).join(" ");
const POS_COMMON = ["noun", "verb", "adjective", "adverb", "pronoun", "preposition", "conjunction", "phrasal verb", "idiom", "phrase"];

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
    const rows = check(await sb.from("ingles_palavras")
      .select("*, contexts:ingles_contextos(*), frases:ingles_frases(*)")
      .order("created_at", { ascending: false }));
    rows.forEach((w) => {
      w.contexts.sort((a, b) => a.id - b.id);
      w.frases.sort((a, b) => a.id - b.id);
    });
    return rows;
  },
  async saveWord(d) {
    const term = d.term.replace(/\s+/g, " ").trim();
    const existing = state.words.find((w) => norm(w.term) === norm(term));
    let id;
    if (existing) {
      id = existing.id;
      const fields = {};
      for (const k of ["translation", "meaning", "notes", "pos"]) if (d[k]) fields[k] = d[k];
      if (Object.keys(fields).length) check(await sb.from("ingles_palavras").update(fields).eq("id", id));
    } else {
      const row = check(await sb.from("ingles_palavras").insert({
        term, translation: d.translation || "", meaning: d.meaning || "", notes: d.notes || "", pos: d.pos || "",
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
    await reviewWordSRS(w, ok); // study.js
  },
  async deleteWord(id) {
    check(await sb.from("ingles_palavras").delete().eq("id", id));
  },
  async deleteContext(id) {
    check(await sb.from("ingles_contextos").delete().eq("id", id));
  },
  async addFrase(palavraId, frase, traducao) {
    check(await sb.from("ingles_frases").insert({ palavra_id: palavraId, frase, traducao: traducao || "" }));
  },
  async deleteFrase(id) {
    check(await sb.from("ingles_frases").delete().eq("id", id));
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

// Google com dicionário: traduções agrupadas por classe gramatical, das mais comuns às raras
async function fetchGoogleDict(q) {
  const params = new URLSearchParams([["client", "gtx"], ["sl", "en"], ["tl", "pt"], ["hl", "en"], ["dt", "t"], ["dt", "bd"], ["q", q]]);
  const d = await getJson("https://translate.googleapis.com/translate_a/single?" + params);
  const main = Array.isArray(d?.[0]) ? d[0].map((x) => x?.[0] || "").join("").trim() : "";
  const byPos = (Array.isArray(d?.[1]) ? d[1] : []).map((g) => ({
    pos: posKey(g[0]),
    terms: (Array.isArray(g[2]) ? g[2] : (g[1] || []).map((t) => [t]))
      .slice(0, 10)
      .map((e) => ({ t: e[0], back: (e[1] || []).slice(0, 5), score: e[3] || 0 })),
  })).filter((g) => g.terms.length);
  return { main, byPos };
}

async function fetchTranslation(q) {
  const [g, m] = await Promise.all([fetchGoogleDict(q), fetchMyMemory(q)]);
  const main = g.main || m.main;
  const key = (x) => norm(x).replace(/[.!?,;:]+$/, "").trim();
  const seen = new Set([key(main), key(q), ...g.byPos.flatMap((x) => x.terms.map((t) => key(t.t)))]);
  const alternatives = [];
  for (const a of [m.main, ...m.alternatives]) {
    const clean = String(a || "").replace(/[.!?,;:]+$/, "").trim();
    if (clean && !seen.has(key(clean))) { seen.add(key(clean)); alternatives.push(clean); }
  }
  return { ok: !!main, main, byPos: g.byPos, alternatives: alternatives.slice(0, 6) };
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
      const pos = posKey(m.partOfSpeech);
      let g = meanings.find((x) => x.pos === pos);
      if (!g) meanings.push((g = { pos, definitions: [] }));
      for (const x of m.definitions || []) {
        if (g.definitions.length < 4) g.definitions.push({ definition: x.definition || "", example: x.example || "" });
      }
    }
  }
  return { ok: true, phonetic, meanings: meanings.slice(0, 4) };
}

async function lookup(q, withDef = true) {
  q = q.replace(/\s+/g, " ").trim().slice(0, 500);
  const [translation, definition] = await Promise.all([
    withDef ? cachedLookup("tr2", q, fetchTranslation) : cachedLookup("sent", q, fetchSentence),
    withDef ? cachedLookup("def2", q, fetchDefinition) : Promise.resolve(null),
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
  stopPlayer();
  document.onkeydown = null;
  const h = location.hash.replace(/^#\/?/, "");
  const [view, arg] = h.split("/");
  document.querySelectorAll("[data-nav]").forEach((a) => {
    a.classList.toggle("active", a.dataset.nav === (view === "read" ? "texts" : view || "today"));
  });
  window.scrollTo(0, 0);
  try {
    if (view === "read") return await viewReader(Number(arg));
    if (view === "texts") return await viewTexts();
    if (view === "vocab") return await viewVocab();
    if (view === "review") return await viewReviewSRS();
    if (view === "ex") return await viewExercises();
    return await viewToday();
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
      <button class="btn" id="paste-btn">✎ Colar texto / link</button>
      ${lastT ? `<a class="btn" href="#/read/${lastT.id}">Continuar: #${lastT.num} ${esc(lastT.titulo)}</a>` : ""}
    </div>
    <form class="paste" id="paste" hidden>
      <div class="field"><label>Link de um artigo (opcional)</label>
        <div class="row"><input id="p-url" type="url" placeholder="https://…" style="flex:1"><button class="btn" type="button" id="p-import">Importar</button></div>
        <span class="muted small">O texto é extraído pelo serviço gratuito r.jina.ai. Revise antes de salvar.</span>
      </div>
      <div class="field"><label>Título</label><input id="p-title" required></div>
      <div class="field"><label>Texto em inglês</label><textarea id="p-body" required></textarea></div>
      <div class="row" style="margin-top:10px"><button class="btn primary" type="submit">Salvar texto</button><button class="btn" type="button" id="p-cancel">Cancelar</button></div>
    </form>
    ${texts.length ? `<ul class="text-list">${texts.map((t) => `
      <li class="text-item"><a href="#/read/${t.id}">
        <span class="num">#${t.num}</span>
        <span class="spacer"><b>${esc(t.titulo)}</b><br><span class="lvl-line">${statsBadge(textStats(t.conteudo))}</span></span>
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
  const doImport = async (url) => {
    const $btn = document.getElementById("p-import");
    $btn.disabled = true;
    $btn.textContent = "Importando…";
    try {
      const { title, text } = await importFromUrl(url);
      if (title) document.getElementById("p-title").value = title;
      document.getElementById("p-body").value = text;
      toast(text ? "Texto importado — revise e salve" : "Não encontrei texto nessa página");
    } catch (err) {
      toast("Erro: " + err.message);
    } finally {
      $btn.disabled = false;
      $btn.textContent = "Importar";
    }
  };
  document.getElementById("p-import").onclick = () => {
    const url = document.getElementById("p-url").value.trim();
    if (url) doImport(url);
  };
  // conteúdo vindo do "Compartilhar" do celular
  const shared = state.shared;
  state.shared = null;
  if (shared) {
    $paste.hidden = false;
    document.getElementById("p-title").value = shared.title || "";
    if (shared.url) { document.getElementById("p-url").value = shared.url; if (!shared.text) doImport(shared.url); }
    if (shared.text) document.getElementById("p-body").value = shared.text;
  }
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
        <button class="btn sm ${store("showNew") === "0" ? "" : "primary"}" id="new-btn" title="Destacar palavras que você ainda não conhece">◌ Novas</button>
        <button class="btn sm" id="font-dec" title="Diminuir fonte">A−</button>
        <button class="btn sm" id="font-inc" title="Aumentar fonte">A+</button>
        ${prev ? `<a class="btn sm" href="#/read/${prev.id}">← #${prev.num}</a>` : ""}
        ${next ? `<a class="btn sm" href="#/read/${next.id}">#${next.num} →</a>` : ""}
      </div>
    </div>
    ${playerBarHtml()}
    <article class="reader ${store("showNew") === "0" ? "" : "show-new"}" id="reader"></article>
    <div class="finish" id="finish"></div>
    <div class="legend">
      <span class="l-saved">palavra salva</span>
      <span class="l-phrase">expressão salva</span>
      <span class="l-learned">já aprendida</span>
      <span class="l-new">nova (não conhecida)</span>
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
  setupPlayer();
  document.getElementById("new-btn").onclick = (e) => {
    const on = document.getElementById("reader").classList.toggle("show-new");
    e.currentTarget.classList.toggle("primary", on);
    store("showNew", on ? "1" : "0");
  };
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
      let first = true;
      for (const m of p.slice(a, b).matchAll(WORD_RE)) {
        const start = a + m.index;
        if (start > last) el.append(p.slice(last, start));
        const span = document.createElement("span");
        span.className = "w";
        span.textContent = m[0];
        span.dataset.i = state.toks.length;
        state.toks.push({ el: span, norm: norm(m[0]), raw: m[0], para: pi, start, end: start + m[0].length, sent: state.sents.length, first });
        first = false;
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
    t.el.classList.remove("saved", "phrase", "learned", "new");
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
        if (!(tk.norm === want || phraseSlotMatches(want, tk.norm) || ((k === 0 || k === n - 1) && forms(want).has(tk.norm)))) { ok = false; break; }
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
  const fresh = new Set();
  for (const t of toks) {
    if (t.el.dataset.wid) continue;
    if (classifyToken(t.norm, t.raw, t.first) === "new") { t.el.classList.add("new"); fresh.add(baseForm(t.norm)); }
  }
  state.freshWords = [...fresh];
  // estatísticas a partir do que está marcado na tela (inclui expressões)
  let known = 0, saved = 0;
  for (const t of toks) {
    if (t.el.classList.contains("new")) continue;
    if (t.el.dataset.wid && !t.el.classList.contains("learned")) saved++; else known++;
  }
  const st = { pct: toks.length ? Math.floor((100 * known) / toks.length) : 0, newTypes: fresh.size, saved: found.size };
  const stats = document.getElementById("reader-stats");
  if (stats) stats.innerHTML = `${statsBadge(st)} <span class="muted small">· ${toks.length} palavras · ${found.size} do vocabulário</span>`;
  const $fin = document.getElementById("finish");
  if ($fin) {
    $fin.innerHTML = fresh.size
      ? `<p class="small muted">Terminou a leitura? Marque as palavras que você não salvou como "conhecidas". Assim elas deixam de aparecer como novas e o app calcula melhor o nível de cada texto.</p>
         <button class="btn ok" id="finish-btn">✓ Terminei: marcar ${fresh.size} palavra(s) não salvas como conhecidas</button>`
      : `<p class="small ok-text">✓ Você conhece todas as palavras deste texto (exceto as que está estudando).</p>`;
    const b = document.getElementById("finish-btn");
    if (b) b.onclick = async () => {
      if (b.dataset.confirm !== "1") { b.dataset.confirm = "1"; b.textContent = `Confirmar: marcar ${fresh.size} como conhecidas`; return; }
      b.disabled = true;
      const n = await addKnown(state.freshWords);
      toast(`${n} palavra(s) marcadas como conhecidas`);
      highlight();
    };
  }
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

// Opção de tradução: negrito = comum, claro = rara; dica mostra as palavras inglesas equivalentes
function trChip(text, pos, score, back) {
  const freq = score >= 0.03 ? "f-high" : score >= 0.002 ? "f-mid" : "f-low";
  const title = back?.length ? `title="${esc(back.join(", "))}"` : "";
  return `<button class="chip ${freq}" data-act="pick" data-v="${esc(text)}" data-pos="${esc(pos)}" ${title}>${esc(text)}</button>`;
}

async function openLookup(term, context, anchor, els, range) {
  const existing = state.words.find((w) => norm(w.term) === norm(term));
  showPopup(`<span class="term">${esc(term)}</span><div class="loading">Consultando…</div>`, anchor, els);
  const { translation: tr, definition: def } = await lookup(term);
  if ($popup.hidden) return;
  const offline = !tr.main && !def.meanings?.length;
  const [i, j] = range || [];
  const canPrev = range && i > 0 && state.toks[i - 1].para === state.toks[i].para;
  const canNext = range && j < state.toks.length - 1 && state.toks[j + 1].para === state.toks[j].para;
  // classes gramaticais encontradas (tradutor + dicionário) e as já escolhidas
  const allPos = [...new Set([...(tr.byPos || []).map((g) => g.pos), ...(def.meanings || []).map((m) => posKey(m.pos))].filter(Boolean))];
  const selPos = new Set(existing?.pos ? posList(existing.pos) : allPos.length === 1 ? allPos : []);
  const posChoices = [...new Set([...allPos, ...selPos, ...(term.includes(" ") ? ["phrase", "phrasal verb", "idiom"] : ["noun", "verb", "adjective", "adverb"])])];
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
    ${allPos.length ? `<div class="pos-line">${allPos.map((p) => posBadge(p)).join(" ")}</div>` : ""}
    <h4>Tradução</h4>
    <div class="tr-main">${esc(tr.main || "—")}</div>
    ${(tr.byPos || []).map((g) => `
      <div class="pos-group">${posBadge(g.pos)}
        <div class="chips">${g.terms.map((t) => trChip(t.t, g.pos, t.score, t.back)).join("")}</div>
      </div>`).join("")}
    ${tr.alternatives?.length ? `<div class="pos-group"><span class="pos-badge pos-other">outras</span>
      <div class="chips">${tr.alternatives.map((a) => trChip(a, "", 0.01, [])).join("")}</div></div>` : ""}
    ${tr.byPos?.length ? `<p class="muted small legend-freq">Toque nas opções para montar a tradução. <b>Negrito</b> = mais comum · claro = rara.</p>` : ""}
    ${offline ? `<p class="muted small">Sem resposta dos serviços de tradução (está sem internet?). Você pode digitar a tradução abaixo.</p>` : ""}
    ${def.meanings?.length ? `<h4>Significado (inglês)</h4>${def.meanings.map((m) => `
      <div class="def-pos">${posBadge(m.pos)}</div>
      <ol class="defs">${m.definitions.map((d) => `<li>${esc(d.definition)}${d.example ? `<br><span class="example">“${esc(d.example)}”</span>` : ""}</li>`).join("")}</ol>`).join("")}` : ""}
    ${context ? `<h4>Contexto</h4><div class="context">${markTerm(context, term)}</div>
      <button class="btn sm" data-act="tr-ctx">Traduzir frase</button><div id="ctx-tr" class="muted small"></div>` : ""}
    <div class="field"><label>Classe gramatical neste contexto</label>
      <div class="chips" id="f-pos">${posChoices.map((p) => `<button class="pos-badge ${posClass(p)} pos-toggle ${selPos.has(p) ? "on" : ""}" data-act="pos" data-p="${esc(p)}">${esc(posLabel(p))}</button>`).join("")}</div>
    </div>
    <div class="field"><label>Tradução para salvar</label><input id="f-tr" value="${esc(existing?.translation || tr.main || "")}"></div>
    <div class="field"><label>Significado</label><textarea id="f-mean">${esc(existing?.meaning || summarizeDefs(def))}</textarea></div>
    <div class="field"><label>Notas</label><textarea id="f-notes" placeholder="opcional">${esc(existing?.notes || "")}</textarea></div>
    <div class="actions">
      <button class="btn primary" data-act="save">${existing ? "Atualizar / adicionar contexto" : "★ Salvar no vocabulário"}</button>
      ${!existing && !term.includes(" ") ? (isKnownWord(norm(term))
        ? `<button class="btn sm" data-act="unknown" title="Voltar a destacar como nova">Desmarcar conhecida</button>`
        : `<button class="btn sm ok" data-act="known" title="Não destacar mais esta palavra como nova">✓ Já conheço</button>`) : ""}
      <a class="btn sm" target="_blank" rel="noopener" href="https://translate.google.com/?sl=en&tl=pt&text=${encodeURIComponent(term)}">Google Tradutor ↗</a>
    </div>
  `, anchor, els);

  $popup.onclick = async (e) => {
    const btn = e.target.closest("[data-act]");
    const act = btn?.dataset.act;
    if (!act || btn.disabled) return;
    if (act === "close") closePopup();
    if (act === "speak") speak(term);
    if (act === "pick") {
      // monta a tradução: toca para incluir/remover a opção
      const $tr = document.getElementById("f-tr");
      const v = btn.dataset.v;
      let parts = $tr.value.split(/\s*[,;]\s*/).filter(Boolean);
      if (!btn.classList.contains("on") && !$popup.querySelector(".chip.on")) parts = []; // 1º toque substitui a sugestão
      const has = parts.some((x) => norm(x) === norm(v));
      parts = has ? parts.filter((x) => norm(x) !== norm(v)) : [...parts, v];
      $tr.value = parts.join(", ");
      $popup.querySelectorAll(".chip").forEach((c) => c.classList.toggle("on", parts.some((x) => norm(x) === norm(c.dataset.v))));
      if (!has && btn.dataset.pos) {
        selPos.add(btn.dataset.pos);
        $popup.querySelector(`.pos-toggle[data-p="${CSS.escape(btn.dataset.pos)}"]`)?.classList.add("on");
      }
    }
    if (act === "pos") {
      const p = btn.dataset.p;
      if (selPos.has(p)) selPos.delete(p); else selPos.add(p);
      btn.classList.toggle("on", selPos.has(p));
    }
    if (act === "tr-ctx") translateContext(context);
    if (act === "known" || act === "unknown") {
      btn.disabled = true;
      if (act === "known") await addKnown([term]); else await removeKnown(term);
      highlight();
      closePopup();
      toast(act === "known" ? `“${term}” marcada como conhecida` : `“${term}” volta a aparecer como nova`);
    }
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
        pos: [...selPos].join(", "),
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
    ${w.pos ? `<div class="pos-line">${posBadges(w.pos)}</div>` : ""}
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
      if (!w.learned && !w.term.includes(" ")) await addKnown([w.term]);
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
    if (act === "card-pos") return btn.classList.toggle("on");
    if (act === "del-frase") await db.deleteFrase(Number(btn.dataset.fid));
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
        pos: [...card.querySelectorAll(".pos-toggle.on")].map((b) => b.dataset.p).join(", "),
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
    ${w.pos ? `<div class="pos-line">${posBadges(w.pos)}</div>` : ""}
    <div class="view">
      ${w.meaning ? `<div class="small">${esc(w.meaning)}</div>` : ""}
      ${w.notes ? `<div class="small"><b>Notas:</b> ${esc(w.notes)}</div>` : ""}
      ${w.contexts.map((c) => `
        <div class="context small">${markTerm(c.sentence, w.term)}
          <div class="ctx-src">${esc(c.source)} <button class="btn sm danger" data-act="del-ctx" data-cid="${c.id}" title="Remover contexto">×</button></div>
        </div>`).join("")}
      ${w.frases?.length ? `<div class="small muted" style="margin-top:8px">✍ Minhas frases</div>${w.frases.map((f) => `
        <div class="context small mine">${markTerm(f.frase, w.term)}
          <div class="ctx-src">${esc(f.traducao)} <button class="btn sm danger" data-act="del-frase" data-fid="${f.id}" title="Remover frase">×</button></div>
        </div>`).join("")}` : ""}
    </div>
    <div class="edit" hidden>
      <div class="field"><label>Classe gramatical</label>
        <div class="chips">${[...new Set([...POS_COMMON, ...posList(w.pos)])].map((p) => `<button class="pos-badge ${posClass(p)} pos-toggle ${posList(w.pos).includes(p) ? "on" : ""}" data-act="card-pos" data-p="${esc(p)}">${esc(posLabel(p))}</button>`).join("")}</div>
      </div>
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

// ============================================================ exercícios
const shuffle = (a) => { for (let i = a.length - 1; i > 0; i--) { const j = Math.floor(Math.random() * (i + 1)); [a[i], a[j]] = [a[j], a[i]]; } return a; };

// Corretor gramatical (LanguageTool, serviço público gratuito)
async function grammarCheck(text) {
  try {
    const r = await fetch("https://api.languagetool.org/v2/check", {
      method: "POST",
      body: new URLSearchParams({ text, language: "en-US", motherTongue: "pt-BR" }),
    });
    if (!r.ok) return null;
    const d = await r.json();
    return (d.matches || []).map((m) => ({
      msg: m.message, offset: m.offset, length: m.length,
      bad: text.substr(m.offset, m.length),
      fixes: (m.replacements || []).slice(0, 3).map((x) => x.value),
    }));
  } catch {
    return null;
  }
}

function markErrors(text, errs) {
  let out = "", last = 0;
  for (const e of [...errs].sort((a, b) => a.offset - b.offset)) {
    if (e.offset < last) continue;
    out += esc(text.slice(last, e.offset)) + `<mark class="err">${esc(text.substr(e.offset, e.length) || "␣")}</mark>`;
    last = e.offset + e.length;
  }
  return out + esc(text.slice(last));
}

// Lacuna: acha o termo numa das frases de contexto
function makeCloze(w) {
  for (const c of shuffle([...w.contexts])) {
    const m = termRegex(w.term).exec(c.sentence);
    if (m) {
      const s = m.index + m[1].length;
      return { sentence: c.sentence, source: c.source, before: c.sentence.slice(0, s), answer: m[2], after: c.sentence.slice(s + m[2].length) };
    }
  }
  return null;
}

async function viewExercises() {
  await loadWords();
  $app.innerHTML = `
    <h1>Exercícios</h1>
    <p class="muted">Pratique as palavras salvas: complete as frases onde você as encontrou ou crie frases suas.</p>
    <div class="filters">
      <select id="ex-mode">
        <option value="mix">Misto</option>
        <option value="cloze">Completar frases</option>
        <option value="write">Criar frases</option>
        <option value="translate">Traduzir (PT → EN)</option>
        <option value="dictation">Ditado</option>
      </select>
      <select id="ex-n"><option value="5">5 itens</option><option value="10">10 itens</option><option value="20">20 itens</option></select>
      <button class="btn primary" id="ex-start">Recomeçar</button>
    </div>
    <div id="ex"></div>`;
  const $mode = document.getElementById("ex-mode"), $n = document.getElementById("ex-n");
  $mode.value = store("exMode") || "mix";
  $n.value = store("exN") || "10";
  const start = () => {
    store("exMode", $mode.value);
    store("exN", $n.value);
    runExercises($mode.value, Number($n.value));
  };
  document.getElementById("ex-start").onclick = start;
  $mode.onchange = start;
  $n.onchange = start;
  start();
}

function runExercises(mode, n) {
  const $ex = document.getElementById("ex");
  if (!state.words.length) {
    $ex.innerHTML = `<div class="empty muted">Salve algumas palavras durante a leitura para gerar exercícios.</div>`;
    return;
  }
  const items = state.words
    .filter((w) => mode === "write" || mode === "mix" || w.contexts.length)
    .map((w) => ({ w, score: (w.learned ? 0.4 : 0) + (w.correct + 1) / (w.reviews + 2) + Math.random() * 0.3 }))
    .sort((a, b) => a.score - b.score)
    .slice(0, n)
    .map(({ w }) => {
      const cloze = makeCloze(w); // frase de contexto com a palavra (se houver)
      let type = mode;
      if (mode === "mix") type = cloze ? ["cloze", "cloze", "write", "translate", "dictation"][Math.floor(Math.random() * 5)] : "write";
      if (type !== "write" && !cloze) type = "write"; // palavra sem frase de contexto
      return { w, type, cloze };
    });
  let k = 0, right = 0;

  const next = (ok) => {
    if (ok) right++;
    k++;
    show();
  };
  const show = () => {
    document.onkeydown = null;
    if (k >= items.length) {
      $ex.innerHTML = `<div class="flash"><div class="term">Fim dos exercícios 🎉</div>
        <p>${right} de ${items.length} certos.</p>
        <div class="row"><button class="btn primary" id="again">Mais exercícios</button><a class="btn" href="#/vocab">Ver vocabulário</a></div></div>`;
      document.getElementById("again").onclick = () => runExercises(mode, n);
      return;
    }
    const it = items[k];
    const head = `<div class="muted small">${k + 1} / ${items.length}</div>`;
    if (it.type === "cloze") renderCloze($ex, head, it, next);
    else if (it.type === "dictation") renderDictation($ex, head, it, next);
    else if (it.type === "translate") renderTranslate($ex, head, it, next);
    else renderWrite($ex, head, it, next);
  };
  show();
}

function renderCloze($ex, head, { w, cloze }, next) {
  const width = Math.max(4, cloze.answer.length + 1);
  $ex.innerHTML = `
    <div class="flash ex">
      ${head}
      <h3>Complete a frase</h3>
      <div class="context ex-sentence">${esc(cloze.before)}<input id="ans" class="blank" autocomplete="off" autocapitalize="off" autocorrect="off" spellcheck="false" style="width:${width}ch">${esc(cloze.after)}</div>
      <div class="ex-hints">${posBadges(w.pos)} <span class="tr">${esc(w.translation || "")}</span></div>
      <div class="row">
        <button class="btn sm" id="hint">💡 Dica</button>
        <button class="btn sm" id="opts">Mostrar opções</button>
        <button class="btn sm" id="sp">🔊 Ouvir frase</button>
      </div>
      <div class="chips ex-choices" id="choices"></div>
      <div id="fb" class="ex-fb"></div>
      <div class="row"><button class="btn primary" id="check">Verificar</button></div>
    </div>`;
  const $ans = document.getElementById("ans");
  const $check = document.getElementById("check");
  $ans.focus();
  let hints = 0, done = false, ok = false;
  document.getElementById("hint").onclick = () => {
    hints = Math.min(hints + 1, cloze.answer.length);
    $ans.placeholder = cloze.answer.slice(0, hints) + "…";
    $ans.focus();
  };
  document.getElementById("opts").onclick = (e) => {
    e.currentTarget.disabled = true;
    const others = shuffle(state.words.filter((x) => x.id !== w.id).map((x) => x.term)).slice(0, 3);
    document.getElementById("choices").innerHTML = shuffle([cloze.answer, ...others])
      .map((o) => `<button class="chip" data-v="${esc(o)}">${esc(o)}</button>`).join("");
  };
  document.getElementById("choices").onclick = (e) => {
    const c = e.target.closest(".chip");
    if (c && !done) { $ans.value = c.dataset.v; $check.click(); }
  };
  document.getElementById("sp").onclick = () => speak(cloze.sentence);
  $check.onclick = async () => {
    if (done) return next(ok);
    const user = norm($ans.value).replace(/\s+/g, " ").trim();
    if (!user) return $ans.focus();
    done = true;
    const exact = user === norm(cloze.answer);
    const base = !exact && (user === norm(w.term) || forms(norm(w.term)).has(user));
    ok = exact || base;
    $ans.disabled = true;
    $ans.classList.add(ok ? "right" : "wrong");
    const fb = document.getElementById("fb");
    fb.innerHTML = `
      <p class="${ok ? "ok-text" : "bad-text"}">${exact ? "✓ Correto!" : base ? `✓ Quase! Na frase, a forma usada é <b>${esc(cloze.answer)}</b>.` : `✗ A resposta era <b>${esc(cloze.answer)}</b>.`}</p>
      <div class="context">${markTerm(cloze.sentence, w.term)}<div class="ctx-src">${esc(cloze.source)}</div></div>
      <p class="small muted" id="fb-tr">traduzindo…</p>`;
    $check.textContent = "Próximo →";
    $check.focus();
    db.reviewWord(w, ok);
    const d = await lookup(cloze.sentence, false);
    const $tr = document.getElementById("fb-tr");
    if ($tr) $tr.textContent = d.translation?.main || "";
  };
  $ans.addEventListener("keydown", (e) => { if (e.key === "Enter") $check.click(); });
}

function renderWrite($ex, head, { w }, next) {
  $ex.innerHTML = `
    <div class="flash ex">
      ${head}
      <h3>Crie uma frase</h3>
      <div class="term">${esc(w.term)} <button class="btn sm" id="sp">🔊</button></div>
      <div class="ex-hints">${posBadges(w.pos)} <span class="tr">${esc(w.translation || "")}</span></div>
      ${w.meaning ? `<p class="small muted">${esc(w.meaning)}</p>` : ""}
      <p class="small">Escreva uma frase em inglês usando <b>${esc(w.term)}</b>. Pode flexionar (plural, passado, -ing…).</p>
      <textarea id="txt" class="ex-text" rows="3" placeholder="Your sentence…" autocapitalize="sentences"></textarea>
      <div id="fb" class="ex-fb"></div>
      <div class="row">
        <button class="btn primary" id="check">Verificar</button>
        ${w.contexts.length ? `<button class="btn" id="model">Ver exemplo</button>` : ""}
        <button class="btn" id="skip">Pular</button>
      </div>
      <div id="model-box"></div>
      ${w.frases?.length ? `<details class="small ex-prev"><summary>Suas frases anteriores (${w.frases.length})</summary>
        ${w.frases.map((f) => `<div class="context mine">${markTerm(f.frase, w.term)}<div class="ctx-src">${esc(f.traducao)}</div></div>`).join("")}</details>` : ""}
    </div>`;
  const $txt = document.getElementById("txt");
  const $check = document.getElementById("check");
  const $fb = document.getElementById("fb");
  $txt.focus();
  let verdict = null; // { ok, translation } da última verificação
  let reviewed = false;
  const finish = async (save) => {
    const ok = !!verdict?.ok;
    if (!reviewed) { reviewed = true; db.reviewWord(w, ok); }
    if (save) await db.addFrase(w.id, $txt.value.trim(), verdict?.translation || "");
    next(ok);
  };
  document.getElementById("sp").onclick = () => speak(w.term);
  document.getElementById("skip").onclick = () => next(false);
  const $model = document.getElementById("model");
  if ($model) $model.onclick = () => {
    const c = w.contexts[Math.floor(Math.random() * w.contexts.length)];
    document.getElementById("model-box").innerHTML = `<div class="context small">${markTerm(c.sentence, w.term)}<div class="ctx-src">${esc(c.source)}</div></div>`;
  };
  $txt.addEventListener("input", () => { if (verdict) { $check.textContent = "Verificar de novo"; $check.dataset.mode = "check"; } });
  $txt.addEventListener("keydown", (e) => { if (e.key === "Enter" && (e.ctrlKey || e.metaKey)) $check.click(); });

  $check.onclick = async () => {
    if ($check.dataset.mode === "save") return finish(true);
    const text = $txt.value.trim();
    if (!text) return $txt.focus();
    $check.disabled = true;
    $fb.innerHTML = `<p class="muted">Verificando…</p>`;
    const used = termRegex(w.term).test(text);
    const [errs, tr] = await Promise.all([grammarCheck(text), lookup(text, false)]);
    $check.disabled = false;
    const translation = tr.translation?.main || "";
    verdict = { ok: used && Array.isArray(errs) && errs.length === 0, translation };
    $fb.innerHTML = `
      <p class="${used ? "ok-text" : "bad-text"}">${used ? `✓ Você usou <b>${esc(w.term)}</b>.` : `⚠ Sua frase não usa <b>${esc(w.term)}</b> (nem uma forma dela).`}</p>
      ${errs === null ? `<p class="muted small">Corretor indisponível agora (sem internet ou limite atingido).</p>`
        : errs.length === 0 ? `<p class="ok-text">✓ O corretor não encontrou erros.</p>`
        : `<div class="context">${markErrors(text, errs)}</div>
           <ul class="ex-errs">${errs.map((e, idx) => `<li><b>“${esc(e.bad)}”</b> ${e.fixes.length ? `→ ${e.fixes.map((f) => `<button class="chip" data-fix="${idx}" data-v="${esc(f)}">${esc(f) || "(remover)"}</button>`).join(" ")}` : ""}<br><span class="muted small">${esc(e.msg)}</span></li>`).join("")}</ul>`}
      ${translation ? `<p class="small">Em português, sua frase fica: <i>“${esc(translation)}”</i><br><span class="muted">É isso que você quis dizer?</span></p>` : ""}`;
    $check.textContent = "💾 Salvar frase e continuar";
    $check.dataset.mode = "save";
    // aplicar correção sugerida
    $fb.querySelectorAll("[data-fix]").forEach((b) => b.addEventListener("click", () => {
      const e = errs[Number(b.dataset.fix)];
      $txt.value = text.slice(0, e.offset) + b.dataset.v + text.slice(e.offset + e.length);
      $txt.dispatchEvent(new Event("input"));
      $check.click();
    }));
  };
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
  state.shared = takeSharedPayload();
  await Promise.all([loadWords(), loadKnown(), loadDays()]);
  route();
}

window.addEventListener("hashchange", () => { if (started) route(); });
// Começa só depois que todos os scripts (lemma.js, study.js) carregaram
document.addEventListener("DOMContentLoaded", () => {
  sb.auth.onAuthStateChange((_event, session) => {
    // adia para fora do callback (recomendação do supabase-js)
    setTimeout(() => start(session), 0);
  });
});
