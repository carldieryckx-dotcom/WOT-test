# Indie Group – testpagina `/interest` (DGB-20)

**TESTVERSIE, niet openbaar.** Op `carldrx.io/interest` geven klanten aan waar ze in 2027 willen groeien of meer willen investeren. De pagina toont tegelijk dat Indie Group meer is dan een marketing- of webagency (6 domeinen). Ze staat achter dezelfde Cloudflare Access-login en Caddy `forward_auth` als `/marathon`, heeft `noindex, nofollow, noarchive`, staat in geen sitemap en de homepage linkt er niet naar.

| Onderdeel | Waar |
|---|---|
| Pagina | `interest/index.html`, `app.js`, `style.css` (vanilla, geen externe requests) |
| Keuzes (ids) | `interest/options.js`: één bron voor pagina én servervalidatie |
| Beheer | `interest/inzendingen/index.html` + `admin.js`: tabel van alle inzendingen + CSV-knop |
| Huisstijl | `interest/assets/`: logo `indie_black.svg`, Poppins 300/400/500 (woff2, OFL, zie `OFL.txt`) |
| API | `server/src/interest.js`, gekoppeld in `server/src/app.js` |
| Tests | `server/test/interest.test.js` |

## Endpoints (onder `/api/*`: Access-JWT, `cache-control: no-store`, `x-robots-tag: noindex`)

- `POST /api/interest`: één inzending als JSON, max. 16 KB. Strikte validatie (toegelaten ids, lengtes, e-mail, toestemming verplicht, onbekende velden geweigerd). Honeypot-veld `website` ingevuld → stil `200 {"ok":true}`, niets opgeslagen. Rate limit in het geheugen: 5 per 10 minuten per gebruiker, 100 per uur globaal, daarna `429`. Antwoord: `201 {"ok":true}` of `400 {"error":"…"}`.
- `GET /api/interest/submissions`: `{ count, submissions: [...] }`, nieuwste eerst.
- `GET /api/interest/submissions?format=csv`: CSV-download (UTF-8 met BOM). Cellen die beginnen met `=`, `+`, `-`, `@`, tab of CR krijgen een `'` ervoor (geen CSV-injectie).

## Waar staan de gegevens?

Alleen in de SQLite-database van de bestaande service: tabel `interest_submissions` in **`/var/lib/marathon/data.sqlite`** (`$DATA_DIR`). Niet in git, niet in de webroot. Er wordt geen IP-adres en geen user agent bewaard, en de service logt geen inzendingen (ook niet bij fouten). CSV-exports horen niet in de repo (`.gitignore`).

## Inzendingen bekijken

Open `https://carldrx.io/interest/inzendingen/` (na Access-login) of download de CSV via de knop. Op de server kan ook:

```bash
sqlite3 /var/lib/marathon/data.sqlite 'SELECT id, created_at, company FROM interest_submissions ORDER BY id DESC;'
```

## Let op

- Achter Access kan alleen `ALLOWED_EMAIL` de pagina openen en versturen. Voor echte klanten is een aparte, publieke opzet nodig (andere beveiliging, botbescherming). Dat valt buiten deze test.
- De rate limit "per gebruiker" telt per Access-e-mailadres. In deze testopzet is dat één adres.

## Lokaal

`cd server && npm run dev` en open `http://localhost:8788/interest/` (dev-bypass, enkel via loopback).
