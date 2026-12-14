// Logica pura del bot dei turni: calcolo turni, testi, lettura dei messaggi del gruppo.
// Niente I/O qui: index.ts legge/salva su Supabase e manda su WhatsApp, ?azione=simula usa la stessa logica in memoria.

export type Turni = { start: string; persone: string[]; jolly: string; slot: string[]; override: Record<string, string>; assenze?: Record<string, string[]> };
export type Blocco = { nome: string; dal: string; al: string };
export type Evento = { name?: string; start?: string; end?: string; notes?: string; place?: string };
// Richiesta di sostituzione in attesa di risposta nel gruppo
export type Richiesta = { ds: string; slots: number[]; assente: string; candidato: string; provati: string[]; msgId?: string; creata: number; offerta?: boolean };

export const first = (n: string) => String(n || "").trim().split(/\s+/)[0];
const stesso = (a?: string, b?: string) => !!a && !!b && first(a).toLowerCase() === first(b).toLowerCase();

// "Adesso" a Roma; nei test si può fissare
let oraFinta: string | null = null;
export const fissaOra = (s: string | null) => { oraFinta = s; };
export const ROME = () => oraFinta ? new Date(oraFinta) : new Date(new Date().toLocaleString("en-US", { timeZone: "Europe/Rome" }));
export const iso = (d: Date) => `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, "0")}-${String(d.getDate()).padStart(2, "0")}`;
export const breveDi = (ds: string) => {
  const d = new Date(ds + "T12:00Z");
  const m = d.toLocaleDateString("it-IT", { month: "long", timeZone: "UTC" });
  return `${d.getUTCDate()} ${m[0].toUpperCase()}${m.slice(1, 3)}`;
};

function tuttiBlocchi(T: Turni, B: Blocco[]): Blocco[] {
  const wa = Object.entries(T.assenze || {}).flatMap(([ds, L]) => (L || []).map((nome) => ({ nome, dal: ds, al: ds })));
  return [...B, ...wa];
}
export function bloccato(T: Turni, B: Blocco[], n: string, ds: string): boolean {
  if (!n) return false;
  return tuttiBlocchi(T, B).some((b) => stesso(b.nome, n) && b.dal <= ds && ds <= b.al);
}
export function turno(T: Turni, ds: string, slot: number, B: Blocco[] = []): string {
  const ov = T.override || {};
  if (ov[ds + ":" + slot] !== undefined) return ov[ds + ":" + slot];
  if (ov[ds] !== undefined) return ov[ds];
  const P = (T.persone || []).filter(Boolean);
  if (!P.length || !T.start || ds < T.start) return "";
  const w = Math.round((new Date(ds + "T12:00Z").getTime() - new Date(T.start + "T12:00Z").getTime()) / (7 * 864e5));
  if (w < 0) return "";
  for (let k = 0; k < P.length; k++) { const n = P[(w + k) % P.length]; if (!bloccato(T, B, n, ds)) return n; }
  return bloccato(T, B, T.jolly, ds) ? "" : (T.jolly || "");
}

export function seme(str: string) {
  return (k: number) => {
    let h = 2166136261;
    for (const c of `${str}#${k}`) h = Math.imul(h ^ c.charCodeAt(0), 16777619);
    h ^= h >>> 16; h = Math.imul(h, 0x85ebca6b); h ^= h >>> 13; h = Math.imul(h, 0xc2b2ae35); h ^= h >>> 16;
    return ((h >>> 0) % 10000) / 10000;
  };
}

// ---------- Eventi ----------
function rigaEvento(e: Evento, T: Turni, daMin: string): string {
  const nomi = [...(T.persone || []), T.jolly].filter(Boolean).map((n) => first(n));
  const ds = String(e.start).slice(0, 10) < daMin ? daMin : String(e.start).slice(0, 10);
  const d = new Date(ds + "T12:00Z");
  const gg = d.toLocaleDateString("it-IT", { weekday: "long", timeZone: "UTC" });
  const mese = d.toLocaleDateString("it-IT", { month: "long", timeZone: "UTC" });
  const note = String(e.notes || "");
  const oraM = String(e.start).match(/T(\d{2}):(\d{2})/) || note.match(/\bore\s+(\d{1,2})(?:[:.](\d{2}))?/i);
  const ora = oraM ? ` ore ${+oraM[1]}${oraM[2] && oraM[2] !== "00" ? ":" + oraM[2] : ""}` : "";
  const chiM = note.match(/al\s+ledwall\s*:?\s*([\p{L}]+)/iu);
  const chi = chiM && nomi.some((n) => n.toLowerCase() === chiM[1].toLowerCase()) ? ` (${chiM[1]})` : "";
  const nome = String(e.name || "Evento").split(/\s+[–-]\s+/)[0].trim();
  const quando = e.end && e.end.slice(0, 10) > String(e.start).slice(0, 10)
    ? `${breveDi(String(e.start))} → ${breveDi(e.end)}`
    : `${gg[0].toUpperCase() + gg.slice(1)} ${d.getUTCDate()} ${mese[0].toUpperCase() + mese.slice(1, 3)}`;
  return `• ${quando}${ora ? "," + ora : ""}: ${nome}${chi}`;
}
function righeEventi(EV: Evento[] | undefined, T: Turni, anno: number, mo: number, da = ""): string[] {
  const mm = `${anno}-${String(mo + 1).padStart(2, "0")}`;
  return (EV || [])
    .filter((e) => e.start && e.start.slice(0, 7) <= mm && (e.end || e.start).slice(0, 7) >= mm && (e.end || e.start).slice(0, 10) >= da)
    .sort((a, b) => String(a.start).localeCompare(String(b.start)))
    .map((e) => rigaEvento(e, T, `${mm}-01`));
}
function eventiTra(EV: Evento[] | undefined, T: Turni, da: string, a: string): string[] {
  return (EV || [])
    .filter((e) => e.start && String(e.start).slice(0, 10) <= a && String(e.end || e.start).slice(0, 10) >= da)
    .sort((x, y) => String(x.start).localeCompare(String(y.start)))
    .map((e) => rigaEvento(e, T, da));
}

