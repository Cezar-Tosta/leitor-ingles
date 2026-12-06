"use strict";

// ============================================================ estado
const state = {
  words: [],          // vocabulário salvo
  formIndex: new Map(), // forma normalizada -> palavra (termos de 1 palavra)
  phrases: [],        // [{tokens:[...], word}] (termos com 2+ palavras)
  text: null,         // texto aberto
  toks: [],           // tokens de palavra do texto aberto
};

const $app = document.getElementById("app");
const $popup = document.getElementById("popup");
const WORD_RE = /[A-Za-zÀ-ÿ]+(?:['’][A-Za-zÀ-ÿ]+)*/g;

// ============================================================ utilidades
const esc = (s) => String(s ?? "").replace(/[&<>"']/g, (c) => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;" })[c]);
const norm = (s) => s.toLowerCase().replace(/’/g, "'");
const reEsc = (s) => s.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");

async function api(path, opts = {}) {
  const res = await fetch("/api" + path, {
    headers: { "Content-Type": "application/json" },
    ...opts,
    body: opts.body ? JSON.stringify(opts.body) : undefined,
  });
  if (!res.ok) throw new Error((await res.json().catch(() => ({}))).error || res.statusText);
  return res.json();
}

function toast(msg) {
  const t = document.getElementById("toast");
  t.textContent = msg;
  t.hidden = false;
  clearTimeout(toast._t);
  toast._t = setTimeout(() => (t.hidden = true), 2200);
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

// ============================================================ vocabulário
async function loadWords() {
  state.words = await api("/words");
  state.formIndex = new Map();
  state.phrases = [];
  for (const w of state.words) {
    const toks = (norm(w.term).match(WORD_RE) || []);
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

// ============================================================ roteamento
function route() {
  closePopup();
  const h = location.hash.replace(/^#\/?/, "");
  const [view, ...rest] = h.split("/");
  document.querySelectorAll("[data-nav]").forEach((a) => {
    a.classList.toggle("active", a.dataset.nav === (view === "read" ? "texts" : view || "texts"));
  });
  if (view === "read") return viewReader(decodeURIComponent(rest.join("/")));
  if (view === "vocab") return viewVocab();
  if (view === "review") return viewReview();
  return viewTexts();
}

// ============================================================ lista de textos
async function viewTexts() {
  const texts = await api("/texts");
  const last = store("lastText");
  $app.innerHTML = `
    <h1>Textos</h1>
    <p class="muted">Coloque arquivos <code>.txt</code> na pasta <code>textos/</code> (ex.: <code>001-meu-texto.txt</code>) ou envie por aqui.</p>
    <div class="toolbar">
      <label class="btn primary">＋ Adicionar .txt
        <input id="upload" type="file" accept=".txt,text/plain" multiple hidden>
      </label>
      ${last ? `<a class="btn" href="#/read/${encodeURIComponent(last)}">Continuar: ${esc(last)}</a>` : ""}
    </div>
    ${texts.length ? `<ul class="text-list">${texts.map((t) => `
      <li class="text-item"><a href="#/read/${encodeURIComponent(t.file)}">
        <span class="num">#${t.num}</span>
        <span class="spacer"><b>${esc(t.title)}</b><br><span class="muted small">${esc(t.file)}</span></span>
        <span class="muted small">${t.words} palavras</span>
      </a></li>`).join("")}</ul>`
    : `<div class="empty muted">Nenhum texto ainda. Adicione um arquivo .txt para começar.</div>`}
  `;
  document.getElementById("upload").addEventListener("change", async (e) => {
    for (const file of e.target.files) {
      const content = await file.text();
      await api("/texts", { method: "POST", body: { filename: file.name, content } });
    }
    toast("Texto(s) adicionado(s)");
    viewTexts();
  });
}

// ============================================================ leitor
async function viewReader(file) {
  let t;
  try {
    t = await api("/texts/" + encodeURIComponent(file));
  } catch {
    $app.innerHTML = `<p>Texto não encontrado. <a href="#/">Voltar</a></p>`;
    return;
  }
  const all = await api("/texts");
  const idx = all.findIndex((x) => x.file === t.file);
  const prev = all[idx - 1], next = all[idx + 1];
  state.text = t;
  store("lastText", t.file);

  $app.innerHTML = `
    <div class="reader-head">
      <div class="spacer">
        <div class="muted small">Texto #${t.num}</div>
        <h1>${esc(t.title)}</h1>
        <div class="muted small" id="reader-stats"></div>
      </div>
      <div class="row">
        <button class="btn sm" id="font-dec" title="Diminuir fonte">A−</button>
        <button class="btn sm" id="font-inc" title="Aumentar fonte">A+</button>
        ${prev ? `<a class="btn sm" href="#/read/${encodeURIComponent(prev.file)}">← #${prev.num}</a>` : ""}
        ${next ? `<a class="btn sm" href="#/read/${encodeURIComponent(next.file)}">#${next.num} →</a>` : ""}
      </div>
    </div>
    <article class="reader" id="reader"></article>
    <div class="legend">
      <span class="l-saved">palavra salva</span>
      <span class="l-phrase">expressão salva</span>
      <span class="l-learned">já aprendida</span>
      <span>· Clique numa palavra ou selecione várias para traduzir.</span>
    </div>
  `;
  renderText(t.content);
  highlight();

  const size = Number(store("fontSize")) || 20;
  setFont(size);
  document.getElementById("font-dec").onclick = () => setFont(getFont() - 1);
  document.getElementById("font-inc").onclick = () => setFont(getFont() + 1);

  const reader = document.getElementById("reader");
  reader.addEventListener("mouseup", onReaderMouseUp);
}

const getFont = () => Number(getComputedStyle(document.documentElement).getPropertyValue("--reader-size").replace("px", "")) || 20;
function setFont(px) {
  px = Math.max(14, Math.min(32, px));
  document.documentElement.style.setProperty("--reader-size", px + "px");
  store("fontSize", String(px));
}

function renderText(content) {
  const reader = document.getElementById("reader");
  const paras = content.replace(/\r\n?/g, "\n").split(/\n\s*\n/).map((p) => p.trim()).filter(Boolean);
  state.toks = [];
  state.paras = paras;
  const frag = document.createDocumentFragment();
  paras.forEach((p, pi) => {
    const el = document.createElement("p");
    let last = 0;
    for (const m of p.matchAll(WORD_RE)) {
      if (m.index > last) el.append(p.slice(last, m.index));
      const span = document.createElement("span");
      span.className = "w";
      span.textContent = m[0];
      span.dataset.i = state.toks.length;
      state.toks.push({ el: span, norm: norm(m[0]), para: pi, start: m.index, end: m.index + m[0].length });
      el.append(span);
      last = m.index + m[0].length;
    }
    if (last < p.length) el.append(p.slice(last));
    frag.append(el);
  });
  reader.replaceChildren(frag);
}

// Marca no texto todas as palavras/expressões do vocabulário
function highlight() {
  const toks = state.toks;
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
        if (!(tk.norm === want || (k === n - 1 && forms(want).has(tk.norm)) || (k === 0 && forms(want).has(tk.norm)))) { ok = false; break; }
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

// Frase (contexto) que contém o token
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

function onReaderMouseUp(ev) {
  const sel = window.getSelection();
  if (sel && !sel.isCollapsed && sel.toString().trim()) {
    const range = sel.getRangeAt(0);
    const spans = state.toks.filter((t) => range.intersectsNode(t.el));
    if (spans.length) {
      const first = spans[0], last = spans.at(-1);
      let term;
      if (first.para === last.para) {
        term = state.paras[first.para].slice(first.start, last.end).replace(/\s+/g, " ");
      } else {
        term = spans.map((t) => t.el.textContent).join(" ");
      }
      const context = sentenceAround(first.para, first.start, last.end);
      spans.forEach((t) => t.el.classList.add("active"));
      openLookup(term, context, first.el, spans.map((t) => t.el));
      return;
    }
  }
  const el = ev.target.closest(".w");
  if (!el) return;
  const tok = state.toks[Number(el.dataset.i)];
  const context = sentenceAround(tok.para, tok.start, tok.end);
  el.classList.add("active");
  if (el.dataset.wid) {
    openSaved(wordById(el.dataset.wid), context, el);
  } else {
    openLookup(el.textContent, context, el, [el]);
  }
}

// ============================================================ popup
let activeEls = [];
function placePopup(anchor) {
  $popup.hidden = false;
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
  placePopup(anchor);
}

function summarizeDefs(def) {
  if (!def?.meanings?.length) return "";
  return def.meanings.slice(0, 3).map((m) => `(${m.pos}) ${m.definitions[0]?.definition || ""}`).join(" | ");
}

async function openLookup(term, context, anchor, els) {
  const existing = state.words.find((w) => norm(w.term) === norm(term));
  showPopup(`<span class="term">${esc(term)}</span><div class="loading">Consultando…</div>`, anchor, els);
  let data;
  try {
    data = await api("/lookup?q=" + encodeURIComponent(term));
  } catch {
    data = { translation: { main: "", alternatives: [] }, definition: { meanings: [] } };
  }
  const tr = data.translation || {};
  const def = data.definition || {};
  const offline = !tr.main && !def.meanings?.length;
  showPopup(`
    <div><span class="term">${esc(term)}</span> <span class="phon">${esc(def.phonetic || "")}</span>
      <button class="btn sm" data-act="speak" title="Ouvir">🔊</button></div>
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
    const act = e.target.closest("[data-act]")?.dataset.act;
    if (act === "close") closePopup();
    if (act === "speak") speak(term);
    if (act === "pick") document.getElementById("f-tr").value = e.target.dataset.v;
    if (act === "tr-ctx") translateContext(context);
    if (act === "save") {
      await api("/words", {
        method: "POST",
        body: {
          term,
          translation: document.getElementById("f-tr").value.trim(),
          meaning: document.getElementById("f-mean").value.trim(),
          notes: document.getElementById("f-notes").value.trim(),
          context,
          source: state.text ? `#${state.text.num} ${state.text.title}` : "",
        },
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
  try {
    const d = await api("/lookup?def=0&q=" + encodeURIComponent(context));
    out.textContent = d.translation?.main || "Sem tradução.";
  } catch {
    out.textContent = "Erro ao traduzir.";
  }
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
    const act = e.target.closest("[data-act]")?.dataset.act;
    if (act === "close") closePopup();
    if (act === "speak") speak(w.term);
    if (act === "tr-ctx") translateContext(context);
    if (act === "lookup") openLookup(w.term, context, anchor, els);
    if (act === "add-ctx") {
      await api("/words", { method: "POST", body: { term: w.term, context, source: `#${state.text.num} ${state.text.title}` } });
      await loadWords();
      closePopup();
      toast("Contexto guardado");
    }
    if (act === "learned") {
      await api("/words/" + w.id, { method: "PUT", body: { learned: w.learned ? 0 : 1 } });
      await loadWords();
      highlight();
      closePopup();
    }
  };
}

document.addEventListener("keydown", (e) => { if (e.key === "Escape") closePopup(); });
document.addEventListener("mousedown", (e) => {
  if (!$popup.hidden && !$popup.contains(e.target) && !e.target.closest(".w")) closePopup();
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
    let list = state.words.filter((w) =>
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
    const id = card.dataset.id;
    const w = wordById(id);
    const act = btn.dataset.act;
    if (act === "speak") return speak(w.term);
    if (act === "del") {
      if (btn.dataset.confirm !== "1") { btn.dataset.confirm = "1"; btn.textContent = "Confirmar exclusão"; return; }
      await api("/words/" + id, { method: "DELETE" });
    }
    if (act === "learned") await api("/words/" + id, { method: "PUT", body: { learned: w.learned ? 0 : 1 } });
    if (act === "del-ctx") await api("/contexts/" + btn.dataset.cid, { method: "DELETE" });
    if (act === "edit") {
      card.querySelector(".view").hidden = true;
      card.querySelector(".edit").hidden = false;
      return;
    }
    if (act === "cancel") { render(); return; }
    if (act === "save") {
      await api("/words/" + id, {
        method: "PUT",
        body: {
          translation: card.querySelector("[name=tr]").value.trim(),
          meaning: card.querySelector("[name=mean]").value.trim(),
          notes: card.querySelector("[name=notes]").value.trim(),
        },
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
  // prioridade: menos acertos relativos, depois revisadas há mais tempo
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
        <div class="row" id="b1"><button class="btn primary" id="reveal">Mostrar resposta (espaço)</button></div>
        <div class="row" id="b2" hidden>
          <button class="btn danger" id="no">✗ Não lembrei (1)</button>
          <button class="btn ok" id="yes">✓ Lembrei (2)</button>
          <button class="btn" id="learn">Já sei bem — marcar aprendida</button>
        </div>
      </div>`;
    const reveal = () => { document.getElementById("ans").hidden = false; document.getElementById("b1").hidden = true; document.getElementById("b2").hidden = false; };
    const answer = async (ok, learned = false) => {
      await api(`/words/${w.id}/review`, { method: "POST", body: { ok } });
      if (learned) await api("/words/" + w.id, { method: "PUT", body: { learned: 1 } });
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
      if (!location.hash.startsWith("#/review")) { document.onkeydown = null; return; }
      if (e.key === " " && !document.getElementById("b1").hidden) { e.preventDefault(); reveal(); }
      else if (e.key === "1" && !document.getElementById("b2").hidden) answer(false);
      else if (e.key === "2" && !document.getElementById("b2").hidden) answer(true);
    };
  };
  show();
}

// ============================================================ início
window.addEventListener("hashchange", route);
loadWords().then(route);
