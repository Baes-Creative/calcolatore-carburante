"use strict";

const ALIMENTAZIONE_CARBURANTE = {
  benzina: "Benzina", ibrida: "Benzina", diesel: "Gasolio", gpl: "GPL", metano: "Metano",
};
const NOMI_ALIMENTAZIONE = {
  benzina: "Benzina", ibrida: "Ibrida (benzina)", diesel: "Diesel", gpl: "GPL", metano: "Metano",
};
const ETICHETTE = { Benzina: "Benzina", Gasolio: "Diesel", GPL: "GPL", Metano: "Metano" };

/*
 * Pedaggi: tariffe medie indicative per auto (classe A), in € al km.
 * Le autostrade con tariffa diversa dalla media della rete sono elencate a parte;
 * quelle gratuite non si pagano. Valori da aggiornare se cambiano le tariffe.
 */
const TARIFFA_MEDIA_KM = 0.08;
const TARIFFE_KM = {
  A24: 0.115, A25: 0.115,  // Strada dei Parchi (Roma – L'Aquila – Pescara)
  A5: 0.13, A32: 0.14,     // Valle d'Aosta, Torino – Bardonecchia
  A35: 0.2, A36: 0.18,     // Brebemi, Pedemontana lombarda
  A58: 0.15,               // TEEM
};
const AUTOSTRADE_GRATUITE = new Set(["A2", "A19", "A29", "A90", "A91"]);

const $ = (id) => document.getElementById(id);
const euro = new Intl.NumberFormat("it-IT", { style: "currency", currency: "EUR" });
const num = (n, dec = 1) => n.toLocaleString("it-IT", { minimumFractionDigits: dec, maximumFractionDigits: dec });

let catalogo = [];
const luoghi = { partenza: null, arrivo: null };
let ultimoCalcolo = null; // { carburante: €, persone }

async function api(url) {
  let r;
  try {
    r = await fetch(url);
  } catch {
    throw new Error("Connessione non riuscita: controlla di essere online.");
  }
  const dati = await r.json().catch(() => ({}));
  if (!r.ok) throw new Error(dati.errore || `Errore ${r.status}`);
  return dati;
}

/* ---------- Servizi esterni ---------- */

/* Nominatim (OpenStreetMap) chiede al massimo una richiesta al secondo. */
let ultimaRicerca = 0;
async function geocodifica(testo) {
  const attesa = 1000 - (Date.now() - ultimaRicerca);
  if (attesa > 0) await new Promise((ok) => setTimeout(ok, attesa));
  ultimaRicerca = Date.now();
  const params = new URLSearchParams({
    q: testo, format: "jsonv2", limit: "6", countrycodes: "it", "accept-language": "it",
  });
  const tipi = { county: "provincia", state: "regione", region: "regione" };
  const res = await api(`https://nominatim.openstreetmap.org/search?${params}`);
  return res.map((r) => ({
    nome: tipi[r.addresstype] ? `${r.display_name} (${tipi[r.addresstype]})` : r.display_name,
    lat: Number(r.lat),
    lon: Number(r.lon),
  }));
}

/* Sigla autostradale da un ref OSM: "A14;E55" → "A14", "A 1dir" → "A1". I raccordi (RA…) non contano. */
function siglaAutostrada(ref) {
  for (const parte of (ref || "").split(/[;,/]/)) {
    const m = parte.replace(/\s+/g, "").toUpperCase().match(/^A(\d+)/);
    if (m) return `A${m[1]}`;
  }
  return null;
}

/* OSRM: distanza, durata e chilometri per autostrada. Vuole le coordinate come lon,lat. */
async function percorso(da, a) {
  const url = `https://router.project-osrm.org/route/v1/driving/${da.lon},${da.lat};${a.lon},${a.lat}?overview=false&steps=true`;
  const dati = await api(url);
  if (dati.code !== "Ok" || !dati.routes?.length) throw new Error("Nessun percorso stradale trovato tra i due punti.");
  const rotta = dati.routes[0];
  const metri = {};
  for (const leg of rotta.legs) {
    for (const step of leg.steps) {
      const sigla = siglaAutostrada(step.ref);
      if (sigla) metri[sigla] = (metri[sigla] || 0) + step.distance;
    }
  }
  const tratte = Object.entries(metri)
    .map(([sigla, m]) => ({ sigla, km: m / 1000 }))
    .filter((t) => t.km >= 1)
    .sort((x, y) => y.km - x.km);
  return { km: rotta.distance / 1000, minuti: Math.round(rotta.duration / 60), tratte };
}

