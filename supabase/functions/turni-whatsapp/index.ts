// Invia ogni 1° del mese i turni della domenica nel gruppo WhatsApp del team (via Green API).
// Chiamata da pg_cron. Parametri (query string):
//   ?azione=anteprima  -> restituisce il testo senza inviarlo
//   ?azione=gruppi     -> elenca i gruppi WhatsApp del numero collegato (per trovare il chatId)
//   ?azione=prova      -> invia il messaggio nella chat con se stesso del numero collegato
//   ?azione=configura  -> imposta su Green API il webhook dei messaggi in arrivo verso questa funzione
//   POST con typeWebhook (webhook Green API): "!Turni" -> manda i turni che restano nel mese; legge italiano e rumeno; "dobbiamo/bisogna/trebuie să…" -> task nel gestionale; se nel gruppo qualcuno scrive "non ci sono", lo sostituisce col prossimo della lista (il jolly solo se nessun altro può)
//   ?mese=1            -> mese prossimo invece del mese corrente
//   ?azione=auto       -> (cron ogni 10 min il lunedì mattina) invia il lunedì dopo l'ultima domenica del mese i turni del mese nuovo, a un orario variabile 8:00-11:30
// Configurazione nella tabella public.config_privata (leggibile solo con service role):
//   GREEN_URL, GREEN_ID, GREEN_TOKEN, GREEN_CHAT (es. 1203...@g.us), TURNI_SECRET,
//   TELEFONI (JSON {"39333...": "Nome"}) per riconoscere chi scrive nel gruppo.
// NB: la logica dei turni copia turno()/bloccato() di index.html: se cambia lì, aggiornarla anche qui.
import { createClient } from "npm:@supabase/supabase-js@2";

type Turni = { start: string; persone: string[]; jolly: string; slot: string[]; override: Record<string, string>; assenze?: Record<string, string[]> };

const first = (n: string) => String(n || "").trim().split(/\s+/)[0];

