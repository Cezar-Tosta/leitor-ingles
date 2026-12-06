"use strict";
// Formas irregulares do inglês e redução de palavras à forma base ("lema").
// Usado para: destacar palavras salvas em qualquer forma (made → make)
// e calcular quantas palavras de um texto você já conhece.

// verbo: "passado particípio" (variações separadas por /)
const IRREGULAR_VERBS = `
arise arose arisen|awake awoke awoken|be was/were been|bear bore borne/born|beat beat beaten|become became become
begin began begun|bend bent bent|bet bet bet|bind bound bound|bite bit bitten|bleed bled bled|blow blew blown
break broke broken|breed bred bred|bring brought brought|broadcast broadcast broadcast|build built built
burn burnt/burned burnt/burned|burst burst burst|buy bought bought|cast cast cast|catch caught caught
choose chose chosen|cling clung clung|come came come|cost cost cost|creep crept crept|cut cut cut|deal dealt dealt
dig dug dug|do did done|draw drew drawn|dream dreamt/dreamed dreamt/dreamed|drink drank drunk|drive drove driven
dwell dwelt dwelt|eat ate eaten|fall fell fallen|feed fed fed|feel felt felt|fight fought fought|find found found
flee fled fled|fling flung flung|fly flew flown|forbid forbade forbidden|forecast forecast forecast|foresee foresaw foreseen
forget forgot forgotten|forgive forgave forgiven|freeze froze frozen|get got got/gotten|give gave given|go went gone
grind ground ground|grow grew grown|hang hung hung|have had had|hear heard heard|hide hid hidden|hit hit hit
hold held held|hurt hurt hurt|keep kept kept|kneel knelt knelt|know knew known|lay laid laid|lead led led
lean leant/leaned leant/leaned|leap leapt/leaped leapt/leaped|learn learnt/learned learnt/learned|leave left left
lend lent lent|let let let|lie lay lain|light lit lit|lose lost lost|make made made|mean meant meant|meet met met
mislead misled misled|mistake mistook mistaken|misunderstand misunderstood misunderstood|overcome overcame overcome
overtake overtook overtaken|pay paid paid|prove proved proven|put put put|quit quit quit|read read read|rid rid rid
ride rode ridden|ring rang rung|rise rose risen|run ran run|saw sawed sawn|say said said|see saw seen|seek sought sought
sell sold sold|send sent sent|set set set|sew sewed sewn|shake shook shaken|shed shed shed|shine shone shone
shoot shot shot|show showed shown|shrink shrank shrunk|shut shut shut|sing sang sung|sink sank sunk|sit sat sat
slay slew slain|sleep slept slept|slide slid slid|sling slung slung|slit slit slit|smell smelt/smelled smelt/smelled
sow sowed sown|speak spoke spoken|speed sped sped|spell spelt/spelled spelt/spelled|spend spent spent|spill spilt/spilled spilt/spilled
spin spun spun|spit spat spat|split split split|spoil spoilt/spoiled spoilt/spoiled|spread spread spread|spring sprang sprung
stand stood stood|steal stole stolen|stick stuck stuck|sting stung stung|stink stank stunk|stride strode stridden
strike struck struck|string strung strung|strive strove striven|swear swore sworn|sweep swept swept|swell swelled swollen
swim swam swum|swing swung swung|take took taken|teach taught taught|tear tore torn|tell told told|think thought thought
throw threw thrown|thrust thrust thrust|tread trod trodden|understand understood understood|undertake undertook undertaken
undo undid undone|upset upset upset|wake woke woken|wear wore worn|weave wove woven|weep wept wept|win won won
wind wound wound|withdraw withdrew withdrawn|wring wrung wrung|write wrote written
`;

// outras formas irregulares: "base forma1 forma2..."
const IRREGULAR_OTHER = `
man men|woman women|child children|person people|foot feet|tooth teeth|mouse mice|goose geese|ox oxen
life lives|wife wives|knife knives|leaf leaves|half halves|wolf wolves|shelf shelves|thief thieves|loaf loaves
good better best|well better best|bad worse worst|badly worse worst|far farther further farthest furthest
little less least|many more most|much more most|be am is are being|have has having|do does doing
`;