function stimaPedaggio(tratte) {
  const euroTot = tratte.reduce((tot, t) => {
    if (AUTOSTRADE_GRATUITE.has(t.sigla)) return tot;
    return tot + t.km * (TARIFFE_KM[t.sigla] ?? TARIFFA_MEDIA_KM);
  }, 0);
  return Math.round(euroTot * 10) / 10; // i pedaggi si arrotondano ai 10 centesimi
}

/* ---------- Auto ---------- */

async function caricaAuto() {
  catalogo = (await api("auto.json")).auto.map((auto) => ({
    ...auto,
    nome: `${auto.marca} ${auto.modello} ${auto.versione}`,
    chiave: compatta(`${auto.marca} ${auto.modello} ${auto.versione}`),
  }));
}

/* Minuscole, senza accenti né spazi o trattini: "125cv" trova "125 CV", "citroen" trova "Citroën". */
function compatta(testo) {
  return testo.toLowerCase().normalize("NFD").replace(/[\u0300-\u036f]/g, "").replace(/[\s\-–!]/g, "");
}

function cercaAuto(testo) {
  const parole = testo.split(/\s+/).map(compatta).filter(Boolean);
  if (!parole.length) return [];
  return catalogo.filter((a) => parole.every((p) => a.chiave.includes(p))).slice(0, 12);
}

(function collegaRicercaAuto() {
  const input = $("cerca-auto");
  const lista = input.closest(".campo").querySelector(".suggerimenti");
  let risultati = [];
  let attivo = -1;

  const chiudi = () => { lista.hidden = true; attivo = -1; };

  const scegli = (i) => {
    const auto = risultati[i];
    if (!auto) return;
    input.value = auto.nome;
    $("carburante").value = ALIMENTAZIONE_CARBURANTE[auto.alimentazione];
    $("consumo").value = auto.consumo;
    aggiornaUnita();
    chiudi();
    mostraPreferite();
  };

  const mostra = () => {
    lista.innerHTML = "";
    if (!risultati.length) {
      lista.innerHTML = '<li class="vuoto">Nessuna auto trovata: scegli l\'alimentazione e scrivi il consumo qui sotto.</li>';
    }
    risultati.forEach((auto, i) => {
      const li = document.createElement("li");
      li.textContent = `${auto.marca} ${auto.modello} – ${auto.versione}`;
      const info = document.createElement("small");
      const unita = auto.alimentazione === "metano" ? "kg/100 km" : "l/100 km";
      info.textContent = `${NOMI_ALIMENTAZIONE[auto.alimentazione]} · ${num(auto.consumo)} ${unita}`;
      li.appendChild(info);
      li.classList.toggle("attivo", i === attivo);
      li.addEventListener("mousedown", (e) => { e.preventDefault(); scegli(i); });
      lista.appendChild(li);
    });
    lista.hidden = false;
  };

  input.addEventListener("input", () => {
    const testo = input.value.trim();
    document.querySelectorAll(".chip.attiva").forEach((c) => c.classList.remove("attiva"));
    if (testo.length < 2) { chiudi(); return; }
    risultati = cercaAuto(testo);
    attivo = -1;
    mostra();
  });

  input.addEventListener("keydown", (e) => {
    if (lista.hidden || !risultati.length) return;
    if (e.key === "ArrowDown") { attivo = Math.min(attivo + 1, risultati.length - 1); mostra(); e.preventDefault(); }
    else if (e.key === "ArrowUp") { attivo = Math.max(attivo - 1, 0); mostra(); e.preventDefault(); }
    else if (e.key === "Enter") { scegli(Math.max(attivo, 0)); e.preventDefault(); }
    else if (e.key === "Escape") chiudi();
  });

  input.addEventListener("blur", chiudi);
})();

function aggiornaUnita() {
  $("unita-consumo").textContent = $("carburante").value === "Metano" ? "kg/100 km" : "l/100 km";
}
$("carburante").addEventListener("change", aggiornaUnita);

/* ---------- Auto preferite (salvate nel browser) ---------- */

const CHIAVE_PREFERITE = "calcolatore-carburante.preferite";

function leggiPreferite() {
  try { return JSON.parse(localStorage.getItem(CHIAVE_PREFERITE)) || []; } catch { return []; }
}

function scriviPreferite(lista) {
  try { localStorage.setItem(CHIAVE_PREFERITE, JSON.stringify(lista)); } catch { /* memoria non disponibile */ }
  mostraPreferite();
}

