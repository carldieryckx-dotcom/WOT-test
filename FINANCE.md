# Financieel overzicht – `/finance/`

Privé financieel overzicht op `carldrx.io/finance/`, achter dezelfde Cloudflare Access-login als `/marathon`.

> **Privacy:** echte financiële gegevens horen **nooit** in deze repo, in issues, PR's, commits of de publieke webroot.
> De echte data staat alleen op de server, buiten de repo, en wordt door DRX bijgehouden.
> Voor tests en lokaal bekijken bestaat enkel `server/test/fixtures/finance-sample.json` (`"_fixture": "VERZONNEN TESTDATA"`).

| Onderdeel | Waar |
|---|---|
| Pagina | `finance/index.html`, `app.js`, `networth.js`, `style.css` (pure JS + SVG, geen externe requests behalve `/api/finance` en `/api/finance/balances`) |
| API | `GET /api/finance` en `POST /api/finance/balances` in `server/src/app.js`, merge in `server/src/finance.js` (dezelfde Node-service als de marathon-API) |
| Data | JSON-bestand op het pad uit `FINANCE_FILE`, standaard `/var/lib/finance/site-finance.json` (ochtendexport) |
| Manuele saldi | SQLite-tabel `manual_balances` in dezelfde database als de marathon (`$DATA_DIR/data.sqlite`), nooit in de repo |

## API: `GET /api/finance`

- Alleen met een geldige Cloudflare Access-login (`ALLOWED_EMAIL`), net als de marathon-API. Het DRX-Bearer-token werkt hier **niet** (`403`).
- Geeft de inhoud van `FINANCE_FILE` terug, met de manuele saldi uit SQLite erover gemerged (zie *Merge* hieronder). Zonder SQLite-rijen is het antwoord byte voor byte het bestand, zoals vroeger. Het bestand wordt bij **elk** verzoek opnieuw gelezen, niets wordt gecachet, en het bestand op schijf wordt nooit aangepast.
- `accounts[]` uit het bestand gaat ongewijzigd mee.
- Headers: `Cache-Control: private, no-store`, `X-Robots-Tag: noindex`.

| Status | Wanneer |
|---|---|
| `200` | JSON-inhoud van het bestand |
| `401` / `403` | niet aangemeld / ander account |
| `404` | bestand ontbreekt (`Nog geen financiële gegevens beschikbaar`) |
| `502` | bestand is geen geldige JSON |
| `500` | bestand niet leesbaar (bv. rechten) |

De inhoud van het bestand wordt nooit gelogd en komt nooit in een foutmelding; in het log staat hooguit de foutcode (bv. `EACCES`).

## API: `POST /api/finance/balances`

Manueel saldo voor een rekening op een datum (rekeningen zonder bankkoppeling). Het formulier *Saldo invoeren* op `/finance` gebruikt deze route en haalt daarna `GET /api/finance` opnieuw op (`cache: 'no-store'`).

- Zelfde toegang als `GET /api/finance`: alleen Cloudflare Access (`ALLOWED_EMAIL`). Het DRX-Bearer-token geeft `403`. Verzoeken van een andere site (`Origin`) worden geweigerd.
- Headers: `Cache-Control: private, no-store`, `X-Robots-Tag: noindex`.
- Body (JSON): één object of een array (max. 100) van
  ```
  { account_id: string, date: 'YYYY-MM-DD', amount: number }
  ```
  - `account_id`: niet leeg, max. 100 tekens, en een **manuele** rekening uit het huidige bestand: een `accounts[].id` met `source: "manual"` (heeft geen enkel item een `source`, dan telt elk `accounts[].id`). Zonder `accounts[]`: een sleutel in `networth[].parts`. Bankrekeningen (`source: "bank"`) en `gekoppeld` geven `400`.
  - `date`: geldige kalenderdatum `YYYY-MM-DD`.
  - `amount`: eindig getal in euro (JSON-getal, geen tekst), afgerond op centen. Negatief mag (schuld).
