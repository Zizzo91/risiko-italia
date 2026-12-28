# Risiko Italia — Web App (PWA, regole Risiko, online)

Gioco di strategia stile **Risiko** ambientato nell'Italia reale: regioni, province e comuni ISTAT (confini al 1° gennaio 2026). Giocabile **solo contro il PC**, **passa e gioca** sullo stesso dispositivo oppure **online tra account diversi** con turni sincronizzati in tempo reale.

## Avvio / test
- Locale: `./start.local.command` → http://localhost:8762
- Test motore: `node scripts/test_engine.js`
- GitHub Pages: pubblica questa cartella come repo `Zizzo91/risiko-italia` (branch `main`, root)
- iPhone: apri il link → Condividi → "Aggiungi a Home Screen" (PWA installabile)

## Struttura
```
Risiko Italia/
├── index.html                  → SPA (5 viste: home, setup, lobby, tutorial, game)
├── css/style.css               → tema "Il Grande Atlante" (navy/oro, vetro, dadi)
├── js/engine.js                → motore puro e deterministico (regole + IA + missioni)
├── js/scope.js                 → caricamento asset + fusione di 2 province vicine
├── js/map.js                   → mappa SVG (zoom, pan, armate, ponti marittimi)
├── js/cloud.js                 → Supabase Auth, lobby, RPC, Realtime
├── js/app.js                   → UI, flusso turni, tutorial, online
├── config/supabase-config.js   → URL + anon key (schema `risiko_it`)
├── db/001_risiko_it_schema.sql → schema dedicato, RLS, RPC, realtime (ADDITIVO)
├── data/                       → 3,5 MB asset ISTAT pre-elaborati (130 scope)
│   ├── catalog.json, cross_adj.json, prov_neighbors.json
│   └── scopes/regioni.json, prov/<reg>.json, com/<prov>.json
├── scripts/build_data.py       → generatore asset da openpolis/geojson-italy 2026.2
├── scripts/test_engine.js      → test partite complete simulate
├── manifest.webmanifest, sw.js, icons/
└── start.local.command
```

## Dati territoriali
- Sorgente: `openpolis/geojson-italy` tag `2026.2` (ISTAT 1 gen 2026, CC-BY), `topojson/limits_IT_all.topo.json`.
- 20 regioni, 110 province, 7.895 comuni; adiacenza esatta da archi TopoJSON condivisi (nessun && approssimato per prossimità).
- Semplificazione Douglas–Peucker sugli archi condivisi (tol `0.00406°`, 123.092 → 78.014 vertici) preserva la topologia.
- Ponti marittimi automatici per componenti sconnesse: Calabria–Sicilia, Lazio–Sardegna (e isole minori nei comuni).
- Gruppi bonus: le 5 ripartizioni ISTAT per le regioni (Nord-Ovest +4, Nord-Est +4, Centro +4, Sud +6, Isole +2); zone connesse bilanciate per province/comuni.
- Valle d'Aosta (1 provincia, 1 comune) è esclusa perché non forma un teatro giocabile.
- Per i comuni si può giocare in **una provincia** oppure in **al massimo due province vicine** (anche di regioni diverse, tramite `cross_adj.json`).

## Regole implementate
- Armate iniziali: 40 / 35 / 30 / 25 / 20 per 2 / 3 / 4 / 5 / 6 giocatori; piazzamento a turno su territori liberi, poi propri.
- Rinforzi: `floor(territori/3)` (min 3) + bonus gruppi completi.
- Carte: mazzo da 44 (14×3 simboli + 2 jolly), valori di scambio 4/6/8/10/12/15 poi +5; scambio **obbligatorio** con ≥5 carte e set valido; 1 carta per turno se si conquista; carte dell'eliminato passano al conquistatore.
- Attacco: fino a 3 dadi vs 2, pareggio alla difesa, trasferimento obbligatorio dopo la conquista, occupazione pacifica dei territori senza armate.
- Fortificazione: 1 per turno tra territori adiacenti dello stesso giocatore, lasciando ≥1 armata.
- Missioni segrete opzionali (obiettivi tarati sul numero di territori e giocatori) + vittoria per dominazione.
- IA: piazzamento su fronti, rinforzi sul confine minacciato, scelta attacchi per probabilità e rapporto forze, fortificazione dalle retrovie.

## Setup Supabase (già applicato al progetto condiviso)
Progetto `gfglazxhxxplhoteaahr` (eu-central-1), **schema dedicato `risiko_it`**:
1. Dashboard → SQL Editor → `db/001_risiko_it_schema.sql` (rieseguibile, **strettamente additivo**: non tocca `public`, `spesa`, `storybook`, `pmtracker` né altri schemi/tabelle esistenti).
2. Lo script aggiorna in modo incrementale `pgrst.db_schemas` leggendo `pg_db_role_setting` e fa `notify pgrst, 'reload config'`.
3. Realtime abilitato solo su `risiko_it.games` e `risiko_it.game_players`.
4. Auth email/password (conferma email gestita da Supabase); RLS consente la lettura solo a chi partecipa o alle stanze in attesa; tutte le scritture passano da RPC `security definer`.

### RPC
| Funzione | Ruolo |
|---|---|
| `create_game(...)` | crea stanza con codice di 6 caratteri, host + eventuali PC |
| `join_game(code, name, color)` | entra in una stanza in attesa, assegna colore libero |
| `start_game(id, state)` | avvia la partita con lo stato iniziale generato dal client |
| `apply_move(id, version, next_state)` | mossa atomica con blocco ottimistico + controllo del turno |
| `leave_game(id)` | abbandona una stanza in attesa |
| `is_member(id)`, `is_host(id)` | helper `security definer` per RLS senza ricorsione |

## Modello di sicurezza
- Nel repo c'è **solo la anon key pubblica**; nessun `service_role` o password (⚠️ `../Config Utility/supabase-secrets.json` non va committato).
- Le carte e le missioni di ciascun giocatore sono mostrate solo nel proprio pannello (nelle partite locali passa-e-gioca si vedono solo quelle del turno corrente).
- Il turno online è verificato lato server dalla RPC `apply_move` tramite `userId`/`isAI` e versione ottimistica; lo stato sul server è l'unica fonte di verità. Non è però una validazione crittografica delle regole: adatto a uso ricreativo tra amici.

## Note tecniche
- Stato del motore serializzabile e RNG deterministico con seed (`mulberry32`): ogni mossa è una funzione pura `applyMove(state, move, scope)` → nuovo stato + `version++`.
- Salvataggio automatico in `localStorage` per le partite locali; le partite online sono persistenti su Supabase.
- Service Worker `network-first` per codice/HTML, `cache-first` per dati e icone; aggiornare `CACHE` in `sw.js` a ogni rilascio.
