# Vacatures rond Kortrijk – `/jobs/`

Privé overzicht van actuele vacatures binnen 20 km van Kortrijk op `carldrx.io/jobs/`, achter dezelfde Cloudflare Access-login als `/finance` en `/marathon`.

> **Privacy:** de echte joblijst hoort **niet** in deze repo, in issues, PR's of commits. Ze staat alleen op de server, buiten de repo.
> Voor tests en lokaal bekijken bestaat enkel `server/test/fixtures/jobs-sample.json` (`"_fixture": "TESTDATA"`, 8 jobs).

| Onderdeel | Waar |
|---|---|
| Pagina | `jobs/index.html`, `app.js`, `filter.js`, `render.js`, `style.css` (pure JS, geen externe requests behalve `GET /api/jobs`; links naar vacatures openen bij de bron) |
| API | `GET /api/jobs` in `server/src/app.js` (dezelfde Node-service als `/api/finance`) |
| Data | JSON-bestand op het pad uit `JOBS_FILE`, standaard **`/var/lib/jobs/jobs.json`** (+ `jobs.csv` ernaast) |
| Scraper | `server/scripts/scrape-jobs.js`, logica in `server/src/jobs/` (`classify.js`, `places.js`, `feed.js`, `robots.js`, `sources.js`, `tourism.js`) |

## Categorieën

| `category` | Wat |
|---|---|
| `administratie` | administratieve functies (administratief medewerker/bediende, onthaal, secretariaat, boekhouding, klantendienst, facturatie, …) |
| `sales` | commerciële salesprofielen (accountmanager, vertegenwoordiger, business developer, inside sales, …); **geen** winkelvloer of kassa |
| `horeca-franchise` | horeca-uitbating via franchise: franchisenemer, uitbater/zaakvoerder van een franchiseconcept, of een HoReCa/Food-formule die in West-Vlaanderen (of heel België) rekruteert |

Classificatie gebeurt op de titel (`classifyTitle` in `server/src/jobs/classify.js`), in volgorde horeca-franchise → sales → administratie. Winkel, kassa, slager-verkoper, magazijn en dergelijke vallen weg.

## Ervaring in toerisme