- Upsert op `(account_id, date)`: een tweede saldo voor dezelfde rekening en datum vervangt het eerste. Een array wordt in één transactie opgeslagen: is één item ongeldig, dan wordt niets opgeslagen.
- Antwoord `200`: `{ saved: [ { account_id, date, updated_at } ] }`. Bedragen worden niet teruggestuurd.

| Status | Wanneer |
|---|---|
| `200` | opgeslagen |
| `400` | ongeldige JSON, ontbrekend of ongeldig veld, geen manuele rekening (de melding noemt alleen het veld, nooit de waarde) |
| `401` / `403` | niet aangemeld / ander account / DRX-token / andere site |
| `404` / `502` / `500` | `FINANCE_FILE` ontbreekt / is geen geldige JSON / is niet leesbaar (nodig om de rekening te controleren) |

Bedragen, rekeningnummers en de inhoud van `FINANCE_FILE` worden nooit gelogd.

### Tabel `manual_balances`

```
manual_balances (
  account_id TEXT NOT NULL,   -- accounts[].id (source manual) of een parts-sleutel
  date       TEXT NOT NULL,   -- YYYY-MM-DD
  amount     REAL NOT NULL,   -- euro
  updated_at TEXT NOT NULL,   -- ISO-tijdstip (UTC) van het laatste schrijven
  PRIMARY KEY (account_id, date)
)
```

De tabel wordt bij het starten van de service aangemaakt (`CREATE TABLE IF NOT EXISTS`), zoals `kv` en `runs`.

### Merge in `GET /api/finance`

De merge gebeurt in het geheugen bij elk verzoek (`mergeManualBalances` in `server/src/finance.js`).

| Stap | Regel |
|---|---|
| Maand | `date` afgekapt tot `YYYY-MM` |
| Meerdere saldi in één maand | per rekening telt alleen het saldo met de laatste `date` (zelfde datum: laatste `updated_at`) |
| Bestand heeft een waarde voor `parts[account_id]` in die maand | SQLite wint alleen als `updated_at` **later** is dan `updated` van het bestand. Ontbreekt `updated` of is het ongeldig, dan wint SQLite. |
| Bestand heeft geen waarde voor die rekening in die maand | de SQLite-waarde wordt toegevoegd (er is niets om tegen te vergelijken) |
| `total` | `total' = total - oude waarde + nieuwe waarde` (dus `total - som(oude parts) + som(gemergede parts)`): de rest buiten `parts` blijft behouden |
| Geen `networth[]`-item voor die maand | nieuw item `{ month, total: som van de SQLite-delen, estimated: false, parts }`, `networth[]` daarna gesorteerd op maand |

Gevolg: een manueel saldo blijft zichtbaar tot de ochtendexport voor die maand een nieuwere waarde levert.

## Schema

Alle velden behalve `updated`, `period` en `months` mogen ontbreken of leeg zijn.

```
{
  updated: ISO-timestamp,
  period: { from: 'YYYY-MM-DD', to: 'YYYY-MM-DD' },
  months: [ { month: 'YYYY-MM', income, spending, net,
              byCategory: { income: { <categorie>: bedrag }, spending: { <categorie>: bedrag } } } ],
  transactions: [ { date, month, account, amount, type: 'income'|'spending'|'excluded', category, counterparty } ],
  payments: [ { title, payee, amount, due, status } ],
  subscriptions: [ { name, category, amount, interval, lastSeen } ],
  accounts: [ { id, name, type, institution, source: 'bank'|'manual' } ],
  networth: [ { month, total, estimated, parts: { <account-id>: bedrag, … } } ]
}
```