const nm = (n: string) => (n ? first(n) : "da definire");
function rigaDomenica(T: Turni, B: Blocco[], ds: string, R: Richiesta[] = []): string {
  const m = turno(T, ds, 0, B), s = turno(T, ds, 1, B);
  const r = R.find((x) => x.ds === ds && !x.offerta);
  if (r && r.slots.length === 2) return `• Domenica ${breveDi(ds)}: ⏳ in attesa di ${first(r.candidato)}`;
  const att = (sl: number, n: string) => r && r.slots.includes(sl) ? `⏳ ${first(r.candidato)}?` : nm(n);
  if (m === s && !r) return `• Domenica ${breveDi(ds)}: ${nm(m)}`;
  return `• Domenica ${breveDi(ds)}: ☀️ ${att(0, m)} · 🌙 ${att(1, s)}`;
}

// ---------- Messaggio mensile ----------
export function messaggio(T: Turni, off: number, B: Blocco[], EV?: Evento[]): string {
  const oggi = ROME();
  const d = new Date(Date.UTC(oggi.getFullYear(), oggi.getMonth() + off, 1, 12));
  const mo = d.getUTCMonth();
  const mese = d.toLocaleDateString("it-IT", { month: "long", timeZone: "UTC" });
  const righe: string[] = [];
  while (d.getUTCDay() !== 0) d.setUTCDate(d.getUTCDate() + 1);
  while (d.getUTCMonth() === mo) {
    const ds = d.toISOString().slice(0, 10);
    const m = turno(T, ds, 0, B), s = turno(T, ds, 1, B);
    if (!m && !s && T.start && ds < T.start) { d.setUTCDate(d.getUTCDate() + 7); continue; }
    righe.push(rigaDomenica(T, B, ds));
    d.setUTCDate(d.getUTCDate() + 7);
  }
  const anno = new Date(Date.UTC(oggi.getFullYear(), oggi.getMonth() + off, 1, 12)).getUTCFullYear();
  const ev = righeEventi(EV, T, anno, mo);
  const r = seme(`${d.getUTCFullYear()}-${mo}`);
  const pick = <X,>(L: X[], k: number) => L[Math.floor(r(k) * L.length)];
  const titoloEv = pick(["Eventi del mese:", `In più a ${mese}:`, "Da segnare anche:"], 5);
  const saluto = pick(["Buongiorno", "Buongiorno a tutti", "Ciao ragazzi", "Buondì", "Ciao a tutti", "Buongiorno ragazzi"], 1);
  const intro = pick([
    `ecco i turni di ${mese}`, `questi sono i turni di ${mese}`, `vi mando i turni di ${mese}`,
    `ecco come siamo messi a ${mese}`, `i turni di ${mese} sono questi`, `ecco le domeniche di ${mese}`,
  ], 2);
  const fine = pick([
    "Se non puoi, avvisa per tempo 🙏", "Se qualcuno non c'è, ditelo prima possibile 🙏", "Se avete impegni, avvisate per tempo 👍",
    "Chi non può, avvisi appena lo sa 🙏", "Se c'è qualche problema, scrivete qui 👍", "Se non ci siete, fatelo sapere per tempo 🙏",
  ], 3);
  const punto = pick([",", "!", ","], 4);
  return `${saluto}${punto} ${punto === "!" ? intro[0].toUpperCase() + intro.slice(1) : intro}:\n\n${righe.join("\n")}\n\n` + (ev.length ? `${titoloEv}\n${ev.join("\n")}\n\n` : "") + fine;
}