Los van de categorie krijgt elke job `toerisme: true` als de vacature **concrete ervaring of een achtergrond in de toeristische sector** vraagt (`detectTourism` in `server/src/jobs/tourism.js`, issues #29 en #31). De heuristiek (NL/FR/EN):

1. **Bekende valse treffers eerst wegfilteren:** travel expenses/allowance, willing to travel, travel as required, business travel, reiskosten, verplaatsingsvergoeding, frais de déplacement, hôtel de ville, straatnamen (Hotelstraat, rue de l'Hôtel), hotelovernachtingen, hotel op kosten van de werkgever of als verblijf tijdens een opleiding, incoming calls/goods/orders, …
2. **Sectortermen (smal):** toerisme/toeristisch/toerismesector, tourism(e)/touristique/tourist, hospitality, hotel/hotelsector/hôtellerie. **Nooit een trigger op zich:** travel, reis/reizen, reisbureau, reisagent, reisorganisator, reisplanner, groepsreizen, transport, cruise (travel is jezelf verplaatsen, geen sector), recreatie (bv. fitness of maaltijden op het bedrijf) en **horeca**.
3. **Ervaringseis:** de sectorterm moet bij een ervarings- of achtergrondwoord horen, in **dezelfde zin**:
   - eerst het ervaringswoord, dan een voorzetsel en de term (max. ±90 tekens): „ervaring in de toeristische sector”, „achtergrond in toerisme”, „ervaring binnen de eventsector of toerisme”, „ervaring in een gelijkaardige functie binnen onthaal, receptie of hospitality”, „ervaring in een hotel”, „expérience dans le tourisme”, „experience in the hospitality industry”;
   - of de term vlak vóór het ervaringswoord: „hotelervaring”, „tourism experience”, „toeristische ervaring”.

   Ervaringswoorden: ervaring, werkervaring, ervaren, achtergrond, gewerkt/werkte · experience(d), background, worked/working · expérience, expérimenté, issu du secteur. **Geen** ervaringswoord: diploma, bachelor/master, opleiding, studies, affiniteit, interesse, passie, kennis van. Staat zo'n woord tussen het ervaringswoord en de term („commerciële achtergrond of affiniteit met toerisme”, „diploma (… Toerisme …) of gelijkwaardig door ervaring”), dan telt de term niet. **Een diploma of studierichting toerisme alleen telt dus niet.** Zegt de zin dat er geen ervaring nodig is („geen ervaring vereist”, „no experience needed”, „pas d'expérience”), dan telt hij evenmin.
4. **Titel:** wordt op dezelfde manier gescand. De functie alleen („Hotel receptionist”, „Group Travel Planner”, „Reisadviseur”) telt **niet**; alleen een titel die de ervaringseis zelf formuleert („Receptionist met ervaring in hotel”).
5. Een bedrijf dat zelf in het toerisme actief is („Wij zijn een reisbureau”) zonder gevraagde ervaring telt niet.

Niet foutloos, wel verdedigbaar en getest (`server/test/jobs-tourism.test.js`, alleen verzonnen zinnen en korte zinsneden, nooit volledige vacatureteksten). `toerisme_snippet` bevat de zin die de vlag zette (max. ±160 tekens), of `Titel: …`. De volledige vacaturetekst wordt nooit bewaard of gelogd.

## API: `GET /api/jobs`

- Alleen met een geldige Cloudflare Access-login (`ALLOWED_EMAIL`). Het DRX-Bearer-token werkt hier **niet** (`403`).
- Geeft de inhoud van `JOBS_FILE` byte voor byte terug. Het bestand wordt bij **elk** verzoek opnieuw gelezen, niets wordt gecachet.
- Headers: `Cache-Control: private, no-store`, `X-Robots-Tag: noindex`.

| Status | Wanneer |
|---|---|
| `200` | JSON-inhoud van het bestand |
| `401` / `403` | niet aangemeld / ander account / DRX-token |
| `404` | bestand ontbreekt (`Nog geen vacatures beschikbaar`) |
| `502` | geen geldige JSON of geen `jobs[]` |
| `500` | bestand niet leesbaar (bv. rechten) |

De inhoud van het bestand komt nooit in het log of in een foutmelding.

## Schema

```
{
  scraped_at: ISO-8601 (Europe/Brussels),
  origin: { city: 'Kortrijk', lat: 50.8276429, lon: 3.2659884, radius_km: 20, distance_method },
  categories: ['administratie', 'sales', 'horeca-franchise'],
  counts: { total, administratie, sales, 'horeca-franchise' },
  sources: [ { name, url, status: 'ok'|'skipped'|'error', jobs?, note?, … } ],   // bronnenrapport
  jobs: [ {
    id, title, company, location,
    distance_km: number | null,        // haversine vanaf stadscentrum Kortrijk, ≤ 20,0; null = regionaal
    category, contract_type: string | null, source, url,
    date_posted: ISO-8601 | null, scraped_at,
    toerisme: boolean,                 // ervaring/achtergrond in toerisme gevraagd (zie hierboven)
    toerisme_snippet: string | null    // korte zinsnede (≤ 200 tekens) die de vlag verklaart; null als toerisme false is
  } ]
}
```

- Alle job-velden hierboven zijn verplicht (eventueel `null` waar aangegeven). Extra velden negeert de pagina.
- `distance_km: null` alleen voor regionale franchise-opportuniteiten zonder vaste plaats; `location` is dan bv. `"West-Vlaanderen"`.
- De pagina toont alleen jobs met een `http(s)`-URL; alle tekst gaat ge-escaped de DOM in.
- Een feed van vóór de toerisme-velden blijft werken op de pagina: een ontbrekende `toerisme` geldt als `false`.
- `jobs.csv` heeft dezelfde kolommen, dus ook `toerisme` (`true`/`false`) en `toerisme_snippet`.

## Pagina

- Filters: categorie (ook via de tegels bovenaan), gemeente, max. afstand (0–20 km), regionaal aan/uit, **alleen ervaring toerisme** aan/uit (standaard uit = alle jobs; met het aantal binnen de andere filters), contracttype, bron, zoeken op titel/bedrijf, sorteren (**standaard nieuwste eerst** op `date_posted`, jobs zonder datum achteraan; ook dichtst bij of titel).
- Filters staan in de URL-hash (bv. `/jobs/#cat=sales&km=10`, `/jobs/#toerisme=1` of `/jobs/#sort=afstand`), dus een gefilterde weergave is te bookmarken. Standaardwaarden blijven uit de hash: zonder `sort=` is het nieuwste eerst. De hash gaat nooit naar de server.
- Per job: titel (link naar de bron), bedrijf, gemeente, afstand, categorie, contracttype, bron, datum geplaatst. Jobs met `toerisme: true` krijgen een badge **Toerisme** en eronder de zinsnede uit `toerisme_snippet` (ge-escaped).
- Onderaan: het bronnenrapport van de laatste scrape.

## Scraper

```bash
cd server
node scripts/scrape-jobs.js                     # schrijft $JOBS_FILE (of /var/lib/jobs/jobs.json) + jobs.csv
node scripts/scrape-jobs.js --dry-run           # alleen tellen en bronnenrapport tonen
node scripts/scrape-jobs.js --out /tmp/x/jobs.json --no-csv --no-verify --max-pages 5
```

- **Stateless:** geen login, geen sessie, geen cookies, geen secrets, geen cache. Elke run bouwt het bestand volledig opnieuw op.
- **Schrijven:** atomair (tijdelijk bestand + `rename`, rechten `640`). Mappen met de naam `build`, `dist`, `out` of `.cache` worden geweigerd. Vindt een run **geen enkele** job (bv. VDAB onbereikbaar), dan blijft het bestaande bestand staan en is de exitcode `2`.
- **robots.txt:** per host opgehaald en voor elk pad gecontroleerd. Verboden paden worden overgeslagen en in `sources` gemeld, nooit geforceerd. Is robots.txt onbereikbaar (5xx/netwerk), dan wordt die host overgeslagen.
- **Toerisme:** geen extra verzoeken. VDAB: de tekst komt uit dezelfde detail-response als de bestaanscontrole (`vdabDetailText`: alle tekstvelden behalve id's, URL's, datums en contactgegevens); met `--no-verify` wordt alleen de titel gescand. Franchise.be: `Description` uit de zoek-API. Merkpagina's: de paginatekst die al opgehaald wordt. Het bronnenrapport van VDAB telt het aantal treffers (`toerisme`).
- **Dedupe:** op URL (host zonder `www`, pad, hoofdletterongevoelig) en op (titel, bedrijf, gemeente). Volgorde: VDAB, Franchise.be, merkpagina's.
- **Duur:** ongeveer 20–40 minuten (VDAB antwoordt traag, 500 ms pauze vóór elk verzoek, max. 2 tegelijk bij de controle; redirects worden per stap tegen robots.txt gecontroleerd).

### Bronnen

| Bron | Hoe |
|---|---|
| VDAB | publieke frontend-zoek-API `POST https://www.vdab.be/rest/vindeenjob/v4/vacatureLight/zoek` met `locatieCriteria` (geo Kortrijk, straal 20 km) en zoektermen per categorie (`VDAB_KEYWORDS` in `sources.js`). `/rest/` staat niet in robots.txt Disallow; `/api/vindeenjob/` wel en wordt niet gebruikt. Het locatiefilter van VDAB wordt niet vertrouwd: elke job wordt nagefilterd op de gemeentelijst (`places.js`) + haversine ≤ 20 km. Bestaan gecontroleerd via `GET /rest/vindeenjob/v4/vacatures/{id}` (`status: "ACTIEF"`); de HTML-pagina is een Angular-shell en geeft altijd 200. |
| Franchise.be | publieke `GET /api/search/ontags?skip=&take=` (de API geeft een venster van max. 500 items, formules eerst). Alleen `franchiseDetail` met sector HoReCa of Food en regio West-Vlaanderen of heel België. Bestaan gecontroleerd via HTTP 200. |
| Merkpagina's | `BRAND_PAGES` in `sources.js` (nu Barouche en Kingribs), alleen als robots.txt het toelaat en de pagina HTTP 200 geeft. |
| Overgeslagen | Jobat (Cloudflare 403), Indeed (Security Check 403), StepStone (HTTP/2-fout + timeout), Jobs.be (TLS-fout), Talent.com en LinkedIn (robots.txt). Staan als `skipped` in `sources`. |

`vej-key-monitor` is een publieke constante uit de VDAB-JS-bundle, **geen secret**. De scraper leest ze bij elke run uit de live bundle (`main-*.js`). Roteert of verhuist ze, dan kan `VDAB_KEY_MONITOR=<waarde>` in de omgeving tijdelijk de waarde geven, of past men `extractVdabKey` aan.

### Gemeentelijst

`server/src/jobs/places.js` bevat de (deel)gemeenten binnen 20,0 km hemelsbreed van het stadscentrum van Kortrijk (50.8276429, 3.2659884), met coördinaten van OpenStreetMap Nominatim (eenmalig opgezocht, zodat de scraper geen geocoding-verzoeken doet). Daardoor vallen o.a. Waregem (13,4 km), Menen, Izegem, Roeselare (16,4 km), Tielt (19,7 km) en Moeskroen binnen de zone; Ieper, Oudenaarde en Kruisem vallen erbuiten. Franse en Nederlandse namen zijn aliassen (Mouscron → Moeskroen). `Regio Kortrijk` krijgt de afstand van Kortrijk.

## Server (DRX)

- Maak de map en geef de service leesrechten, bv.
  ```bash
  sudo install -d -m 750 -o root -g marathon /var/lib/jobs
  ```
  Het bestand (en `jobs.csv`) moet leesbaar zijn voor `marathon` (`chgrp marathon … && chmod 640 …`). Een ander pad kan met `JOBS_FILE=` in `/etc/marathon.env`.
- Scraper periodiek draaien (bv. dagelijks via cron of een systemd-timer) als een gebruiker die in `/var/lib/jobs` mag schrijven, met `JOBS_FILE` gezet of `--out`. Node 22 is voldoende, er zijn geen extra packages nodig.
- Caddy: `/jobs*` met `forward_auth` naar `/api/auth-check` en headers `Cache-Control "private, no-store"` / `X-Robots-Tag "noindex"`, zoals `/marathon*`. `/api*` loopt al naar de service.
- Cloudflare Access: `/jobs` (en `/api/jobs`, valt onder `/api`) in de Access-applicatie, alleen `ALLOWED_EMAIL`.
- `/jobs` staat in geen enkele sitemap of link op de publieke site; `*.md` moet verborgen blijven in de webroot.

## Lokaal bekijken met de testdata

```bash
cd server
npm install
npm run dev:jobs      # http://localhost:8788/jobs/ zonder login, met test/fixtures/jobs-sample.json
npm test
```