- `months[]`: `income`, `spending` en alle `byCategory`-waarden zijn **positieve** totalen; `net = income - spending`.
- `transactions[].amount` volgt het teken van de bank: uitgaven negatief, inkomsten positief.
- `type: 'excluded'` (interne overschrijvingen, spaarbewegingen) telt niet mee in totalen en grafieken; de lijst toont ze enkel met de schakelaar *Uitgesloten tonen*.
- `networth[].parts`: willekeurig veel delen met willekeurige sleutels; de pagina tekent en tabuleert ze allemaal. Ontbreekt `parts`, dan toont de pagina alleen het totaal.
- `accounts[]` (optioneel): catalogus van rekeningen. `id` komt overeen met een sleutel in `parts`; `name` is het label, `type` en `institution` verschijnen als extra uitleg (tooltip, formulier). Zonder `accounts[]`-item is de sleutel zelf het label.
  - `source`: `bank` (gekoppelde bankrekening, saldo komt uit de bankkoppeling) of `manual` (saldo wordt manueel ingevoerd).
  - Het invoerformulier toont alleen rekeningen met `source: "manual"`. Heeft geen enkel item een `source` (oudere export), dan alle items. Zonder `accounts[]`: de unie van alle `parts`-sleutels. `gekoppeld` is nooit kiesbaar.
- Huidige `parts`-sleutels in de export: `belfius-spaar`, `aandelen`, `bolero` (manuele rekeningen) en `gekoppeld`. De oude sleutel `spaar` bestaat niet meer (vervangen door `belfius-spaar`).
  - `gekoppeld` is **geen rekening**: het staat niet in `accounts[]` en hoort niet in het formulier of in `POST /api/finance/balances`. Het is het verzamelde saldo van de gekoppelde bankrekeningen. De pagina tekent het als deel, met de sleutel als label.
- In de huidige export tellen de `parts` (inclusief `gekoppeld`) op tot `total`. Het schema eist dat niet: `total` mag ook iets bevatten dat niet in `parts` staat, en de merge-regel voor `total` houdt die rest aan (nu 0 zolang niemand een deel overschrijft). De pagina toont het totaal en de delen apart. `estimated: true` = teruggerekend (open bolletje + stippellijn).
- `payments.status`: `open`, `betaald` of `onbekend`. Open betalingen met een vervaldag vóór vandaag (Brussel) worden als achterstallig gemarkeerd.
- `subscriptions.interval`: `wekelijks`, `tweewekelijks`, `maandelijks`, `tweemaandelijks`, `driemaandelijks` (of `kwartaal`/`trimestrieel`), `halfjaarlijks`, `jaarlijks`. Andere waarden tellen niet mee in het maandtotaal.

### Later: `manual-accounts.json` (buiten deze repo)

Ter documentatie van de velden: het formaat waarmee manuele saldi later naar de box gesynchroniseerd kunnen worden. Deze repo leest of schrijft dit bestand niet.

```
{
  accounts: [ { id, name, type, institution, source } ],
  balances: [ { accountId, date: 'YYYY-MM-DD', amount, reportedAt: ISO-timestamp, estimated: boolean } ]
}
```

`accountId` komt overeen met `accounts[].id` van een manuele rekening (en met `manual_balances.account_id`).

## Server (DRX)

- Zet het bestand klaar in `/var/lib/finance/site-finance.json` (of zet `FINANCE_FILE=` in `/etc/marathon.env`). De service draait als gebruiker `marathon` met `ProtectSystem=strict`: lezen mag, maar het bestand en de map moeten leesbaar zijn voor `marathon`, bv.
  ```bash
  sudo install -d -m 750 -o root -g marathon /var/lib/finance
  sudo chgrp marathon /var/lib/finance/site-finance.json && sudo chmod 640 /var/lib/finance/site-finance.json
  ```
  Aanpassingen aan `marathon.service` zijn niet nodig.
- Caddy: voeg `/finance*` toe met `forward_auth` naar `/api/auth-check`, zoals `/marathon*`, en neem `/finance` op in de Cloudflare Access-applicatie. `/api*` loopt al naar de service.
- `*.md` (dus ook dit bestand) moet verborgen blijven in de webroot (`hide … *.md` in `file_server`).

## Lokaal bekijken met de verzonnen data

```bash
cd server
npm install
npm run dev:finance      # http://localhost:8788/finance/ zonder login, met test/fixtures/finance-sample.json
npm test
```

Manuele saldi die je lokaal invoert, komen in `server/data/data.sqlite` (genegeerd door git). Tests gebruiken een database in het geheugen en alleen verzonnen bedragen.
