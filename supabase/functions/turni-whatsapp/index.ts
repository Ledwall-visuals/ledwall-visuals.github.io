// Turni della domenica nel gruppo WhatsApp del team (via Green API).
//   ?azione=anteprima | gruppi | prova | configura | stato | auto | simula | webhook (POST da Green API)
//   ?azione=auto -> (cron ogni 10 min il lunedì mattina) il lunedì dopo l'ultima domenica del mese manda i turni (+ eventi) del mese nuovo, orario variabile 8:00-11:30
//   webhook:
//     "!Turni" -> le prossime 4 domeniche (anche oltre il mese) + eventi fino all'ultima
//     "Non ci sono" -> il bot chiede al prossimo della lista "X, domenica 20 puoi esserci?" e aspetta la risposta.
//        Sì -> sostituisce (con scambio del turno), No -> chiede al prossimo, "sì ma la sera no" -> copre la mattina e chiede la sera al prossimo,
//        "forse / ti faccio sapere" -> aspetta. Il gestionale cambia solo dopo il sì.
//     "posso sostituirti io" -> chi scrive prende il turno; "dobbiamo/bisogna/trebuie să ..." -> task nel gestionale.
//   ?azione=simula (POST {messaggi:[{da,testo,cita?}], ora?}) -> prova la conversazione sui turni veri SENZA salvare né mandare niente.
// Config in public.config_privata (solo service role). Richieste in attesa: chiave RICHIESTE (JSON).
import { createClient } from "npm:@supabase/supabase-js@2";
import {
  type Blocco, type Contesto, type Richiesta, type Turni, ASSENZA, MATTINA, OFFERTA, ROME, SERA, breveDi, chiaveRichiesta, estraiTask, first, fissaOra, iso,
  messaggio, norm, nuovaAssenza, offertaSuRichiesta, prossimeQuattro, pulisci, rispostaCandidato, seme, turno,
} from "./logica.ts";

const json = (b: unknown, status = 200) =>
  new Response(JSON.stringify(b, null, 2), { status, headers: { "content-type": "application/json; charset=utf-8" } });

const stesso = (a?: string, b?: string) => !!a && !!b && first(a).toLowerCase() === first(b).toLowerCase();

// Offerta senza richieste aperte (comportamento di prima): chi scrive prende il turno.
function offertaLibera(c: Contesto, chi: string, testo: string, citato?: string, testoQ = ""): boolean {
  const { T, B } = c;
  const num = (testo.match(/\b([0-9]{1,2})\b/) || testoQ.match(/\b([0-9]{1,2})\b/) || [])[1];
  const d = ROME(); d.setHours(12, 0, 0, 0);
  while (d.getDay() !== 0) d.setDate(d.getDate() + 1);
  const domeniche: string[] = [];
  for (let i = 0; i < 8; i++, d.setDate(d.getDate() + 7)) domeniche.push(iso(d));
  T.override = T.override || {}; T.assenze = T.assenze || {};
  const assenti = (ds: string) => T.assenze![ds] || [];
  let ds = num ? domeniche.find((x) => +x.slice(8) === +num) : undefined;
  if (!ds && citato) ds = domeniche.find((x) => assenti(x).some((n) => stesso(n, citato))) || domeniche.find((x) => [0, 1].some((sl) => stesso(turno(T, x, sl, B), citato)));
  if (!ds) ds = domeniche.find((x) => assenti(x).length && ![0, 1].every((sl) => stesso(turno(T, x, sl, B), chi)));
  if (!ds) return false;
  const sl = MATTINA.test(testo) && !SERA.test(testo) ? 0 : SERA.test(testo) && !MATTINA.test(testo) ? 1 : -1;
  const prima = turno(T, ds, sl < 0 ? 0 : sl, B);
  if (sl < 0) { T.override[ds] = chi; delete T.override[`${ds}:0`]; delete T.override[`${ds}:1`]; }
  else T.override[`${ds}:${sl}`] = chi;
  if (T.assenze[ds]) T.assenze[ds] = T.assenze[ds].filter((n) => !stesso(n, chi));
  c.cambiato = true;
  c.log.push(`Turni: ${first(chi)} si offre per domenica ${breveDi(ds)} (${sl < 0 ? "mattina e sera" : sl === 0 ? "mattina" : "sera"})` + (prima && !stesso(prima, chi) ? `, al posto di ${first(prima)}` : ""));
  return true;
}

// Un messaggio del gruppo, già riconosciuto (chi = nome della persona). Modifica c (turni, richieste) e mette in c.uscita le risposte.
function leggi(c: Contesto, chi: string, grezzo: string, q: { id?: string; testo?: string; autore?: string }, msgId?: string): { tipo: string; task?: ReturnType<typeof estraiTask> } {
  const testo = norm(grezzo);
  if (rispostaCandidato(c, chi, grezzo, q.id, q.testo)) return { tipo: "risposta" };
  if (ASSENZA.test(testo)) return { tipo: nuovaAssenza(c, chi, grezzo, msgId) ? "assenza" : "assenza senza turno" };
  if (OFFERTA.test(testo)) {
    if (offertaSuRichiesta(c, chi, grezzo, q.autore)) return { tipo: "offerta" };
    return { tipo: offertaLibera(c, chi, testo, q.autore, norm(q.testo || "")) ? "offerta" : "offerta senza domenica" };
  }
  const task = estraiTask(grezzo);
  return task ? { tipo: "task", task } : { tipo: "niente" };
}

