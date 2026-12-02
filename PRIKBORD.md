# Prikbord in de lucht

Bezoekers van de Marketingland-site (`/marketingland/`) schrijven met hun naam een bericht van maximaal 180 tekens. Een vliegtuigje trekt het bericht 24 uur lang op een sleepbanner rond, in een cirkel boven het eiland. In de laatste 4 uur vervaagt het, daarna verdwijnt het.

**Vliegtuigjes (`marketingland/sky.js`):** één cirkel (straal 85) rond het eiland op drie vlieghoogtes (50, 63 en 76; alles op het eiland blijft onder 40). Per hoogte 10 plaatsen, de hoogtes schuiven een derde plaats op, zodat vliegtuigjes en banners elkaar niet raken. De banner is een stuk van een cilinder en is van beide kanten leesbaar. Er vliegen maximaal 24 tegelijk: de 8 nieuwste altijd, de andere wisselen elke 2 minuten af (zo komen ook 150 berichten aan bod). Vliegtuigjes vlak voor de camera vervagen. Klik op een banner: de camera vliegt ernaast en vliegt mee tot je zelf draait.

| Onderdeel | Waar |
|---|---|
| Vliegtuigjes, formulier, rekenproef in de browser | `marketingland/sky.js`, knop en dialoog in `marketingland/index.html`, aansturing in `marketingland/main.js` |
| API | `server/src/clouds.js`, geregistreerd in `server/src/app.js` |
| Opslag | SQLite: tabellen `clouds` en `cloud_nonces` (in dezelfde `data.sqlite` als het marathonschema) |
| Tests | `server/test/clouds.test.js` |

## API

| Methode en pad | Toegang | Wat |
|---|---|---|
| `GET /public-api/clouds` | publiek | berichten van de laatste 24 uur, nieuwste eerst |
| `GET /public-api/clouds/challenge` | publiek | ondertekend, eenmalig token + moeilijkheid van de rekenproef |
| `POST /public-api/clouds` | publiek | `{ name, message, token, counter, website }` |
| `DELETE /api/clouds/:id` | Cloudflare Access | bericht verwijderen (moderatie) |

`/public-api` valt bewust buiten `/api`: daar geldt Cloudflare Access niet, en de bestaande afscherming van marathonschema en financiën verandert niet.

## Bescherming tegen bots (zonder captcha)

1. **Token:** het formulier haalt eerst een token op dat de server met HMAC ondertekent. Het is 30 minuten geldig en kan maar één keer gebruikt worden.
2. **Rekenproef (proof of work):** de browser zoekt op de achtergrond een getal waarvoor `sha256(token:getal)` met 16 nulbits begint. Dat kost een browser minder dan een seconde, maar maakt massaal posten duur.
3. **Minimale invultijd:** het token moet minstens 3 seconden oud zijn.
4. **Lokveld:** een verborgen veld `website` dat mensen niet zien. Een bot die het invult, krijgt een "gelukt" terug, maar er wordt niets opgeslagen.
5. **Limieten:** per bezoeker 1 bericht per 2 minuten en 5 per dag. Voor de hele site 60 per uur en maximaal 150 berichten tegelijk.
6. **Inhoud:** naam max 30 en bericht max 180 tekens (emoji tellen als 1), geen links, geen lange reeksen van hetzelfde teken, geen dubbele berichten. Optioneel een lijst verboden woorden in `CLOUD_BLOCKLIST`.

**Privacy:** IP-adressen worden nooit opgeslagen, alleen een HMAC ervan, voor de limieten. Die waarde wordt samen met het bericht na 24 uur gewist.

## Configuratie (optioneel, in `/etc/marathon.env`)

| Variabele | Standaard | Wat |
|---|---|---|
| `CLOUD_SECRET` | willekeurig, bewaard in SQLite | sleutel voor tokens en de HMAC van IP-adressen (min. 32 tekens) |
| `CLOUD_DIFFICULTY` | `16` | aantal nulbits van de rekenproef |
| `CLOUD_BLOCKLIST` | leeg | verboden woorden, gescheiden door komma's |

## Moderatie

Een bericht verwijderen, aangemeld via Cloudflare Access (bv. vanuit de browser-console op carldrx.io):

```js
await fetch('/api/clouds/12', { method: 'DELETE' })
```

Het id staat in `GET /public-api/clouds`.

## Nodig op de server (Grokbot)

- Caddy: voeg aan de bestaande, live config **enkel** het blok `handle /public-api* { reverse_proxy 127.0.0.1:8788 }` toe, vóór de catch-all `handle`. De rest van `server/deploy/Caddyfile.example` is een voorbeeld; de live config heeft extra regels (noindex, robots, blokkades) die moeten blijven.
- Cloudflare Access mag `/public-api` **niet** afschermen. Alleen `/api` en `/marathon` blijven achter Access.
- De limiet per bezoeker gebruikt `CF-Connecting-IP`. Zorg dat de server alleen verkeer via Cloudflare aanneemt, anders kan iemand die header vervalsen.