const LEMMA = new Map();   // forma -> base
const FORMS_OF = new Map(); // base -> Set(formas irregulares)

(function build() {
  const add = (base, form) => {
    if (!form || form === base) return;
    if (!LEMMA.has(form)) LEMMA.set(form, base);
    if (!FORMS_OF.has(base)) FORMS_OF.set(base, new Set());
    FORMS_OF.get(base).add(form);
  };
  for (const entry of IRREGULAR_VERBS.split(/[|\n]/)) {
    const [base, past, part] = entry.trim().split(/\s+/);
    if (!base || !past) continue;
    for (const f of [...past.split("/"), ...(part || "").split("/")]) add(base, f);
    // 3ª pessoa e gerúndio regulares de verbos irregulares
    add(base, base.endsWith("s") || base.endsWith("sh") || base.endsWith("ch") || base.endsWith("o") ? base + "es" : base + "s");
  }
  for (const entry of IRREGULAR_OTHER.split(/[|\n]/)) {
    const [base, ...rest] = entry.trim().split(/\s+/);
    if (base) rest.forEach((f) => add(base, f));
  }
})();

// Candidatos a forma base de uma palavra (regras simples + irregulares)
function lemmas(word) {
  const w = word.toLowerCase().replace(/’/g, "'").replace(/'s$/, "");
  const out = new Set([w]);
  if (LEMMA.has(w)) out.add(LEMMA.get(w));
  const tryAdd = (x) => { if (x && x.length > 1) out.add(x); };
  if (w.endsWith("ies") && w.length > 4) tryAdd(w.slice(0, -3) + "y");
  if (w.endsWith("es") && w.length > 3) tryAdd(w.slice(0, -2));
  if (w.endsWith("s") && !w.endsWith("ss") && w.length > 3) tryAdd(w.slice(0, -1));
  if (w.endsWith("ied") && w.length > 4) tryAdd(w.slice(0, -3) + "y");
  if (w.endsWith("ed") && w.length > 3) {
    const s = w.slice(0, -2);
    tryAdd(s); tryAdd(s + "e");
    if (/(.)\1$/.test(s)) tryAdd(s.slice(0, -1));
  }
  if (w.endsWith("ing") && w.length > 4) {
    const s = w.slice(0, -3);
    tryAdd(s); tryAdd(s + "e");
    if (/(.)\1$/.test(s)) tryAdd(s.slice(0, -1));
    if (s.endsWith("y")) tryAdd(s.slice(0, -1) + "ie");
  }
  for (const suf of ["er", "est"]) {
    if (w.endsWith(suf) && w.length > suf.length + 2) {
      const s = w.slice(0, -suf.length);
      tryAdd(s); tryAdd(s + "e");
      if (s.endsWith("i")) tryAdd(s.slice(0, -1) + "y");
      if (/(.)\1$/.test(s)) tryAdd(s.slice(0, -1));
    }
  }
  if (w.endsWith("ly") && w.length > 4) {
    tryAdd(w.slice(0, -2));
    if (w.endsWith("ily")) tryAdd(w.slice(0, -3) + "y");
  }
  return out;
}

// Forma base preferida (para guardar a palavra como "conhecida")
function baseForm(word) {
  const w = word.toLowerCase().replace(/’/g, "'").replace(/'s$/, "");
  if (FORMS_OF.has(w)) return w; // a própria palavra já é uma forma base (ex.: "lay", "saw")
  return LEMMA.get(w) || w;
}

// Marcadores de expressões idiomáticas: "make up one's mind" casa com "made up her mind"
const POSSESSIVES = new Set(["my", "your", "his", "her", "its", "our", "their", "one's"]);
const ANY_WORD = new Set(["someone", "somebody", "something", "sb", "sth", "one"]);
function phraseSlotMatches(want, tokenNorm) {
  if (want === "one's") return POSSESSIVES.has(tokenNorm);
  if (ANY_WORD.has(want)) return true;
  return false;
}