// ---------- !Turni: le prossime 4 domeniche (anche oltre il mese) ----------
export function prossimeDomeniche(n: number): string[] {
  const oggi = ROME();
  const d = new Date(oggi); d.setHours(12, 0, 0, 0);
  // la domenica di oggi conta solo fino alle 13
  if (d.getDay() === 0 && oggi.getHours() >= 13) d.setDate(d.getDate() + 1);
  while (d.getDay() !== 0) d.setDate(d.getDate() + 1);
  const L: string[] = [];
  for (let i = 0; i < n; i++, d.setDate(d.getDate() + 7)) L.push(iso(d));
  return L;
}
export function prossimeQuattro(T: Turni, B: Blocco[], EV?: Evento[], R: Richiesta[] = []): string {
  const oggi = ROME();
  const dom = prossimeDomeniche(4);
  const righe = dom.map((ds) => rigaDomenica(T, B, ds, R));
  const r = seme(`turni-${oggi.getTime()}-${Math.random()}`);
  const pick = <X,>(L: X[], k: number) => L[Math.floor(r(k) * L.length)];
  const ora = oggi.getHours();
  const saluto = pick(ora < 12 ? ["Buongiorno", "Ciao ragazzi", "Buongiorno a tutti"] : ora < 18 ? ["Ciao ragazzi", "Ciao a tutti", "Ciao"] : ["Ciao ragazzi", "Ciao a tutti", "Buonasera"], 1);
  const intro = pick(["ecco le prossime 4 domeniche", "questi sono i prossimi turni", "ecco come siamo messi nelle prossime domeniche", "ecco i prossimi 4 turni"], 2);
  const ev = eventiTra(EV, T, iso(oggi), dom[dom.length - 1]);
  return `${saluto}, ${intro}:\n\n${righe.join("\n")}` + (ev.length ? `\n\n${pick(["Eventi:", "In più:", "Da segnare anche:"], 5)}\n${ev.join("\n")}` : "");
}

