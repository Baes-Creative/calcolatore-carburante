# Calcolatore costi carburante

Calcola quanto costa in carburante un tragitto in auto, usando i **prezzi medi del giorno in provincia di Pescara**.

1. Scegli l'auto (marca e motore). Il consumo medio si compila da solo e puoi correggerlo.
2. Inserisci partenza e arrivo (con suggerimenti mentre scrivi).
3. Ottieni distanza, durata e litri necessari, con due totali separati: **solo carburante** e **con autostrada** (pedaggi stimati), anche andata e ritorno e divisi tra più persone.

Le auto che usi spesso si salvano tra le **preferite** (restano nel browser del dispositivo).

## Sul telefono (online)

Il sito è pubblicato con GitHub Pages su <https://baes-creative.github.io/calcolatore-carburante/>.
Aprilo dal telefono e, per averlo come un'app, usa **Condividi → Aggiungi alla schermata Home** (iPhone) o **⋮ → Aggiungi a schermata Home** (Android).

L'automazione [.github/workflows/pubblica.yml](.github/workflows/pubblica.yml) riscarica i prezzi del Ministero più volte al giorno e ripubblica il sito.
Si può avviare anche a mano da GitHub: **Actions → Aggiorna prezzi e pubblica il sito → Run workflow**.
GitHub sospende le automazioni programmate dopo 60 giorni senza modifiche al repository: se succede, riattivala dalla stessa pagina.

## Sul Mac (locale)

Serve solo Python 3.9 o successivo, senza librerie da installare.

```bash
python3 server.py
```

Poi apri <http://localhost:8000>.

Variabili opzionali: `PORT=9000` per cambiare porta, `PROVINCIA=CH` per usare i prezzi di un'altra provincia.

## Da dove arrivano i dati

| Dato | Fonte | Aggiornamento |
|---|---|---|
| Prezzi carburante | Open data del MIMIT, [Osservaprezzi carburanti](https://www.mimit.gov.it/it/open-data/elenco-dataset/carburanti-prezzi-praticati-e-anagrafica-degli-impianti) (`prezzo_alle_8.csv` + anagrafica impianti) | Il Ministero li pubblica ogni giorno. Online vengono riscaricati 5 volte al giorno; in locale a ogni richiesta, con una cache di 30 minuti. |
| Indirizzi → coordinate | Nominatim (OpenStreetMap) | In tempo reale |
| Distanza stradale | OSRM (server pubblico demo) | In tempo reale |
| Pedaggi | Stima dai km percorsi su ogni autostrada (sigle A… del percorso OSRM) × tariffa al km, in [static/app.js](static/app.js) (`TARIFFE_KM`) | Modificabile a mano, anche dalla pagina |
| Consumi auto | [data/auto.json](data/auto.json): valori WLTP indicativi | Modificabile a mano |

Il prezzo usato è la **media** dei prezzi praticati dagli impianti della provincia per quel carburante, self o servito.
Metano in €/kg, gli altri carburanti in €/l. Le auto ibride usano la benzina.

## Aggiungere un'auto

Aggiungi una voce in `data/auto.json`:

```json
{"marca": "Fiat", "modello": "Grande Panda", "versione": "1.2 Hybrid 110 CV", "alimentazione": "ibrida", "consumo": 5.3}
```

`alimentazione` può essere `benzina`, `ibrida`, `diesel`, `gpl` o `metano`. `consumo` è in l/100 km, in kg/100 km per il metano.

## Limiti

- I pedaggi sono una stima: le tariffe reali dipendono dai caselli. Nella pagina l'importo si può correggere.
- I consumi WLTP sono di omologazione: su strada sono spesso più alti del 10–20%.
- Nominatim e OSRM sono servizi pubblici gratuiti, con limiti d'uso: adatti a un uso personale, non a un sito con molto traffico.
- In locale il primo caricamento dei prezzi richiede qualche secondo, perché i file del Ministero pesano circa 7 MB. Online i prezzi sono già pronti.