function mostraPreferite() {
  const lista = leggiPreferite();
  const box = document.querySelector("#preferite .chips");
  box.innerHTML = "";
  $("preferite").hidden = !lista.length;
  const attuale = $("cerca-auto").value.trim();
  for (const p of lista) {
    const chip = document.createElement("div");
    chip.className = "chip" + (p.nome === attuale ? " attiva" : "");
    const usa = document.createElement("button");
    usa.type = "button";
    usa.className = "usa";
    usa.title = p.nome;
    usa.textContent = `★ ${p.nome}`;
    usa.addEventListener("click", () => usaPreferita(p.nome));
    const togli = document.createElement("button");
    togli.type = "button";
    togli.className = "togli";
    togli.textContent = "×";
    togli.setAttribute("aria-label", `Togli ${p.nome} dalle preferite`);
    togli.addEventListener("click", () => scriviPreferite(leggiPreferite().filter((x) => x.nome !== p.nome)));
    chip.append(usa, togli);
    box.appendChild(chip);
  }
}

function usaPreferita(nome) {
  const lista = leggiPreferite();
  const p = lista.find((x) => x.nome === nome);
  if (!p) return;
  $("cerca-auto").value = p.nome;
  $("carburante").value = p.carburante;
  $("consumo").value = p.consumo;
  aggiornaUnita();
  p.usata = Date.now();
  scriviPreferite(lista);
}

$("salva-preferita").addEventListener("click", () => {
  const consumo = parseFloat($("consumo").value);
  if (!(consumo > 0)) return mostraErrore("Prima scegli l'auto o scrivi il consumo, poi salvala.");
  mostraErrore("");
  let nome = $("cerca-auto").value.trim();
  if (!nome) {
    nome = (prompt("Come vuoi chiamare quest'auto?", "La mia auto") || "").trim();
    if (!nome) return;
    $("cerca-auto").value = nome;
  }
  const lista = leggiPreferite().filter((x) => x.nome !== nome);
  lista.push({ nome, carburante: $("carburante").value, consumo, usata: Date.now() });
  scriviPreferite(lista);
  const b = $("salva-preferita");
  b.textContent = "★ Salvata";
  setTimeout(() => { b.textContent = "☆ Salva tra le preferite"; }, 1500);
});

/* ---------- Ricerca luoghi ---------- */

function collegaRicerca(id) {
  const input = $(id);
  const lista = input.closest(".campo").querySelector(".suggerimenti");
  let timer = null;
  let risultati = [];
  let attivo = -1;
  let richiesta = 0;

  const chiudi = () => { lista.hidden = true; attivo = -1; };

  const scegli = (i) => {
    const r = risultati[i];
    if (!r) return;
    luoghi[id] = r;
    input.value = r.nome;
    chiudi();
  };

  const mostra = () => {
    lista.innerHTML = "";
    if (!risultati.length) lista.innerHTML = '<li class="vuoto">Nessun luogo trovato</li>';
    risultati.forEach((r, i) => {
      const li = document.createElement("li");
      li.textContent = r.nome;
      li.classList.toggle("attivo", i === attivo);
      li.addEventListener("mousedown", (e) => { e.preventDefault(); scegli(i); });
      lista.appendChild(li);
    });
    lista.hidden = false;
  };

  input.addEventListener("input", () => {
    luoghi[id] = null;
    clearTimeout(timer);
    const testo = input.value.trim();
    if (testo.length < 3) { chiudi(); return; }
    timer = setTimeout(async () => {
      const mia = ++richiesta;
      try {
        const res = await geocodifica(testo);
        if (mia !== richiesta) return; // è arrivata una ricerca più recente
        risultati = res;
        attivo = -1;
        mostra();
      } catch (e) {
        mostraErrore(e.message);
      }
    }, 450);
  });

  input.addEventListener("keydown", (e) => {
    if (lista.hidden || !risultati.length) return;
    if (e.key === "ArrowDown") { attivo = Math.min(attivo + 1, risultati.length - 1); mostra(); e.preventDefault(); }
    else if (e.key === "ArrowUp") { attivo = Math.max(attivo - 1, 0); mostra(); e.preventDefault(); }
    else if (e.key === "Enter" && attivo >= 0) { scegli(attivo); e.preventDefault(); }
    else if (e.key === "Escape") chiudi();
  });

  input.addEventListener("blur", () => {
    // Se l'utente non ha scelto ma ci sono risultati, prendi il primo.
    if (!luoghi[id] && risultati.length && input.value.trim().length >= 3) scegli(0);
    chiudi();
  });
}