// ---------- Lettura dei messaggi ----------
export const norm = (t: string) => String(t || "").normalize("NFD").replace(/[\u0300-\u036f]/g, "").replace(/[’`]/g, "'").toLowerCase();
export const ASSENZA = new RegExp([
  String.raw`\bnon\s+(ci\s+)?(sono|saro|posso|riesco|vengo|ce\s+la\s+faccio)\b(?!\s+problem)`, String.raw`\bassente\b`, String.raw`\bmanco\b`,
  String.raw`\bnu\s+(pot|sunt|sint|vin|ajung|reusesc|o\s+sa\s+(fiu|pot|vin|ajung)|voi\s+(fi|putea|veni)|am\s+cum|ma\s+pot)\b`, String.raw`\blipsesc\b`, String.raw`\babsent\b`,
].join("|"));
export const OFFERTA = new RegExp([
  String.raw`\b(posso|potrei)\s+(sostituir\w*|coprir\w*|venire|andare|farlo|esserci|prenderl\w*)`, String.raw`\bti\s+(sostituisco|copro)\b`,
  String.raw`\b(lo\s+|la\s+|li\s+)?(sostituisco|copro)\s+io\b`, String.raw`\b(vado|vengo|ci\s+sono|lo\s+faccio|faccio|ci\s+vado|lo\s+prendo)\s+io\b`,
  String.raw`\bio\s+(ci\s+sono|vado|vengo|posso|lo\s+faccio|sostituisco|copro)\b`,
  String.raw`\bpot\s+(eu|sa\s+(te|il|o|va)\s+inlocuiesc|sa\s+vin|sa\s+merg|veni|merge)\b`, String.raw`\b(te|il|o|va)\s+inlocuiesc\b`, String.raw`\binlocuiesc\s+eu\b`,
  String.raw`\b(vin|merg|fac|preiau|ma\s+ocup)\s+eu\b`, String.raw`\beu\s+(pot|vin|merg|fac|preiau|te\s+inlocuiesc)\b`,
].join("|"));
export const MATTINA = /mattin|diminea/, SERA = /\bsera\b|\bseara\b|stasera|diseara/;

const TASK_RE = /(?<![\p{L}])(dobbiamo|bisogna|c'e da|ce da|ci tocca|ricordatevi di|ricordiamoci di|da fare\s*:|aggiungi(?:\s+(?:un|il))?\s+task\s*:?|task\s*:|todo\s*:|ne trebuie sa|trebuie sa|trebuie|avem de|nu uitati sa|de facut\s*:)(?![\p{L}])\s*/u;
const TEMPO = /(?<![\p{L}])(di nuovo|nuovamente|ancora|anche|questa settimana|(la )?settimana prossima|(la )?prossima settimana|entro (il |la |lo )?[\p{L}\d]+|per (il |la )?[\p{L}\d]+ prossim[oa]|oggi|domani|stasera|(questo |sabato |domenica )?pomeriggio|(di |la )?mattina|(lunedì|lunedi|martedì|martedi|mercoledì|mercoledi|giovedì|giovedi|venerdì|venerdi|sabato|domenica)( prossim[oa])?|din nou|iar|și|săptămâna (asta|aceasta|viitoare)|saptamana (asta|aceasta|viitoare)|mâine|maine|azi|astăzi|astazi|sâmbătă|sambata|duminică|duminica|luni|marți|marti|miercuri|joi|vineri|(până|pana)( (la|în|in|pe))? [\p{L}\d]+|per (il |la )?\d{1,2})(?![\p{L}])/giu;
const GIORNI = [["domenica","duminica"],["lunedi","luni"],["martedi","marti"],["mercoledi","miercuri"],["giovedi","joi"],["venerdi","vineri"],["sabato","sambata"]];
function scadenzaDa(n: string): string | null {
  const oggi = ROME(); oggi.setHours(12, 0, 0, 0);
  const piu = (k: number) => { const x = new Date(oggi); x.setDate(x.getDate() + k); return iso(x); };
  const domenica = (sett: number) => piu(((7 - oggi.getDay()) % 7) + 7 * sett);
  if (/(?<![\p{L}])(oggi|azi|astazi|stasera|diseara)(?![\p{L}])/u.test(n)) return piu(0);
  if (/(?<![\p{L}])(domani|maine)(?![\p{L}])/u.test(n)) return piu(1);
  if (/(settimana prossima|prossima settimana|saptamana viitoare)/.test(n)) return domenica(1);
  const num = n.match(/(?<![\p{L}])(?:entro|per|il|pe|pana pe|pana la)\s+(?:il\s+)?([0-9]{1,2})(?![0-9])/u);
  if (num) { const g = +num[1]; const x = new Date(oggi); if (g < x.getDate()) x.setMonth(x.getMonth() + 1); x.setDate(g); return iso(x); }
  for (let i = 0; i < 7; i++) if (GIORNI[i].some((g) => new RegExp(`(?<![\\p{L}])${g}(?![\\p{L}])`, "u").test(n))) return piu((i - oggi.getDay() + 7) % 7);
  if (/(questa settimana|saptamana (asta|aceasta))/.test(n)) return domenica(oggi.getDay() === 0 ? 1 : 0);
  return null;
}
export function estraiTask(grezzo: string): { testo: string; scadenza: string | null } | null {
  let n = ""; const map: number[] = [];
  for (let i = 0; i < grezzo.length; i++) for (const ch of norm(grezzo[i])) { n += ch; map.push(i); }
  const m = TASK_RE.exec(n); if (!m) return null;
  if (/(?<![\p{L}])(non|nu)\s*$/u.test(n.slice(0, m.index))) return null;
  const s = m.index + m[0].length; if (s >= n.length) return null;
  let t = grezzo.slice(map[s]).split(/[.!?\n]/)[0];
  t = t.replace(TEMPO, " ").replace(/\s+/g, " ").replace(/^(sa|să|di|de|a)\s+/i, "").trim().replace(/[\s,;:\-]+$/, "");
  if (t.length < 3) return null;
  return { testo: (t[0].toUpperCase() + t.slice(1)).slice(0, 120), scadenza: scadenzaDa(n) };
}

export function trovaTurno(T: Turni, B: Blocco[], chi: string, testo: string): { ds: string; slots: number[] } | null {
  const t = testo.toLowerCase();
  const soloMattina = MATTINA.test(t) && !SERA.test(t), soloSera = SERA.test(t) && !MATTINA.test(t);
  const giorno = t.match(/\b([0-9]{1,2})\b/);
  const d = ROME(); d.setHours(12, 0, 0, 0);
  while (d.getDay() !== 0) d.setDate(d.getDate() + 1);
  for (let i = 0; i < 8; i++, d.setDate(d.getDate() + 7)) {
    const ds = iso(d);
    if (giorno && d.getDate() !== +giorno[1]) continue;
    const slots = [0, 1].filter((sl) => (!soloMattina || sl === 0) && (!soloSera || sl === 1) && stesso(turno(T, ds, sl, B), chi));
    if (slots.length) return { ds, slots };
  }
  return null;
}

// ---------- Capire la risposta a "puoi esserci?" ----------
// Ritorna per ogni fascia (0 mattina, 1 sera) true = c'è, false = non c'è, null = non detto; oppure "incerto" / null (nessuna risposta riconosciuta).
export type Esito = Record<number, boolean | null> | "incerto" | null;
const INCERTO = /\b(non\s+so|non\s+lo\s+so|non\s+sono\s+sicur\w*|nu\s+stiu|nu\s+sunt\s+sigur\w*|forse|magari|poate|vediamo|vedo|ti\s+faccio\s+sapere|ti\s+dico|vi\s+dico|ti\s+so\s+dire|te\s+anunt|va\s+anunt|iti\s+spun|va\s+spun|dipende|probabil\w*|spero|sper)\b/;
const NO = /\b(no|non|nu|nope|purtroppo|impossibil\w*|niente|nah|nemmeno|neanche|nici)\b/;
const SI = /\b(si|ok|okay|okey|va\s+bene|certo|certamente|sicuro|sicuramente|posso|ci\s+sono|ci\s+saro|vengo|vado|confermo|perfetto|presente|sigur|bine|pot|vin|merg|ajung|accept|yes|volentieri|contaci)\b|^\s*da\b/;
const SLOT_RE = /(mattin\w*|diminea\w*|\bsera\b|\bseara\b|stasera|diseara|pomeriggio)/g;
function polarita(s: string): boolean | "incerto" | null {
  // prima i dubbi che contengono "non"/"nu"
  if (/\b(non\s+so|non\s+lo\s+so|non\s+sono\s+sicur\w*|nu\s+stiu|nu\s+sunt\s+sigur\w*)\b/.test(s)) return "incerto";
  if (NO.test(s)) return false; // anche "forse no"
  if (INCERTO.test(s)) return "incerto";
  if (SI.test(s)) return true;
  return null;
}
export function capisciRisposta(grezzo: string): Esito {
  let n = " " + norm(grezzo).replace(/[👍✅👌💪🙌🤝]/gu, " ok ") + " ";
  n = n.replace(/\b(nessun\s+problema|no\s+problem\w*|non\s+c'?e\s+problema|nicio\s+problema|niciun\s+problema|tranquill\w*|fara\s+probleme)\b/g, " ok ");
  n = n.replace(/\bpomeriggio\b/g, "sera");
  const slotDi = (w: string) => (/mattin|diminea/.test(w) ? 0 : 1);
  // "solo la mattina" / "doar seara"
  const solo = n.match(/\b(solo|soltanto|doar|unicamente)\s+(?:la\s+|di\s+|alla\s+|de\s+)?(mattin\w*|diminea\w*|sera|seara)\b/);
  if (solo && !/\bnon\s+(solo|soltanto)\b/.test(n)) {
    const sl = slotDi(solo[2]);
    const pol = polarita(n.slice(0, solo.index));
    if (pol === false) return sl === 0 ? { 0: false, 1: true } : { 0: true, 1: false }; // "non posso solo la mattina" è raro: lo leggiamo come "tutto tranne"
    return sl === 0 ? { 0: true, 1: false } : { 0: false, 1: true };
  }
  // "tranne la sera" / "in afara de seara"
  const tranne = n.match(/\b(tranne|eccetto|salvo|in\s+afara\s+de)\s+(?:la\s+|di\s+|de\s+)?(mattin\w*|diminea\w*|sera|seara)\b/);
  if (tranne) return slotDi(tranne[2]) === 0 ? { 0: false, 1: true } : { 0: true, 1: false };

  const clausole = n.split(/[,.;:!?\n]+|\b(?:ma|pero|però|invece|dar|insa|doar\s+ca|solo\s+che|anche\s+se|e\s+poi)\b/).map((x) => x.trim()).filter(Boolean);
  let base: boolean | null = null, dubbio = false;
  const fascia: Record<number, boolean | null> = { 0: null, 1: null };
  const fasciaDubbia: Record<number, boolean> = { 0: false, 1: false };
  for (const c of clausole) {
    const pezzi: { slot: number | null; t: string }[] = [];
    let last = 0, cur: number | null = null;
    for (const m of c.matchAll(SLOT_RE)) { pezzi.push({ slot: cur, t: c.slice(last, m.index) }); cur = slotDi(m[0]); last = m.index!; }
    pezzi.push({ slot: cur, t: c.slice(last) });
    const conSlot = pezzi.some((p) => p.slot !== null);
    let ered: boolean | "incerto" | null = null;
    for (const p of pezzi) {
      const pol = polarita(p.t);
      if (p.slot === null) {
        if (!conSlot) { if (pol === "incerto") dubbio = true; else if (pol !== null) base = pol; }
        if (pol !== null) ered = pol;
        continue;
      }
      const v = pol ?? ered;
      if (v === "incerto") fasciaDubbia[p.slot] = true;
      else if (v !== null) fascia[p.slot] = v;
      if (pol !== null) ered = pol;
    }
  }
  const val = (sl: number): boolean | null | "incerto" => fascia[sl] ?? (fasciaDubbia[sl] ? "incerto" : base);
  const v0 = val(0), v1 = val(1);
  if (v0 === null && v1 === null) return dubbio ? "incerto" : null;
  if (dubbio && base === null && (v0 === null || v1 === null)) return "incerto";
  // una fascia "forse" accanto a una certa: la fascia in dubbio la considero scoperta
  if (v0 === "incerto" && v1 === "incerto") return "incerto";
  const ok = (v: boolean | null | "incerto", altro: boolean | null | "incerto") => v === "incerto" ? (altro === true ? false : null) : v;
  const r0 = ok(v0, v1), r1 = ok(v1, v0);
  if (r0 === null && r1 === null) return "incerto";
  return { 0: r0, 1: r1 };
}

// ---------- Sostituzioni con conferma ----------
// Prossimo da chiedere per (ds, slot), saltando chi è assente o ha già detto di no. Il jolly solo se non c'è nessun altro.
export function prossimoCandidato(T: Turni, B: Blocco[], ds: string, slot: number, esclusi: string[]): string {
  const tmp: Turni = { ...T, override: { ...T.override }, assenze: { ...(T.assenze || {}), [ds]: [...((T.assenze || {})[ds] || []), ...esclusi] } };
  delete tmp.override[`${ds}:${slot}`]; delete tmp.override[ds];
  const n = turno(tmp, ds, slot, B);
  return n && !esclusi.some((e) => stesso(e, n)) ? n : "";
}

export type Azione = { testo: string; cita?: string; perRichiesta?: string };
export type Contesto = { T: Turni; B: Blocco[]; R: Richiesta[]; log: string[]; uscita: Azione[]; cambiato: boolean };

const quandoDi = (r: { ds: string; slots: number[] }) => r.slots.length === 2 ? `domenica ${breveDi(r.ds)}` : `domenica ${breveDi(r.ds)} ${r.slots[0] === 0 ? "mattina" : "sera"}`;
const chiave = (r: Richiesta) => `${r.ds}|${r.slots.join(",")}|${r.assente}`;
const maiu = (s: string) => s[0].toUpperCase() + s.slice(1);

function rnd(k: string) { const r = seme(`${k}-${Date.now()}-${Math.random()}`); return <X,>(L: X[], i: number) => L[Math.floor(r(i) * L.length)]; }

function domanda(T: Turni, r: Richiesta, cand: string, k: string): string {
  const pk = rnd(k);
  const q = quandoDi(r);
  if (stesso(cand, T.jolly)) return pk([`${first(cand)}, ${q} non c'è nessun altro libero, ci pensi tu?`, `${first(cand)}, per ${q} sono tutti occupati, puoi esserci tu?`], 7);
  return pk([`${first(cand)}, ${q} puoi esserci tu?`, `${first(cand)}, riesci a esserci ${q}?`, `${first(cand)}, ${q} ci sei tu?`, `${first(cand)}, puoi coprire ${q}?`], 7);
}

// Mette nel gestionale: S copre le fasce "slots" di r al posto di r.assente. Ritorna la domenica dello scambio, se c'è.
function applica(c: Contesto, r: Richiesta, S: string, slots: number[], ancoraAperte: number[]): string {
  const { T, B } = c;
  T.override = T.override || {}; T.assenze = T.assenze || {};
  let scambio = "";
  if (r.slots.length === 2) {
    T.assenze[r.ds] = [...new Set([...(T.assenze[r.ds] || []).filter((n) => !stesso(n, S)), r.assente])];
    delete T.override[r.ds];
  }
  for (const sl of slots) T.override[`${r.ds}:${sl}`] = S;
  for (const sl of ancoraAperte) T.override[`${r.ds}:${sl}`] = "";
  if (r.slots.length === 2 && slots.length === 2) {
    delete T.override[`${r.ds}:0`]; delete T.override[`${r.ds}:1`];
    T.override[r.ds] = S;
    // scambio: il prossimo turno intero del sostituto passa a chi era assente (solo tra le persone della rotazione)
    if ((T.persone || []).some((n) => stesso(n, S)) && !stesso(S, T.jolly)) {
      const d = new Date(r.ds + "T12:00:00Z");
      for (let i = 0; i < 8; i++) {
        d.setUTCDate(d.getUTCDate() + 7);
        const x = d.toISOString().slice(0, 10);
        if ([0, 1].every((sl) => stesso(turno(T, x, sl, B), S))) {
          if (!bloccato(T, B, r.assente, x)) { T.override[x] = r.assente; delete T.override[`${x}:0`]; delete T.override[`${x}:1`]; scambio = x; }
          break;
        }
      }
    }
  }
  c.cambiato = true;
  return scambio;
}

// Nessuno ha detto sì: la fascia resta "da definire" nel gestionale
function chiudiSenzaNessuno(c: Contesto, r: Richiesta) {
  const { T } = c;
  T.override = T.override || {}; T.assenze = T.assenze || {};
  if (r.slots.length === 2) { T.assenze[r.ds] = [...new Set([...(T.assenze[r.ds] || []), r.assente])]; delete T.override[r.ds]; }
  for (const sl of r.slots) T.override[`${r.ds}:${sl}`] = "";
  c.cambiato = true;
  c.log.push(`Turni: ${first(r.assente)} non c'è ${quandoDi(r)}, nessuno ha confermato: da definire`);
}

// Chiede al prossimo; se non c'è nessuno chiude la richiesta. prefisso = frase prima della domanda.
function chiediAlProssimo(c: Contesto, r: Richiesta, prefisso: string, cita?: string) {
  const cand = prossimoCandidato(c.T, c.B, r.ds, r.slots[0], [r.assente, ...r.provati]);
  c.R.splice(c.R.indexOf(r), 1);
  if (!cand) {
    chiudiSenzaNessuno(c, r);
    const pk = rnd("nessuno");
    c.uscita.push({ testo: `${prefisso}${prefisso ? " " : ""}` + pk([`Per ${quandoDi(r)} al momento non c'è nessuno, per ora resta da definire.`, `Per ${quandoDi(r)} non ho trovato nessuno libero, per ora resta da definire.`], 1), cita });
    return;
  }
  r.candidato = cand; r.msgId = undefined; r.creata = Date.now();
  c.R.push(r);
  c.log.push(`Turni: ${first(r.assente)} non c'è ${quandoDi(r)}, chiesto a ${first(cand)} (in attesa di risposta)`);
  c.uscita.push({ testo: `${prefisso}${prefisso ? " " : ""}${domanda(c.T, r, cand, "dom")}`, cita, perRichiesta: chiave(r) });
}

export function chiaveRichiesta(r: Richiesta) { return chiave(r); }

// Pulisce le richieste vecchie (domenica passata)
export function pulisci(R: Richiesta[]): Richiesta[] {
  const oggi = iso(ROME());
  return R.filter((r) => r.ds >= oggi);
}

// Messaggio di chi era stato chiesto: ritorna true se è stato trattato come risposta.
export function rispostaCandidato(c: Contesto, chi: string, grezzo: string, citatoId?: string, citatoTesto?: string): boolean {
  const mie = c.R.filter((r) => stesso(r.candidato, chi));
  if (!mie.length) return false;
  const testo = norm(grezzo);
  const citaBot = (r: Richiesta) => (citatoId && r.msgId === citatoId) || (!!citatoTesto && norm(citatoTesto).includes(norm(first(chi))) && /esserci|ci sei|coprire|ci pensi/.test(norm(citatoTesto)));
  let r = mie.find(citaBot);
  const num = testo.match(/\b([0-9]{1,2})\b/);
  if (!r) {
    if (num) r = mie.find((x) => +x.ds.slice(8) === +num[1]);
    else r = mie.sort((a, b) => b.creata - a.creata)[0];
  }
  if (!r) return false;
  // una data diversa da quella chiesta = sta parlando d'altro
  if (num && +r.ds.slice(8) !== +num[1] && !citaBot(r)) return false;
  // senza citare la domanda: niente domande ("si comincia alle 9?"), niente messaggi lunghi, niente risposte dopo 7 giorni
  if (!citaBot(r) && (/\?\s*$/.test(grezzo.trim()) || testo.split(/\s+/).length > 25 || Date.now() - r.creata > 7 * 864e5)) return false;
  const e = capisciRisposta(grezzo);
  if (e === null) return false;
  if (e === "incerto") { c.log.push(`Turni: ${first(chi)} non è ancora sicuro per ${quandoDi(r)}`); return true; } // aspetto senza rispondere
  const si = r.slots.filter((sl) => e[sl] === true);
  const no = r.slots.filter((sl) => e[sl] !== true);
  // se ha detto qualcosa solo su una fascia diversa da quella chiesta, la risposta non è chiara: aspetto
  if (r.slots.every((sl) => e[sl] === null)) return false;
  const pk = rnd("risp");
  if (!no.length) {
    c.R.splice(c.R.indexOf(r), 1);
    const sc = applica(c, r, chi, si, []);
    c.log.push(`Turni: ${first(r.assente)} non c'è ${quandoDi(r)}, ${first(chi)} ha confermato e lo sostituisce` + (sc ? `; scambio: domenica ${breveDi(sc)} va ${first(r.assente)} al posto di ${first(chi)}` : ""));
    c.uscita.push({
      testo: pk(["Perfetto", "Grande", "Ottimo", "Grazie"], 1) + ` ${first(chi)} 👍 ` + pk([`${maiu(quandoDi(r))} vai tu`, `Allora ${quandoDi(r)} ci sei tu`, `${maiu(quandoDi(r))} tocca a te`], 2)
        + (sc ? pk([`, e domenica ${breveDi(sc)} va ${first(r.assente)} al posto tuo.`, `. In cambio domenica ${breveDi(sc)} fa ${first(r.assente)} il tuo turno.`, `, e il ${breveDi(sc)} ${first(r.assente)} fa il tuo turno.`], 3) : "."),
      cita: undefined,
    });
    return true;
  }
  if (!si.length) {
    r.provati.push(chi);
    c.log.push(`Turni: ${first(chi)} non può ${quandoDi(r)}`);
    chiediAlProssimo(c, r, pk([`Ok ${first(chi)}, nessun problema.`, `Va bene ${first(chi)}, grazie lo stesso.`, `Ok ${first(chi)}, tranquillo.`], 1));
    return true;
  }
  // risposta a metà: copre una fascia, per l'altra chiedo al prossimo
  c.R.splice(c.R.indexOf(r), 1);
  applica(c, r, chi, si, no);
  c.log.push(`Turni: ${first(r.assente)} non c'è ${quandoDi(r)}, ${first(chi)} copre solo la ${si[0] === 0 ? "mattina" : "sera"}`);
  const resto: Richiesta = { ...r, slots: no, provati: [...r.provati, chi], creata: Date.now() };
  c.R.push(resto);
  chiediAlProssimo(c, resto, pk([`Ok ${first(chi)}, allora la ${si[0] === 0 ? "mattina" : "sera"} vai tu 👍`, `Va bene ${first(chi)}, tu fai la ${si[0] === 0 ? "mattina" : "sera"} 👍`], 1));
  return true;
}

// "Non ci sono": non cambio ancora il gestionale, chiedo prima al prossimo della lista.
export function nuovaAssenza(c: Contesto, chi: string, grezzo: string, msgId?: string): { ds: string; slots: number[] } | null {
  const f = trovaTurno(c.T, c.B, chi, norm(grezzo));
  if (!f) return null;
  if (c.R.some((r) => r.ds === f.ds && stesso(r.assente, chi))) return f; // già in corso
  const pk = rnd("ass");
  const r: Richiesta = { ds: f.ds, slots: f.slots, assente: chi, candidato: "", provati: [], creata: Date.now() };
  c.R.push(r);
  // nel gestionale il turno risulta subito scoperto; il nome arriva quando qualcuno conferma
  const T = c.T; T.override = T.override || {}; T.assenze = T.assenze || {};
  if (f.slots.length === 2) {
    T.assenze[f.ds] = [...new Set([...(T.assenze[f.ds] || []), chi])];
    T.override[f.ds] = ""; delete T.override[`${f.ds}:0`]; delete T.override[`${f.ds}:1`];
  } else T.override[`${f.ds}:${f.slots[0]}`] = "";
  c.cambiato = true;
  chiediAlProssimo(c, r, pk([`Ricevuto ${first(chi)} 👍`, `Ok ${first(chi)}, ricevuto.`, `Va bene ${first(chi)} 👍`, `Ok ${first(chi)} 👍`], 1), msgId);
  return f;
}

// Qualcuno si offre mentre c'è una richiesta aperta: prende lui il turno (con scambio). Ritorna false se non c'è una richiesta adatta.
export function offertaSuRichiesta(c: Contesto, chi: string, grezzo: string, citatoNome?: string): boolean {
  const testo = norm(grezzo);
  const num = testo.match(/\b([0-9]{1,2})\b/);
  const aperte = c.R.filter((r) => !stesso(r.assente, chi));
  const r = (num && aperte.find((x) => +x.ds.slice(8) === +num[1])) || (citatoNome && aperte.find((x) => stesso(x.assente, citatoNome) || stesso(x.candidato, citatoNome))) || (!num ? aperte.sort((a, b) => a.ds.localeCompare(b.ds))[0] : undefined);
  if (!r) return false;
  const voglio = MATTINA.test(testo) && !SERA.test(testo) ? [0] : SERA.test(testo) && !MATTINA.test(testo) ? [1] : r.slots;
  const si = r.slots.filter((sl) => voglio.includes(sl));
  if (!si.length) return false;
  const no = r.slots.filter((sl) => !si.includes(sl));
  c.R.splice(c.R.indexOf(r), 1);
  const sc = applica(c, { ...r, offerta: true }, chi, si, no);
  c.log.push(`Turni: ${first(chi)} si offre per ${quandoDi({ ds: r.ds, slots: si })} al posto di ${first(r.assente)}` + (sc ? `; scambio: domenica ${breveDi(sc)} va ${first(r.assente)} al posto di ${first(chi)}` : ""));
  const pk = rnd("off");
  let t = pk(["Grazie", "Perfetto, grazie", "Grande"], 1) + ` ${first(chi)} 👍 ${maiu(quandoDi({ ds: r.ds, slots: si }))} vai tu` + (sc ? `, e domenica ${breveDi(sc)} va ${first(r.assente)} al posto tuo.` : ".");
  if (!stesso(r.candidato, chi)) t += ` ${first(r.candidato)}, allora non serve 🙂`;
  c.uscita.push({ testo: t });
  if (no.length) {
    const resto: Richiesta = { ...r, slots: no, provati: [...r.provati, chi], offerta: undefined, creata: Date.now() };
    c.R.push(resto);
    chiediAlProssimo(c, resto, "");
  }
  return true;
}
