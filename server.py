#!/usr/bin/env python3
"""Calcolatore costi carburante – server locale.

Solo libreria standard Python (3.9+).

  python3 server.py                  avvia il sito su http://localhost:8000
  python3 server.py --esporta _site  scrive _site/prezzi.json (usato da GitHub Actions)

I prezzi vengono dagli open data MIMIT (Osservaprezzi carburanti). La ricerca degli
indirizzi (Nominatim) e il percorso (OSRM) li chiama direttamente la pagina dal browser.
"""

import csv
import io
import json
import os
import statistics
import sys
import threading
import time
import urllib.error
import urllib.parse
import urllib.request
from http.server import SimpleHTTPRequestHandler, ThreadingHTTPServer

BASE_DIR = os.path.dirname(os.path.abspath(__file__))
STATIC_DIR = os.path.join(BASE_DIR, "static")
AUTO_FILE = os.path.join(BASE_DIR, "data", "auto.json")

PORT = int(os.environ.get("PORT", "8000"))
PROVINCIA = os.environ.get("PROVINCIA", "PE")
USER_AGENT = "calcolatore-carburante/1.0"

URL_PREZZI = "https://www.mimit.gov.it/images/exportCSV/prezzo_alle_8.csv"
URL_IMPIANTI = "https://www.mimit.gov.it/images/exportCSV/anagrafica_impianti_attivi.csv"

# Il MIMIT pubblica i dati una volta al giorno: rileggerli più spesso di così
# restituirebbe gli stessi numeri. Dopo 30 minuti la richiesta successiva li riscarica.
CACHE_PREZZI_SECONDI = 30 * 60

# Alimentazione dell'auto -> nome del carburante nel file MIMIT
CARBURANTI = {
    "benzina": "Benzina",
    "ibrida": "Benzina",
    "diesel": "Gasolio",
    "gpl": "GPL",
    "metano": "Metano",
}


def scarica(url, timeout=60):
    req = urllib.request.Request(url, headers={"User-Agent": USER_AGENT})
    with urllib.request.urlopen(req, timeout=timeout) as resp:
        return resp.read().decode("utf-8", errors="replace")


def leggi_csv_mimit(testo):
    """I CSV MIMIT hanno una prima riga 'Estrazione del AAAA-MM-GG', poi l'intestazione."""
    righe = testo.splitlines()
    data_estrazione = righe[0].replace("Estrazione del", "").strip() if righe else ""
    corpo = "\n".join(righe[1:])
    separatore = "|" if corpo[:500].count("|") >= corpo[:500].count(";") else ";"
    return data_estrazione, csv.DictReader(io.StringIO(corpo), delimiter=separatore)


def numero(valore):
    try:
        return float(str(valore).replace(",", ".").strip())
    except (TypeError, ValueError):
        return None


class CachePrezzi:
    def __init__(self):
        self._lock = threading.Lock()
        self._dati = None
        self._ora = 0.0

    def get(self):
        with self._lock:
            if self._dati is None or time.time() - self._ora > CACHE_PREZZI_SECONDI:
                self._dati = self._calcola()
                self._ora = time.time()
            return self._dati

    def _calcola(self):
        _, impianti_csv = leggi_csv_mimit(scarica(URL_IMPIANTI))
        impianti = {}
        for r in impianti_csv:
            if (r.get("Provincia") or "").strip().upper() == PROVINCIA:
                impianti[(r.get("idImpianto") or "").strip()] = {
                    "nome": (r.get("Bandiera") or r.get("Nome Impianto") or "").strip(),
                    "indirizzo": " ".join((r.get("Indirizzo") or "").split()),
                    "comune": (r.get("Comune") or "").strip().title(),
                }

        data_estrazione, prezzi_csv = leggi_csv_mimit(scarica(URL_PREZZI))
        gruppi = {}  # (carburante, self|servito) -> lista di (prezzo, idImpianto)
        for r in prezzi_csv:
            id_imp = (r.get("idImpianto") or "").strip()
            if id_imp not in impianti:
                continue
            prezzo = numero(r.get("prezzo"))
            if prezzo is None or not 0.3 < prezzo < 5:  # scarta valori palesemente errati
                continue
            carb = (r.get("descCarburante") or "").strip()
            modo = "self" if (r.get("isSelf") or "").strip() == "1" else "servito"
            gruppi.setdefault((carb, modo), []).append((prezzo, id_imp))

        risultato = {}
        for nome_mimit in sorted(set(CARBURANTI.values())):
            risultato[nome_mimit] = {}
            for modo in ("self", "servito"):
                valori = gruppi.get((nome_mimit, modo), [])
                if not valori:
                    continue
                solo_prezzi = [p for p, _ in valori]
                piu_economici = sorted(valori)[:3]
                risultato[nome_mimit][modo] = {
                    "media": round(statistics.mean(solo_prezzi), 3),
                    "mediana": round(statistics.median(solo_prezzi), 3),
                    "min": min(solo_prezzi),
                    "max": max(solo_prezzi),
                    "impianti": len(solo_prezzi),
                    "piu_economici": [dict(prezzo=p, **impianti[i]) for p, i in piu_economici],
                }

        return {
            "provincia": PROVINCIA,
            "data_estrazione": data_estrazione,
            "scaricato_alle": time.strftime("%Y-%m-%d %H:%M"),
            "unita": {"GPL": "€/l", "Metano": "€/kg", "Benzina": "€/l", "Gasolio": "€/l"},
            "carburanti": risultato,
        }


cache_prezzi = CachePrezzi()

class Handler(SimpleHTTPRequestHandler):
    def __init__(self, *args, **kwargs):
        super().__init__(*args, directory=STATIC_DIR, **kwargs)

    def log_message(self, fmt, *args):
        pass  # niente rumore in console

    def _json(self, dati, stato=200):
        corpo = json.dumps(dati, ensure_ascii=False).encode("utf-8")
        self.send_response(stato)
        self.send_header("Content-Type", "application/json; charset=utf-8")
        self.send_header("Content-Length", str(len(corpo)))
        self.end_headers()
        self.wfile.write(corpo)

    def do_GET(self):
        percorso = urllib.parse.urlparse(self.path).path
        try:
            if percorso == "/auto.json":
                with open(AUTO_FILE, encoding="utf-8") as f:
                    return self._json(json.load(f))
            if percorso == "/prezzi.json":
                return self._json(cache_prezzi.get())
        except (urllib.error.URLError, TimeoutError) as e:
            return self._json({"errore": f"Dati del Ministero non raggiungibili: {e}"}, 502)
        return super().do_GET()


def esporta(cartella):
    os.makedirs(cartella, exist_ok=True)
    dati = cache_prezzi.get()
    with open(os.path.join(cartella, "prezzi.json"), "w", encoding="utf-8") as f:
        json.dump(dati, f, ensure_ascii=False)
    impianti = dati["carburanti"].get("Benzina", {}).get("self", {}).get("impianti", 0)
    if not impianti:
        sys.exit("Nessun prezzo trovato: il formato dei file MIMIT potrebbe essere cambiato.")
    print(f"prezzi.json scritto (estrazione {dati['data_estrazione']}, {impianti} impianti benzina self)")


if __name__ == "__main__":
    if len(sys.argv) == 3 and sys.argv[1] == "--esporta":
        esporta(sys.argv[2])
        sys.exit()
    server = ThreadingHTTPServer(("127.0.0.1", PORT), Handler)
    print(f"Calcolatore carburante attivo su http://localhost:{PORT}  (prezzi provincia {PROVINCIA})")
    try:
        server.serve_forever()
    except KeyboardInterrupt:
        pass