collegaRicerca("partenza");
collegaRicerca("arrivo");

$("inverti").addEventListener("click", () => {
  [luoghi.partenza, luoghi.arrivo] = [luoghi.arrivo, luoghi.partenza];
  [$("partenza").value, $("arrivo").value] = [$("arrivo").value, $("partenza").value];
});

document.querySelectorAll(".stepper [data-delta]").forEach((b) => {
  b.addEventListener("click", () => {
    const campo = $("persone");
    campo.value = Math.min(9, Math.max(1, (parseInt(campo.value, 10) || 1) + Number(b.dataset.delta)));
    if (ultimoCalcolo) { ultimoCalcolo.persone = Number(campo.value); aggiornaTotali(); }
  });
});

/* ---------- Prezzi ---------- */

function prezzoPreferito(c) {
  return c?.self ? { ...c.self, modo: "self" } : c?.servito ? { ...c.servito, modo: "servito" } : null;
}

function mostraPrezzi(p) {
  $("prezzi-stato").textContent =
    `Dati del Ministero, estrazione del ${dataIt(p.data_estrazione)}. Media dei prezzi praticati dagli impianti della provincia.`;

  const ticker = $("ticker");
  ticker.innerHTML = "";
  const griglia = $("prezzi");
  griglia.innerHTML = "";

  for (const nome of ["Benzina", "Gasolio", "GPL", "Metano"]) {
    const c = p.carburanti[nome];
    const base = prezzoPreferito(c);
    if (!base) continue;
    const u = p.unita[nome];

    const voce = document.createElement("span");
    voce.className = "ticker-voce";
    voce.append(`${ETICHETTE[nome]} `);
    const forte = document.createElement("strong");
    forte.textContent = num(base.media, 3);
    voce.append(forte, ` ${u}`);
    ticker.appendChild(voce);

    const tile = document.createElement("div");
    tile.className = "prezzo";
    const servito = c.servito && base.modo === "self" ? `servito ${num(c.servito.media, 3)}<br>` : "";
    tile.innerHTML =
      `<p class="nome">${ETICHETTE[nome]} · ${base.modo}</p>` +
      `<p class="valore">${num(base.media, 3)}<small>${u}</small></p>` +
      `<p class="extra">${servito}${Math.max(c.self?.impianti || 0, c.servito?.impianti || 0)} impianti</p>`;
    griglia.appendChild(tile);
  }
}

function mostraEconomici(prezzi, carburante, modo) {
  const dati = prezzi.carburanti[carburante]?.[modo];
  const box = $("economici");
  box.innerHTML = "";
  if (!dati) return;
  const h = document.createElement("h3");
  h.textContent = `Dove costa meno · ${ETICHETTE[carburante]} ${modo}`;
  const ol = document.createElement("ol");
  for (const d of dati.piu_economici) {
    const li = document.createElement("li");
    const testo = document.createElement("span");
    const prezzo = document.createElement("strong");
    prezzo.textContent = `${num(d.prezzo, 3)} ${prezzi.unita[carburante]}`;
    testo.append(prezzo, ` ${d.nome} · ${d.indirizzo}, ${d.comune}`);
    li.appendChild(testo);
    ol.appendChild(li);
  }
  box.append(h, ol);
}

function dataIt(iso) {
  const [a, m, g] = (iso || "").split("-");
  return g ? `${g}/${m}/${a}` : iso;
}

/* ---------- Calcolo ---------- */

function mostraErrore(msg) {
  $("errore").textContent = msg;
  $("errore").hidden = !msg;
}

function aggiornaTotali() {
  if (!ultimoCalcolo) return;
  const { carburante, persone } = ultimoCalcolo;
  const pedaggio = Math.max(0, parseFloat($("pedaggio").value) || 0);
  const totale = carburante + pedaggio;
  $("r-carburante").textContent = euro.format(carburante);
  $("r-totale").textContent = euro.format(totale);
  for (const [id, valore] of [["r-carburante-persona", carburante], ["r-totale-persona", totale]]) {
    $(id).hidden = persone === 1;
    $(id).textContent = `${euro.format(valore / persone)} a testa · ${persone} persone`;
  }
}

$("pedaggio").addEventListener("input", aggiornaTotali);