Deno.serve(async (req) => {
  fissaOra(null);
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
      body: JSON.stringify({ chatId, message, ...(quotedMessageId ? { quotedMessageId } : {}) }),
    });
    return { ok: r.ok, risposta: await r.json().catch(() => ({})) as { idMessage?: string } };
  };
  const leggiRichieste = (): Richiesta[] => { try { return pulisci(JSON.parse(env.RICHIESTE || "[]")); } catch { return []; } };
  const leggiTurni = async () => {
    const { data, error } = await sb.from("condiviso").select("data").eq("id", "main").maybeSingle();
    if (error || !data?.data?.turni) throw new Error(error?.message || "turni non trovati");
    return data.data;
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

  // Prova senza effetti: stessa logica del webhook, sui turni veri copiati in memoria.
  if (azione === "simula") {
    const body = await req.json().catch(() => ({}));
    if (body.ora) fissaOra(body.ora);
    const DB = await leggiTurni();
    const c: Contesto = { T: structuredClone(DB.turni) as Turni, B: await caricaBlocchi(), R: body.vuoto ? [] : leggiRichieste(), log: [], uscita: [], cambiato: false };
    const chat: unknown[] = [];
    let n = 0, ultimaDomanda: { id: string; testo: string } | undefined;
    for (const m of (body.messaggi || []) as { da: string; testo: string; cita?: boolean }[]) {
      c.log = []; c.uscita = [];
      if (norm(m.testo).trim() === "!turni") { chat.push({ da: m.da, testo: m.testo }, { bot: prossimeQuattro(c.T, c.B, DB.events, c.R) }); continue; }
      const q = m.cita && ultimaDomanda ? { id: ultimaDomanda.id, testo: ultimaDomanda.testo } : {};
      const esito = leggi(c, m.da, m.testo, q, `sim-in-${n}`);
      chat.push({ da: m.da, testo: m.testo, capito: esito.tipo, ...(esito.task ? { task: esito.task } : {}) });
      for (const u of c.uscita) {
        const id = `sim-${++n}`;
        if (u.perRichiesta) { const r = c.R.find((x) => chiaveRichiesta(x) === u.perRichiesta); if (r) r.msgId = id; ultimaDomanda = { id, testo: u.testo }; }
        chat.push({ bot: u.testo });
      }
      if (c.log.length) chat.push({ registro: c.log });
    }
    const dom: Record<string, string> = {};
    const d = ROME(); d.setHours(12, 0, 0, 0);
    while (d.getDay() !== 0) d.setDate(d.getDate() + 1);
    for (let i = 0; i < 6; i++, d.setDate(d.getDate() + 7)) {
      const ds = iso(d), m = turno(c.T, ds, 0, c.B), s = turno(c.T, ds, 1, c.B);
      dom[ds] = m === s ? (m || "da definire") : `mattina ${m || "da definire"} / sera ${s || "da definire"}`;
    }
    return json({ nota: "simulazione: niente salvato, niente mandato", chat, turni_dopo: dom, richieste_aperte: c.R });
  }

  if (azione === "webhook") {
    const ev = await req.json().catch(() => ({}));
    const sd = ev?.senderData || {}, md = ev?.messageData || {};
    if (ev?.typeWebhook !== "incomingMessageReceived" || sd.chatId !== env.GREEN_CHAT) return json({ ok: true });
    const grezzo: string = md.textMessageData?.textMessage || md.extendedTextMessageData?.text || "";
    const testo = norm(grezzo);
    const R = leggiRichieste();
    if (testo.trim() === "!turni") {
      if (env.ULTIMO_COMANDO && Date.now() - +env.ULTIMO_COMANDO < 10 * 60e3) return json({ ok: true, nota: "comando troppo ravvicinato" });
      const DB = await leggiTurni();
      await sb.from("config_privata").upsert({ chiave: "ULTIMO_COMANDO", valore: String(Date.now()) });
      const out = await invia(env.GREEN_CHAT, prossimeQuattro(DB.turni as Turni, await caricaBlocchi(), DB.events, R));
      return json({ ok: true, comando: "turni", inviato: out.ok });
    }
    const tel: Record<string, string> = JSON.parse(env.TELEFONI || "{}");
    const nomeDi = (jid?: string) => tel[String(jid || "").replace(/@.*/, "")];
    const chi = nomeDi(sd.sender);
    if (!chi) return json({ ok: true, nota: "numero non riconosciuto" });
    const qm = md.quotedMessage || {};
    const q = {
      id: qm.stanzaId || md.extendedTextMessageData?.stanzaId,
      testo: qm.textMessage || qm.text || qm.caption || "",
      autore: nomeDi(qm.participant || md.extendedTextMessageData?.participant),
    };
    const candidato = R.some((r) => stesso(r.candidato, chi));
    if (!candidato && !ASSENZA.test(testo) && !OFFERTA.test(testo) && !estraiTask(grezzo)) return json({ ok: true });

    let DB;
    try { DB = await leggiTurni(); } catch (e) { return json({ errore: String(e) }, 500); }
    const c: Contesto = { T: DB.turni as Turni, B: await caricaBlocchi(), R, log: [], uscita: [], cambiato: false };
    const esito = leggi(c, chi, grezzo, q, md.idMessage || ev.idMessage);

    if (esito.task) {
      const task = esito.task;
      const { data: gia } = await sb.from("attivita").select("id").eq("tipo", "task").eq("fatto", false).ilike("testo", task.testo);
      if (gia && gia.length) return json({ ok: true, nota: "task già presente" });
      const { data: ul } = await sb.auth.admin.listUsers({ perPage: 200 });
      const utenti = ul?.users || [];
      const u = utenti.find((x) => stesso(String(x.user_metadata?.nome || ""), chi)) || utenti.find((x) => x.app_metadata?.ruolo === "admin") || utenti[0];
      if (!u) return json({ errore: "nessun utente per il task" }, 500);
      const { error: et } = await sb.from("attivita").insert({ tipo: "task", testo: task.testo, scadenza: task.scadenza, comune: true, chi: null, autore: first(chi), user_id: u.id });
      if (et) return json({ errore: et.message }, 500);
      await sb.from("registro").insert({ user_id: null, nome: "WhatsApp", testo: `Task da ${first(chi)}: ${task.testo}` + (task.scadenza ? ` (entro ${breveDi(task.scadenza)})` : "") });
      return json({ ok: true, task, inviato: false });
    }

    if (c.cambiato) {
      DB._t = Date.now();
      const { error: e } = await sb.from("condiviso").update({ data: DB, updated_at: new Date().toISOString(), updated_by: null }).eq("id", "main");
      if (e) return json({ errore: e.message }, 500);
    }
    for (const l of c.log) await sb.from("registro").insert({ user_id: null, nome: "WhatsApp", testo: l });
    const inviati: unknown[] = [];
    for (const u of c.uscita) {
      if (env.RISPOSTE !== "si") { inviati.push({ testo: u.testo, inviato: false }); continue; }
      const out = await invia(env.GREEN_CHAT, u.testo, u.cita);
      if (u.perRichiesta && out.risposta?.idMessage) { const r = c.R.find((x) => chiaveRichiesta(x) === u.perRichiesta); if (r) r.msgId = out.risposta.idMessage; }
      inviati.push({ testo: u.testo, inviato: out.ok });
    }
    if (JSON.stringify(c.R) !== (env.RICHIESTE || "[]")) await sb.from("config_privata").upsert({ chiave: "RICHIESTE", valore: JSON.stringify(c.R) });
    return json({ ok: true, capito: esito.tipo, inviati, richieste: c.R });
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

  let mese = +(url.searchParams.get("mese") || 0);
  if (azione === "auto") {
    const oggi = ROME();
    const fra = (n: number) => { const x = new Date(oggi); x.setDate(x.getDate() + n); return x; };
    const ieri = fra(-1);
    if (oggi.getDay() !== 1 || fra(6).getMonth() === ieri.getMonth()) return json({ ok: true, nota: "oggi non si invia" });
    mese = fra(6).getMonth() === oggi.getMonth() ? 0 : 1;
    const target = 8 * 60 + Math.floor(seme(iso(oggi))(7) * 210);
    if (oggi.getHours() * 60 + oggi.getMinutes() < target) return json({ ok: true, nota: `si invia dopo le ${Math.floor(target / 60)}:${String(target % 60).padStart(2, "0")}` });
    if (env.ULTIMO_INVIO === iso(oggi)) return json({ ok: true, nota: "già inviato oggi" });
  }
  if (!env.GREEN_CHAT && azione !== "anteprima") return json({ errore: "GREEN_CHAT non impostato" }, 400);
  let data;
  try { data = await leggiTurni(); } catch (e) { return json({ errore: String(e) }, 500); }
  const testo = messaggio(data.turni as Turni, mese, await caricaBlocchi(), data.events);
  if (azione === "anteprima") return json({ testo, turni_4_domeniche: prossimeQuattro(data.turni as Turni, await caricaBlocchi(), data.events, leggiRichieste()) });

  let chatId = env.GREEN_CHAT;
  if (azione === "prova") {
    const st = await (await fetch(`${green}/getSettings/${env.GREEN_TOKEN}`)).json();
    chatId = st.wid;
  }
  const out = await invia(chatId, testo);
  if (azione === "auto" && out.ok) await sb.from("config_privata").upsert({ chiave: "ULTIMO_INVIO", valore: iso(ROME()) });
  return json({ inviato: out.ok, risposta: out.risposta, testo }, out.ok ? 200 : 502);
});
