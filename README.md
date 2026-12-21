# Neonix Browser

Browser desktop per Windows in stile gaming: tema scuro, accenti neon, animazioni fluide e **blocco pubblicità integrato** (attivo di default, disattivabile con un clic).

## Avvio rapido

```powershell
npm install
npm start
```

## Creare l'eseguibile

```powershell
npm run build
```

Nella cartella `dist` trovi:

- `Neonix-Setup-1.0.0.exe`: installer, con collegamento sul desktop
- `Neonix-Portable-1.0.0.exe`: versione portatile, non serve installarla

Windows SmartScreen potrebbe avvisarti al primo avvio perché l'eseguibile non è firmato digitalmente: clicca **Ulteriori informazioni → Esegui comunque**.

## Aggiornamenti automatici (GitHub)

Configurazione, una volta sola:

```powershell
winget install GitHub.cli
gh auth login
```

Per pubblicare una nuova versione:

```powershell
npm run release
```

Il comando alza la versione, crea l'installer e lo pubblica nel repository pubblico `neonix-browser` del tuo account GitHub (se non esiste, lo crea).

Ogni Neonix installato con il Setup controlla gli aggiornamenti ogni 2 ore e scarica la nuova versione in background. Quando è pronta compare il pulsante **Aggiorna Neonix**: con un clic si installa e Neonix si riapre con le stesse schede. Se non lo clicchi, l'aggiornamento si installa alla chiusura di Neonix. Puoi controllare anche a mano da Opzioni → Aggiornamenti.

La versione portatile non si aggiorna da sola.

## Funzioni

- **Schede multiple**: trascinale per riordinarle; clic centrale per chiuderle; Ctrl+Shift+T riapre l'ultima chiusa.
- **Suggerimenti mentre scrivi** (barra indirizzi e Nuova scheda): ricerche già fatte, previsioni del motore di ricerca, preferiti e cronologia. Se hai già visitato un sito o fatto una ricerca che inizia così, Neonix la completa per te: Invio la accetta, Tab la conferma e continui a scrivere. Con Maiusc+Canc o la × togli una ricerca dall'elenco. Le previsioni si spengono da Opzioni → Privacy.
- **Scudo anti‑pubblicità** (pulsante con lo scudo accanto alla barra indirizzi):
  - interruttore globale on/off;
  - interruttore "Blocca su questo sito" per disattivarlo solo sul sito aperto;
  - contatore degli elementi bloccati nella pagina e in totale;
  - liste EasyList, EasyList Italia, uBlock Origin, EasyPrivacy e Peter Lowe, aggiornate da sole ogni 3 giorni o con "Aggiorna liste".
- **Blocco finestre e siti pericolosi**: le schede aperte da clic su sfondi, video o link invisibili vengono fermate (i link veri e i pulsanti di accesso o condivisione funzionano). Le pagine intere di reti pubblicitarie, popup e truffe mostrano "Pagina bloccata" con "Apri comunque". I siti devono chiedere il permesso per mandare notifiche. Tutto regolabile dallo Scudo → Finestre e notifiche.
- **Preferiti** (★ o Ctrl+D) con barra dei preferiti; **cronologia** con ricerca; **download** con avanzamento, pausa e annullamento (i file vanno nella cartella Download).
- **Opzioni**: 6 colori neon (compreso RGB animato), motore di ricerca (Google, DuckDuckGo, Bing, Brave, Ecosia), riapertura delle schede all'avvio, animazioni on/off e cancellazione dei dati di navigazione.
- **Prestazioni** (Ctrl+Maiusc+E): RAM e processore di ogni scheda. Le schede non usate da 15 minuti vanno in pausa da sole e si riaprono dove le avevi lasciate.
- **Modalità gioco** (Ctrl+Maiusc+G): mette in pausa le schede, ferma le animazioni e dà la precedenza al gioco.
- **Comandi rapidi** (Ctrl+Spazio): un'unica casella per comandi, schede, preferiti e cronologia.
- **Schede private** (Ctrl+Maiusc+N), **schede fissate**, **schermo diviso**, **video in finestrella** (Ctrl+Maiusc+P) e **schermata della pagina** (Ctrl+Maiusc+S).
- **Ricerca diretta nei siti**: `@yt`, `@twitch`, `@steam`, `@reddit`, `@wiki`, `@amazon`, `@maps`, `@img` seguiti da cosa cercare.
- Trova nella pagina (Ctrl+F), zoom (Ctrl + / − / 0), schermo intero (F11), visore PDF e menu del tasto destro.

## Scorciatoie

| Tasti | Azione |
|---|---|
| Ctrl+T / Ctrl+W | Nuova scheda / chiudi scheda |
| Ctrl+Tab, Ctrl+1…9 | Cambia scheda |
| Ctrl+L | Vai alla barra indirizzi |
| F5 / Ctrl+R | Ricarica |
| Alt+← / Alt+→ | Indietro / avanti |
| Ctrl+D | Aggiungi ai preferiti |
| Ctrl+B / Ctrl+H / Ctrl+J | Preferiti / cronologia / download |
| Ctrl+F | Trova nella pagina |
| F12 | Strumenti per sviluppatori |

## Struttura

- `src/main.js`: processo principale, con adblock (`@ghostery/adblocker-electron`), download, preferiti, cronologia e impostazioni.
- `src/preload.js`: ponte sicuro tra l'interfaccia e il processo principale.
- `src/ui/`: interfaccia (HTML, CSS, JS).
- `build/icon.svg`: logo originale; `npm run icon` rigenera `build/icon.png`.

I dati (impostazioni, preferiti, cronologia, cache delle liste filtri) sono salvati in `%APPDATA%\Neonix`.

## Limiti noti

- Alcuni servizi Google (per esempio l'accesso all'account Google) a volte rifiutano i browser basati su Electron.
- Le estensioni di Chrome non sono supportate.