$("modulo").addEventListener("submit", async (e) => {
  e.preventDefault();
  mostraErrore("");

  const consumo = parseFloat($("consumo").value);
  if (!(consumo > 0)) return mostraErrore("Indica il consumo medio dell'auto.");
  if (!luoghi.partenza) return mostraErrore("Scegli il punto di partenza dall'elenco dei suggerimenti.");
  if (!luoghi.arrivo) return mostraErrore("Scegli il punto di arrivo dall'elenco dei suggerimenti.");

  const carburante = $("carburante").value;
  let modo = document.querySelector('input[name="modo"]:checked').value;
  const ritorno = document.querySelector('input[name="viaggio"]:checked').value === "ritorno";
  const volte = ritorno ? 2 : 1;
  const persone = Math.max(1, parseInt($("persone").value, 10) || 1);

  const bottone = $("calcola");
  bottone.disabled = true;
  bottone.textContent = "Calcolo in corso…";
  try {
    const [rotta, prezzi] = await Promise.all([
      percorso(luoghi.partenza, luoghi.arrivo),
      api(`prezzi.json?t=${Date.now()}`),
    ]);
    mostraPrezzi(prezzi);

    const note = [];
    let dati = prezzi.carburanti[carburante]?.[modo];
    if (!dati) {
      const altro = modo === "self" ? "servito" : "self";
      dati = prezzi.carburanti[carburante]?.[altro];
      if (!dati) throw new Error(`Nessun prezzo disponibile oggi per ${ETICHETTE[carburante]} in provincia di Pescara.`);
      note.push(`Nessun impianto ${modo} per ${ETICHETTE[carburante]}: uso il prezzo ${altro}.`);
      modo = altro;
    }
    mostraEconomici(prezzi, carburante, modo);

    const km = rotta.km * volte;
    const minuti = rotta.minuti * volte;
    const quantita = (km * consumo) / 100;
    const costoCarburante = quantita * dati.media;
    const unitaQ = carburante === "Metano" ? "kg" : "litri";

    // Pedaggi
    const pedaggio = Math.round(stimaPedaggio(rotta.tratte) * volte * 10) / 10;
    $("pedaggio").value = pedaggio.toFixed(2);
    const kmAutostrada = rotta.tratte.reduce((t, x) => t + x.km, 0) * volte;
    $("r-tratte").textContent = rotta.tratte.length
      ? `${num(kmAutostrada, 0)} km in autostrada${ritorno ? " (A/R)" : ""}: ` +
        rotta.tratte.map((t) => `${t.sigla} ${num(t.km * volte, 0)} km${AUTOSTRADE_GRATUITE.has(t.sigla) ? " (gratuita)" : ""}`).join(" · ")
      : "Il percorso non passa per autostrade a pagamento.";

    ultimoCalcolo = { carburante: costoCarburante, persone };
    aggiornaTotali();

    $("r-km").textContent = `${num(km)} km`;
    $("r-durata").textContent = minuti >= 60 ? `${Math.floor(minuti / 60)} h ${minuti % 60} min` : `${minuti} min`;
    $("r-quantita").textContent = `${num(quantita, 1)} ${unitaQ}`;
    $("r-prezzo").textContent = `${num(dati.media, 3)} ${prezzi.unita[carburante]}`;

    const risparmio = quantita * (dati.media - dati.min);
    note.unshift(
      `${ETICHETTE[carburante]} ${modo}: media su ${dati.impianti} impianti, da ${num(dati.min, 3)} a ${num(dati.max, 3)} ${prezzi.unita[carburante]} (prezzi del ${dataIt(prezzi.data_estrazione)}).` +
      (risparmio >= 0.5 ? ` Al distributore più economico risparmieresti circa ${euro.format(risparmio)}.` : "")
    );
    $("r-nota").textContent = note.join(" ");
    $("risultato").hidden = false;
    $("risultato").scrollIntoView({ behavior: "smooth", block: "start" });
  } catch (err) {
    mostraErrore(err.message);
  } finally {
    bottone.disabled = false;
    bottone.textContent = "Calcola il costo";
  }
});

/* ---------- Avvio ---------- */

// All'apertura, ricarica l'ultima auto preferita usata.
const ultimaPreferita = leggiPreferite().sort((a, b) => b.usata - a.usata)[0];
if (ultimaPreferita) usaPreferita(ultimaPreferita.nome);
else mostraPreferite();

caricaAuto().catch((e) => mostraErrore(`Impossibile caricare l'elenco auto: ${e.message}`));
api(`prezzi.json?t=${Date.now()}`).then(mostraPrezzi).catch((e) => {
  $("prezzi-stato").textContent = `Prezzi non disponibili: ${e.message}`;
  $("ticker").innerHTML = '<span class="ticker-vuoto">Prezzi non disponibili al momento</span>';
});