type Blocco = { nome: string; dal: string; al: string };
// Blocchi = tabella blocchi + assenze dette nel gruppo (turni.assenze), come tuttiBlocchi() del sito.
function tuttiBlocchi(T: Turni, B: Blocco[]): Blocco[] {
  const wa = Object.entries(T.assenze || {}).flatMap(([ds, L]) => (L || []).map((nome) => ({ nome, dal: ds, al: ds })));
  return [...B, ...wa];
}
function bloccato(T: Turni, B: Blocco[], n: string, ds: string): boolean {
  if (!n) return false;
  const f = first(n).toLowerCase();
  return tuttiBlocchi(T, B).some((b) => first(b.nome).toLowerCase() === f && b.dal <= ds && ds <= b.al);
}
// Copia di turno() del sito: se chi tocca è bloccato va il prossimo libero della lista, il jolly solo se nessuno è libero.
function turno(T: Turni, ds: string, slot: number, B: Blocco[] = []): string {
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

// Numeri pseudo-casuali ripetibili a partire da una stringa (stesso giorno/mese → stessi valori).
function seme(str: string) {
  return (k: number) => {
    let h = 2166136261;
    for (const c of `${str}#${k}`) h = Math.imul(h ^ c.charCodeAt(0), 16777619);
    h ^= h >>> 16; h = Math.imul(h, 0x85ebca6b); h ^= h >>> 13; h = Math.imul(h, 0xc2b2ae35); h ^= h >>> 16;
    return ((h >>> 0) % 10000) / 10000;
  };
}

type Evento = { name?: string; start?: string; end?: string; notes?: string; place?: string };
// Eventi del gestionale che cadono in un mese (da `da` in poi), come righe per il messaggio: "• Sabato 12 Dic, ore 17: 🎄 Concerto di Natale (Edo)".
function righeEventi(EV: Evento[] | undefined, T: Turni, anno: number, mo: number, da = ""): string[] {
  const nomi = [...(T.persone || []), T.jolly].filter(Boolean).map((n) => first(n));
  const mm = `${anno}-${String(mo + 1).padStart(2, "0")}`;
  return (EV || [])
    .filter((e) => e.start && e.start.slice(0, 7) <= mm && (e.end || e.start).slice(0, 7) >= mm && (e.end || e.start).slice(0, 10) >= da)
    .sort((a, b) => String(a.start).localeCompare(String(b.start)))
    .map((e) => {
      const ds = String(e.start).slice(0, 10) < `${mm}-01` ? `${mm}-01` : String(e.start).slice(0, 10);
      const d = new Date(ds + "T12:00Z");
      const gg = d.toLocaleDateString("it-IT", { weekday: "long", timeZone: "UTC" });
      const mese = d.toLocaleDateString("it-IT", { month: "long", timeZone: "UTC" });
      const note = String(e.notes || "");
      const oraM = String(e.start).match(/T(\d{2}):(\d{2})/) || note.match(/\bore\s+(\d{1,2})(?:[:.](\d{2}))?/i);
      const ora = oraM ? ` ore ${+oraM[1]}${oraM[2] && oraM[2] !== "00" ? ":" + oraM[2] : ""}` : "";
      const chiM = note.match(/al\s+ledwall\s*:?\s*([\p{L}]+)/iu);
      const chi = chiM && nomi.some((n) => n.toLowerCase() === chiM[1].toLowerCase()) ? ` (${chiM[1]})` : "";
      const nome = String(e.name || "Evento").split(/\s+[–-]\s+/)[0].trim();
      const br = (x: string) => { const y = new Date(x.slice(0, 10) + "T12:00Z"); const m = y.toLocaleDateString("it-IT", { month: "long", timeZone: "UTC" }); return `${y.getUTCDate()} ${m[0].toUpperCase() + m.slice(1, 3)}`; };
      const quando = e.end && e.end.slice(0, 10) > String(e.start).slice(0, 10)
        ? `${br(String(e.start))} → ${br(e.end)}`
        : `${gg[0].toUpperCase() + gg.slice(1)} ${d.getUTCDate()} ${mese[0].toUpperCase() + mese.slice(1, 3)}`;
      return `• ${quando}${ora ? "," + ora : ""}: ${nome}${chi}`;
    });
}

function messaggio(T: Turni, off: number, B: Blocco[], EV?: Evento[]): string {
  const oggi = new Date(new Date().toLocaleString("en-US", { timeZone: "Europe/Rome" }));
  const d = new Date(Date.UTC(oggi.getFullYear(), oggi.getMonth() + off, 1, 12));
  const mo = d.getUTCMonth();
  const mese = d.toLocaleDateString("it-IT", { month: "long", timeZone: "UTC" });
  const breve = mese.slice(0, 1).toUpperCase() + mese.slice(1, 3);
  const nm = (n: string) => (n ? first(n) : "da definire");
  const righe: string[] = [];
  while (d.getUTCDay() !== 0) d.setUTCDate(d.getUTCDate() + 1);
  while (d.getUTCMonth() === mo) {
    const ds = d.toISOString().slice(0, 10);
    const m = turno(T, ds, 0, B), s = turno(T, ds, 1, B);
    if (!m && !s && T.start && ds < T.start) { d.setUTCDate(d.getUTCDate() + 7); continue; }
    righe.push(`• Domenica ${d.getUTCDate()} ${breve}: ` + (m === s ? nm(m) : `☀️ ${nm(m)} · 🌙 ${nm(s)}`));
    d.setUTCDate(d.getUTCDate() + 7);
  }
  // Testo un po' diverso ogni mese (scelta di Beniamin: non deve sembrare un bot). Il seme dipende dal mese, così l'anteprima coincide con l'invio.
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

// Comando "!Turni": le domeniche che restano nel mese (da oggi); se non ne resta nessuna, il mese dopo.
function rimanenti(T: Turni, B: Blocco[], EV?: Evento[]): string {
  const oggi = new Date(new Date().toLocaleString("en-US", { timeZone: "Europe/Rome" }));
  const giorno = (k: number) => new Date(Date.UTC(oggi.getFullYear(), oggi.getMonth(), oggi.getDate() + k, 12));
  let d = giorno(0);
  while (d.getUTCDay() !== 0) d = new Date(d.getTime() + 864e5);
  const fineMese = d.getUTCMonth() !== oggi.getMonth();
  const mo = d.getUTCMonth();
  const mese = d.toLocaleDateString("it-IT", { month: "long", timeZone: "UTC" });
  const breve = mese.slice(0, 1).toUpperCase() + mese.slice(1, 3);
  const nm = (n: string) => (n ? first(n) : "da definire");
  const righe: string[] = [];
  while (d.getUTCMonth() === mo) {
    const ds = d.toISOString().slice(0, 10);
    const m = turno(T, ds, 0, B), s = turno(T, ds, 1, B);
    righe.push(`• Domenica ${d.getUTCDate()} ${breve}: ` + (m === s ? nm(m) : `☀️ ${nm(m)} · 🌙 ${nm(s)}`));
    d.setUTCDate(d.getUTCDate() + 7);
  }
  const r = seme(`turni-${Date.now()}`);
  const pick = <X,>(L: X[], k: number) => L[Math.floor(r(k) * L.length)];
  const ora = oggi.getHours();
  const saluto = pick(ora < 12 ? ["Buongiorno", "Ciao ragazzi", "Buongiorno a tutti"] : ora < 18 ? ["Ciao ragazzi", "Ciao a tutti", "Ciao"] : ["Ciao ragazzi", "Ciao a tutti", "Buonasera"], 1);
  const intro = fineMese
    ? pick([`ecco i turni di ${mese}`, `questi sono i turni di ${mese}`], 2)
    : righe.length === 1 ? pick([`a ${mese} resta solo questa domenica`, `ecco l'ultimo turno di ${mese}`], 2)
    : pick([`ecco i turni che restano a ${mese}`, `questi sono i prossimi turni di ${mese}`, `ecco come siamo messi per il resto di ${mese}`], 2);
  const da = `${oggi.getFullYear()}-${String(oggi.getMonth() + 1).padStart(2, "0")}-${String(oggi.getDate()).padStart(2, "0")}`;
  const ev = righeEventi(EV, T, giorno(0).getUTCFullYear() + (fineMese && mo === 0 ? 1 : 0), mo, da);
  return `${saluto}, ${intro}:\n\n${righe.join("\n")}` + (ev.length ? `\n\n${pick(["Eventi:", `In più a ${mese}:`, "Da segnare anche:"], 5)}\n${ev.join("\n")}` : "");
}

const ROME = () => new Date(new Date().toLocaleString("en-US", { timeZone: "Europe/Rome" }));
const iso = (d: Date) => `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, "0")}-${String(d.getDate()).padStart(2, "0")}`;
const breveDi = (ds: string) => {
  const d = new Date(ds + "T12:00Z");
  const m = d.toLocaleDateString("it-IT", { month: "long", timeZone: "UTC" });
  return `${d.getUTCDate()} ${m[0].toUpperCase()}${m.slice(1, 3)}`;
};
// Testo normalizzato: minuscolo e senza accenti/diacritici (così "sarò", "nu reușesc", "înlocuiesc" diventano "saro", "nu reusesc", "inlocuiesc").
const norm = (t: string) => String(t || "").normalize("NFD").replace(/[\u0300-\u036f]/g, "").replace(/[’`]/g, "'").toLowerCase();
// "Non ci sono" in italiano e in rumeno (testo già normalizzato).
const ASSENZA = new RegExp([
  String.raw`\bnon\s+(ci\s+)?(sono|saro|posso|riesco|vengo|ce\s+la\s+faccio)\b(?!\s+problem)`, String.raw`\bassente\b`, String.raw`\bmanco\b`,
  String.raw`\bnu\s+(pot|sunt|sint|vin|ajung|reusesc|o\s+sa\s+(fiu|pot|vin|ajung)|voi\s+(fi|putea|veni)|am\s+cum|ma\s+pot)\b`, String.raw`\blipsesc\b`, String.raw`\babsent\b`,
].join("|"));
// "Posso sostituirti io" e simili, in italiano e in rumeno.
const OFFERTA = new RegExp([
  String.raw`\b(posso|potrei)\s+(sostituir\w*|coprir\w*|venire|andare|farlo|esserci|prenderl\w*)`, String.raw`\bti\s+(sostituisco|copro)\b`,
  String.raw`\b(lo\s+|la\s+|li\s+)?(sostituisco|copro)\s+io\b`, String.raw`\b(vado|vengo|ci\s+sono|lo\s+faccio|faccio|ci\s+vado|lo\s+prendo)\s+io\b`,
  String.raw`\bio\s+(ci\s+sono|vado|vengo|posso|lo\s+faccio|sostituisco|copro)\b`,
  String.raw`\bpot\s+(eu|sa\s+(te|il|o|va)\s+inlocuiesc|sa\s+vin|sa\s+merg|veni|merge)\b`, String.raw`\b(te|il|o|va)\s+inlocuiesc\b`, String.raw`\binlocuiesc\s+eu\b`,
  String.raw`\b(vin|merg|fac|preiau|ma\s+ocup)\s+eu\b`, String.raw`\beu\s+(pot|vin|merg|fac|preiau|te\s+inlocuiesc)\b`,
].join("|"));
const MATTINA = /mattin|diminea/, SERA = /\bsera\b|\bseara\b|stasera|diseara/;

// Cose da fare scritte nel gruppo ("dobbiamo montare lo stage", "trebuie să montăm scena") -> task nel gestionale.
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
function estraiTask(grezzo: string): { testo: string; scadenza: string | null } | null {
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

// Cerca la domenica (oggi o futura, entro 8 settimane) in cui `chi` ha un turno e che corrisponde al testo.
function trovaTurno(T: Turni, B: Blocco[], chi: string, testo: string): { ds: string; slots: number[] } | null {
  const t = testo.toLowerCase();
  const soloMattina = MATTINA.test(t) && !SERA.test(t), soloSera = SERA.test(t) && !MATTINA.test(t);
  const giorno = t.match(/\b([0-9]{1,2})\b/);
  const d = ROME(); d.setHours(12, 0, 0, 0);
  while (d.getDay() !== 0) d.setDate(d.getDate() + 1);
  for (let i = 0; i < 8; i++, d.setDate(d.getDate() + 7)) {
    const ds = iso(d);
    if (giorno && d.getDate() !== +giorno[1]) continue;
    const slots = [0, 1].filter((sl) => (!soloMattina || sl === 0) && (!soloSera || sl === 1) && first(turno(T, ds, sl, B)).toLowerCase() === first(chi).toLowerCase());
    if (slots.length) return { ds, slots };
  }
  return null;
}

// Firma in cima ai messaggi del sistema: tolta su richiesta di Beniamin (ora il bot ha un numero suo).
const FIRMA = "";

const json = (b: unknown, status = 200) =>
  new Response(JSON.stringify(b, null, 2), { status, headers: { "content-type": "application/json; charset=utf-8" } });

Deno.serve(async (req) => {
  const sb = createClient(Deno.env.get("SUPABASE_URL")!, Deno.env.get("SUPABASE_SERVICE_ROLE_KEY")!);
  const caricaBlocchi = async (): Promise<Blocco[]> => {
    const da = new Date(Date.now() - 60 * 864e5).toISOString().slice(0, 10);
    const { data } = await sb.from("blocchi").select("nome,dal,al").gte("al", da);
    return (data || []) as Blocco[];
  };
  const { data: rows } = await sb.from("config_privata").select("chiave,valore");
  const env: Record<string, string> = Object.fromEntries((rows || []).map((r: { chiave: string; valore: string }) => [r.chiave, r.valore]));
  const auth = req.headers.get("x-turni-secret") || (req.headers.get("authorization") || "").replace(/^Bearer\s+/i, "");
  if (!env.TURNI_SECRET || auth !== env.TURNI_SECRET) return json({ errore: "non autorizzato" }, 401);
  const url = new URL(req.url);
  const azione = url.searchParams.get("azione") || "invia";
  const green = `${env.GREEN_URL || "https://api.green-api.com"}/waInstance${env.GREEN_ID}`;
  const invia = async (chatId: string, message: string, quotedMessageId?: string) => {
    const r = await fetch(`${green}/sendMessage/${env.GREEN_TOKEN}`, {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({ chatId, message: FIRMA + message, ...(quotedMessageId ? { quotedMessageId } : {}) }),
    });
    return { ok: r.ok, risposta: await r.json().catch(() => ({})) };
  };

  if (azione === "configura") {
    const r = await fetch(`${green}/setSettings/${env.GREEN_TOKEN}`, {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({
        webhookUrl: `${Deno.env.get("SUPABASE_URL")}/functions/v1/turni-whatsapp?azione=webhook`,
        webhookUrlToken: env.TURNI_SECRET,
        incomingWebhook: "yes", outgoingWebhook: "no", outgoingMessageWebhook: "no", outgoingAPIMessageWebhook: "no",
        stateWebhook: "no", deviceWebhook: "no", pollMessageWebhook: "no", incomingCallWebhook: "no",
      }),
    });
    return json(await r.json().catch(() => ({ status: r.status })));
  }

  if (azione === "webhook") {
    // Webhook Green API: si guardano solo i messaggi in arrivo nel gruppo del team, tutto il resto viene ignorato.
    const ev = await req.json().catch(() => ({}));
    const sd = ev?.senderData || {}, md = ev?.messageData || {};
    if (ev?.typeWebhook !== "incomingMessageReceived" || sd.chatId !== env.GREEN_CHAT) return json({ ok: true });
    const grezzo: string = md.textMessageData?.textMessage || md.extendedTextMessageData?.text || "";
    const testo = norm(grezzo);
    if (testo.trim() === "!turni") {
      // Richiesta di Beniamin: chi scrive "!Turni" nel gruppo riceve i turni che restano nel mese. Massimo una volta ogni 10 minuti.
      if (env.ULTIMO_COMANDO && Date.now() - +env.ULTIMO_COMANDO < 10 * 60e3) return json({ ok: true, nota: "comando troppo ravvicinato" });
      const { data: rc } = await sb.from("condiviso").select("data").eq("id", "main").maybeSingle();
      if (!rc?.data?.turni) return json({ errore: "turni non trovati" }, 500);
      await sb.from("config_privata").upsert({ chiave: "ULTIMO_COMANDO", valore: String(Date.now()) });
      const out = await invia(env.GREEN_CHAT, rimanenti(rc.data.turni as Turni, await caricaBlocchi(), rc.data.events));
      return json({ ok: true, comando: "turni", inviato: out.ok });
    }
    const assenza = ASSENZA.test(testo), offerta = !assenza && OFFERTA.test(testo);
    const task = !assenza && !offerta ? estraiTask(grezzo) : null;
    if (!assenza && !offerta && !task) return json({ ok: true });
    const tel: Record<string, string> = JSON.parse(env.TELEFONI || "{}");
    const nomeDi = (jid?: string) => tel[String(jid || "").replace(/@.*/, "")];
    const chi = nomeDi(sd.sender);
    if (!chi) return json({ ok: true, nota: "numero non riconosciuto", task });

    if (task) {
      // Task visibile a tutti, autore = chi l'ha scritto. user_id obbligatorio: quello dell'account con lo stesso nome (altrimenti un admin).
      const { data: gia } = await sb.from("attivita").select("id").eq("tipo", "task").eq("fatto", false).ilike("testo", task.testo);
      if (gia && gia.length) return json({ ok: true, nota: "task già presente" });
      const { data: ul } = await sb.auth.admin.listUsers({ perPage: 200 });
      const utenti = ul?.users || [];
      const u = utenti.find((x) => first(String(x.user_metadata?.nome || "")).toLowerCase() === first(chi).toLowerCase())
        || utenti.find((x) => x.app_metadata?.ruolo === "admin") || utenti[0];
      if (!u) return json({ errore: "nessun utente per il task" }, 500);
      const { error: et } = await sb.from("attivita").insert({ tipo: "task", testo: task.testo, scadenza: task.scadenza, comune: true, chi: null, autore: first(chi), user_id: u.id });
      if (et) return json({ errore: et.message }, 500);
      await sb.from("registro").insert({ user_id: null, nome: "WhatsApp", testo: `Task da ${first(chi)}: ${task.testo}` + (task.scadenza ? ` (entro ${breveDi(task.scadenza)})` : "") });
      return json({ ok: true, task, inviato: false });
    }

    const { data: row, error } = await sb.from("condiviso").select("data").eq("id", "main").maybeSingle();
    if (error || !row?.data?.turni) return json({ errore: error?.message || "turni non trovati" }, 500);
    const DB = row.data, T = DB.turni as Turni;
    const B = await caricaBlocchi();
    T.override = T.override || {};
    T.assenze = T.assenze || {};
    const stesso = (a?: string, b?: string) => !!a && !!b && first(a).toLowerCase() === first(b).toLowerCase();
    const salva = async (log: string) => {
      DB._t = Date.now();
      const { error: e } = await sb.from("condiviso").update({ data: DB, updated_at: new Date().toISOString(), updated_by: null }).eq("id", "main");
      if (!e) await sb.from("registro").insert({ user_id: null, nome: "WhatsApp", testo: log });
      return e;
    };

    if (offerta) {
      // Qualcuno si offre di sostituire: si cerca la domenica giusta.
      // 1) data scritta nel messaggio (o nel messaggio citato); 2) chi ha scritto il messaggio citato (risposta a "non ci sono");
      // 3) altrimenti la prossima domenica in cui qualcuno ha detto che non c'è.
      const q = md.quotedMessage || {};
      const citato = nomeDi(q.participant || md.extendedTextMessageData?.participant);
      const testoQ = norm(q.textMessage || q.text || q.caption || "");
      const num = (testo.match(/\b([0-9]{1,2})\b/) || testoQ.match(/\b([0-9]{1,2})\b/) || [])[1];
      const d = ROME(); d.setHours(12, 0, 0, 0);
      while (d.getDay() !== 0) d.setDate(d.getDate() + 1);
      const domeniche: string[] = [];
      for (let i = 0; i < 8; i++, d.setDate(d.getDate() + 7)) domeniche.push(iso(d));
      const assenti = (ds: string) => T.assenze![ds] || [];
      let ds = num ? domeniche.find((x) => +x.slice(8) === +num) : undefined;
      if (!ds && citato) ds = domeniche.find((x) => assenti(x).some((n) => stesso(n, citato))) || domeniche.find((x) => [0, 1].some((sl) => stesso(turno(T, x, sl, B), citato)));
      if (!ds) ds = domeniche.find((x) => assenti(x).length && ![0, 1].every((sl) => stesso(turno(T, x, sl, B), chi)));
      if (!ds) return json({ ok: true, nota: "offerta senza domenica da coprire" });
      const sl = MATTINA.test(testo) && !SERA.test(testo) ? 0 : SERA.test(testo) && !MATTINA.test(testo) ? 1 : -1;
      const prima = turno(T, ds, sl < 0 ? 0 : sl, B);
      if (sl < 0) { T.override[ds] = chi; delete T.override[`${ds}:0`]; delete T.override[`${ds}:1`]; }
      else T.override[`${ds}:${sl}`] = chi;
      if (T.assenze[ds]) T.assenze[ds] = T.assenze[ds].filter((n) => !stesso(n, chi));
      const quandoO = sl < 0 ? "mattina e sera" : sl === 0 ? "mattina" : "sera";
      const e = await salva(`Turni: ${first(chi)} si offre per domenica ${breveDi(ds)} (${quandoO})` + (prima && !stesso(prima, chi) ? `, al posto di ${first(prima)}` : ""));
      if (e) return json({ errore: e.message }, 500);
      return json({ ok: true, offerta: { ds, sl, chi, prima }, inviato: false });
    }

    const f = trovaTurno(T, B, chi, testo);
    if (!f) return json({ ok: true, nota: "nessun turno trovato" });
    const quando = f.slots.length === 2 ? "mattina e sera" : f.slots[0] === 0 ? "mattina" : "sera";
    const io = (n?: string) => n !== undefined && first(n).toLowerCase() === first(chi).toLowerCase();
    if (f.slots.length === 2) {
      // Tutta la giornata: si segna l'assenza e la rotazione del sito/feed sceglie il prossimo libero.
      T.assenze[f.ds] = [...new Set([...(T.assenze[f.ds] || []), chi])];
      for (const k of [f.ds, `${f.ds}:0`, `${f.ds}:1`]) if (io(T.override[k])) delete T.override[k];
    } else {
      // Solo mattina o solo sera: override di quel turno col prossimo libero (escluso chi scrive).
      const sl = f.slots[0];
      const tmp: Turni = { ...T, override: { ...T.override }, assenze: { ...T.assenze, [f.ds]: [...(T.assenze[f.ds] || []), chi] } };
      delete tmp.override[`${f.ds}:${sl}`]; if (io(tmp.override[f.ds])) delete tmp.override[f.ds];
      T.override[`${f.ds}:${sl}`] = turno(tmp, f.ds, sl, B);
    }
    const chiSost = turno(T, f.ds, f.slots[0], B);
    // Scambio (scelta di Beniamin): chi sostituisce non deve fare anche il suo turno dopo. Il suo prossimo turno passa a chi era assente
    // (es. Edo non può il 20, va Sebi; il 27, che era di Sebi, va a Edo). Solo per assenze di tutta la giornata e se il sostituto non è il jolly.
    let scambio = "";
    if (f.slots.length === 2 && chiSost && !io(chiSost) && (T.persone || []).some((n) => first(n).toLowerCase() === first(chiSost).toLowerCase())) {
      const d = new Date(f.ds + "T12:00:00Z");
      for (let i = 0; i < 8; i++) {
        d.setUTCDate(d.getUTCDate() + 7);
        const x = d.toISOString().slice(0, 10);
        if ([0, 1].every((sl) => first(turno(T, x, sl, B)).toLowerCase() === first(chiSost).toLowerCase())) {
          if (!bloccato(T, B, chi, x)) { T.override[x] = chi; delete T.override[`${x}:0`]; delete T.override[`${x}:1`]; scambio = x; }
          break;
        }
      }
    }
    const e2 = await salva(`Turni: ${first(chi)} non c'è domenica ${breveDi(f.ds)} (${quando}), ` + (chiSost ? `sostituito da ${first(chiSost)}` : "nessun sostituto disponibile") + (scambio ? `; scambio: domenica ${breveDi(scambio)} va ${first(chi)} al posto di ${first(chiSost)}` : ""));
    if (e2) return json({ errore: e2.message }, 500);
    // Conferma nel gruppo, scritta in modo naturale e ogni volta un po' diversa.
    const r = seme(`risp-${Date.now()}`);
    const pk = <X,>(L: X[], k: number) => L[Math.floor(r(k) * L.length)];
    const ok = pk(["Ricevuto", "Ok, ricevuto", "Va bene", "Ok", "Perfetto, ricevuto"], 1);
    const giorno = f.slots.length === 2 ? `domenica ${breveDi(f.ds)}` : `domenica ${breveDi(f.ds)} ${quando === "mattina" ? "mattina" : "sera"}`;
    const risposta = chiSost
      ? `${ok} ${first(chi)} 👍 ` + pk([`${giorno[0].toUpperCase() + giorno.slice(1)} va ${first(chiSost)}`, `${giorno[0].toUpperCase() + giorno.slice(1)} ti sostituisce ${first(chiSost)}`, `Al posto tuo ${giorno} c'è ${first(chiSost)}`], 2)
        + (scambio ? pk([`, e domenica ${breveDi(scambio)} vai tu al posto suo.`, `. In cambio domenica ${breveDi(scambio)} tocca a te.`, `, e il ${breveDi(scambio)} fai tu il suo turno.`], 3) : ".")
      : `${ok} ${first(chi)}. Per ${giorno} però non c'è nessuno libero, ${first(T.jolly)} ci pensi tu?`;
    if (env.RISPOSTE !== "si") return json({ ok: true, cambio: f, inviato: false, risposta });
    const out = await invia(env.GREEN_CHAT, risposta, md.idMessage || ev.idMessage);
    return json({ ok: true, cambio: f, inviato: out.ok });
  }

  if (azione === "stato") {
    const r = await fetch(`${green}/getStateInstance/${env.GREEN_TOKEN}`);
    return json(await r.json().catch(() => ({ status: r.status })));
  }
  if (azione === "gruppi") {
    const r = await fetch(`${green}/getContacts/${env.GREEN_TOKEN}`);
    const c = await r.json();
    return json(Array.isArray(c) ? c.filter((x: { type?: string; id: string }) => x.type === "group" || x.id.endsWith("@g.us")) : c);
  }

  // azione=auto (cron ogni giorno): invia il lunedì dopo l'ultima domenica del mese,
  // con i turni del mese della domenica successiva (scelta di Beniamin).
  let mese = +(url.searchParams.get("mese") || 0);
  if (azione === "auto") {
    const oggi = ROME();
    const fra = (n: number) => { const x = new Date(oggi); x.setDate(x.getDate() + n); return x; };
    const ieri = fra(-1);
    if (oggi.getDay() !== 1 || fra(6).getMonth() === ieri.getMonth()) return json({ ok: true, nota: "oggi non si invia" });
    mese = fra(6).getMonth() === oggi.getMonth() ? 0 : 1;
    // Orario diverso ogni volta: il cron gira ogni 10 minuti la mattina, si invia dopo un minuto "a caso" tra le 8:00 e le 11:30.
    const target = 8 * 60 + Math.floor(seme(iso(oggi))(7) * 210);
    if (oggi.getHours() * 60 + oggi.getMinutes() < target) return json({ ok: true, nota: `si invia dopo le ${Math.floor(target / 60)}:${String(target % 60).padStart(2, "0")}` });
    if (env.ULTIMO_INVIO === iso(oggi)) return json({ ok: true, nota: "già inviato oggi" });
  }
  if (!env.GREEN_CHAT && azione !== "anteprima") return json({ errore: "GREEN_CHAT non impostato" }, 400);
  const { data, error } = await sb.from("condiviso").select("data").eq("id", "main").maybeSingle();
  if (error || !data?.data?.turni) return json({ errore: error?.message || "turni non trovati" }, 500);
  const testo = messaggio(data.data.turni as Turni, mese, await caricaBlocchi(), data.data.events);
  if (azione === "anteprima") return json({ testo });

  let chatId = env.GREEN_CHAT;
  if (azione === "prova") {
    const st = await (await fetch(`${green}/getSettings/${env.GREEN_TOKEN}`)).json();
    chatId = st.wid;
  }
  const out = await invia(chatId, testo);
  if (azione === "auto" && out.ok) await sb.from("config_privata").upsert({ chiave: "ULTIMO_INVIO", valore: iso(ROME()) });
  return json({ inviato: out.ok, risposta: out.risposta, testo }, out.ok ? 200 : 502);
});
