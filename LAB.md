# Lab: carldrx.io/lab

Een experimentele, minimalistische pagina met één tekst, die Carl vanuit de Claude-app vult via een eigen MCP-connector.

- **Pagina:** `https://carldrx.io/lab` toont één tekstblok, gecentreerd, als platte tekst (HTML en markdown worden niet uitgevoerd, regeleinden blijven). Geen externe scripts of requests, licht/donker volgt `prefers-color-scheme`. Publiek leesbaar maar niet indexeerbaar (`X-Robots-Tag`, `<meta name="robots">`, `Cache-Control: no-store`) en er linkt niets naartoe. Geen tekst: een rustig streepje.
- **Beweeg (iPhone als afstandsbediening):** `https://carldrx.io/lab/beweeg` (ook `/lab/beweeg/`) toont dezelfde tekst groot, wit op zwart en stil. Kantel je de iPhone, dan beweegt de tekst op `/lab` (bv. open op de laptop) live mee naar links/rechts. Zie [Beweeg](#beweeg-iphone-als-afstandsbediening).
- **Pong:** `https://carldrx.io/pong` op de laptop: kies **1 speler** (tegen de computer, één QR-code) of **2 spelers** (twee QR-codes, links en rechts); elke iPhone scant zijn QR en wordt een racket. Zie [Pong](#pong-laptop--iphone-via-qr).
- **Connector:** `https://carldrx.io/mcp/<geheim>` is een MCP-server (Streamable HTTP, JSON-RPC over `POST`, antwoord in `application/json`) met twee tools:
  - `set_text(text)`: vervangt de tekst; lege string wist de pagina.
  - `get_text()`: geeft de huidige tekst terug.
- **Live:** laat het tabblad op `/lab` gewoon open. Zodra `set_text` slaagt, verschijnt de nieuwe tekst vanzelf met een typmachine-effect, zonder te verversen. Zie [Live updates](#live-updates) en [Typmachine-effect](#typmachine-effect).
- **Opslag:** één bestand `${LAB_DATA_DIR:-/var/lib/lab}/text.txt`, buiten de repo en de webroot, atomair geschreven (tijdelijk bestand + rename).
- **Regels voor de tekst:** maximaal **2000 Unicode-tekens** (code points, dus een emoji telt als 1; geen bytes). Control characters behalve regeleinde en tab worden verwijderd, de uiteinden getrimd. Te lang: de tool geeft een foutmelding en er verandert niets.

## Live updates

- `GET /lab/events` is een Server-Sent Events-stream (publiek, geen auth: alleen de tekst die toch al op `/lab` staat). Formaat:
  ```
  retry: 3000
  event: text
  data: {"text":"Goedemorgen\nwereld"}

  event: tilt
  data: {"gamma":12.3}

  : ping
  ```
  Het eerste event na elke (her)verbinding is de huidige tekst (`""` = lege pagina); daarna één `text`-event per geslaagde `set_text`. Daarnaast `tilt`-events van de iPhone-afstandsbediening (zie [Beweeg](#beweeg-iphone-als-afstandsbediening)): `gamma` in graden, begrensd tot [-90, 90], 1 decimaal; niet opnieuw gestuurd bij (her)verbinden. Clients die `tilt` negeren, blijven gewoon werken. De JSON staat op één regel; `<`, `>` en `&` staan erin als `\u003c`, `\u003e`, `\u0026`. Elke 25 s een `: ping`-comment, zodat Cloudflare (idle-timeout 100 s) de verbinding openhoudt.
- Headers: `text/event-stream; charset=utf-8`, `Cache-Control: no-store`, `X-Robots-Tag: noindex`, `Connection: keep-alive`, `X-Accel-Buffering: no`.
- Maximaal 50 gelijktijdige streams; daarboven `503` met `Retry-After: 30`. Een client die wegvalt, geeft zijn plek meteen vrij; een client die niet bijhoudt (>64 KB in de wachtrij), wordt afgesloten. Alleen `GET` (`HEAD`/`POST` → `405`).
- `GET /lab/text` geeft `{"text":"..."}` (`no-store`, `noindex`): de terugvaloptie voor de pagina.
- De pagina heeft één klein inline script (`EventSource('/lab/events')`) dat de tekst via `textContent` zet, nooit als HTML (met het typmachine-effect, zie hieronder). Valt de stream definitief weg (bv. `503`) of faalt hij drie keer na elkaar, dan pollt de pagina elke 8 s `/lab/text` en probeert ze na 30 s opnieuw SSE; zodra SSE weer werkt, stopt het pollen.
- CSP van `/lab`: `default-src 'none'; style-src 'unsafe-inline'; script-src 'nonce-<per response>'; connect-src 'self'; base-uri 'none'; form-action 'none'; frame-ancestors 'none'`. Het script draait via een nonce die per response nieuw is, dus geen `'unsafe-inline'` voor scripts.
- **Kanteling op `/lab`:** het script luistert op dezelfde `EventSource` ook naar `tilt` en verschuift het tekstblok (`<main>`) met `translate3d`: `gamma × 5` px, low-pass (`0.8 × vorige + 0.2 × doel`), in `requestAnimationFrame`, begrensd zodat de tekst op het scherm blijft. Alleen de `transform` verandert; de typmachine en `textContent` blijven ongemoeid. Ongeveer 1 s geen `tilt`: rustig terugveren naar het midden (ease-out, geen sprong), daarna stopt de animatielus. `prefers-reduced-motion`: geen verschuiving.
- Logs: `lab-mcp GET events 200` (één regel per stream, bij het sluiten) en `lab-mcp GET text 200`.

## Typmachine-effect

- **Nieuwe tekst** (SSE-event of poll): de zichtbare tekst wordt teken voor teken gewist (backspace), daarna wordt de nieuwe tekst teken voor teken getypt.
- **Eerste load:** het script maakt de server-tekst meteen leeg (zelfde tick, geen flits) en typt hem in. Zonder JavaScript blijft gewoon de server-tekst staan.
- **Tempo:** typen 50 ms per teken, wissen 25 ms. Per fase hooguit ~3 s: bij lange tekst gaat het tempo evenredig omhoog (heel snel tempo: meerdere tekens per frame van 16 ms). Tekens zijn Unicode-codepunten, een emoji is één aanslag.
- **Afbreken:** komt er een nieuwere tekst terwijl er nog getypt of gewist wordt, dan wist de pagina vanaf wat er op dat moment staat en typt ze alleen de nieuwste tekst. Geen wachtrij van tussenliggende teksten; dezelfde tekst opnieuw doet niets.
- **Lege staat:** het streepje is de eindstaat, niet getypt. Inhoud → leeg: backspace tot leeg, dan het streepje. Leeg → inhoud: streepje weg, dan typen.
- **Cursor:** een dun streepje via CSS `main.tw::after` (dus geen extra node en niet in `textContent`). Vast tijdens typen/wissen, rustig knipperend als de tekst klaar is, niet bij het lege streepje. `aria-busy` staat aan zolang de animatie loopt.
- **`prefers-reduced-motion: reduce`:** geen animatie, geen cursor: de tekst wisselt meteen. Wordt live gecontroleerd bij elke wissel. De vroegere fade is weg.
- **Code:** de kern zit DOM-vrij in `server/src/lab/typewriter.js` (`createTypewriter`, timers en render geïnjecteerd) en wordt via `toString()` in het inline script gezet (dus nog altijd geen externe scripts, CSP met nonce ongewijzigd). Tests: `server/test/lab-typewriter.test.js`, met een nep-klok en het echte pagina-script tegen een mini-DOM.

## Beweeg (iPhone als afstandsbediening)

- **URL:** `https://carldrx.io/lab/beweeg` (of `/lab/beweeg/`). Bedoeld voor iPhone/Safari in portrait. Op de pagina staat alleen de tekst (stil) en, na Start, een klein wit puntje op een dun lijntje: geen titel, uitleg of nav.
- **Start:** onderaan één kleine knop `Start`. Tik erop: Safari vraagt toestemming voor beweging en richting (`DeviceOrientationEvent.requestPermission`, kan alleen na een tik). Bij **Sta toe** verdwijnt de knop en verschijnt het puntje. Geweigerd, fout of geen sensor: knop weg, geen puntje, geen POST, tekst blijft staan, geen melding. Toestemming per bezoek opnieuw; eerder geweigerd in Safari: herlaad de pagina of reset via de Safari-instellingen van de site.
- **Puntje (waterpas):** beweegt links/rechts mee met de gefilterde `gamma` (90° = rand van het lijntje). Zo zie je dat de telefoon kanteling oppikt en doorstuurt. De tekst op de telefoon beweegt niet meer.
- **Verzenden:** `gamma` met een low-pass (`0.8 × vorige + 0.2 × nieuw`), in `requestAnimationFrame` (niet per ruw sensor-event). `POST /lab/tilt` met `{"gamma":<1 decimaal>}` hooguit elke 50 ms (~20/s) zolang de waarde > 0,2° verandert, en minstens elke 250 ms als keepalive (ruim binnen de 1 s waarna `/lab` terugveert). Hooguit 2 verzoeken tegelijk onderweg; mislukte verzoeken worden stil genegeerd.
- **Tekst:** server-gerenderd bij het laden en daarna elke 30 s opnieuw opgehaald via `GET /lab/text` (geen SSE, geen typmachine), gezet via `textContent`. Lege tekst: een vaag streepje. Mislukt ophalen: de vorige tekst blijft staan.
- **`prefers-reduced-motion: reduce`:** geen Start-knop, geen sensor, geen POST, tekst statisch. De pagina probeert portrait vast te zetten (`screen.orientation.lock`); Safari staat dat meestal niet toe, dat wordt stil genegeerd.
- Zelfde headers en CSP als `/lab` (nonce per response, `connect-src 'self'`, `noindex`, `no-store`). Code: `server/src/lab/beweeg.js`, tests: `server/test/lab-beweeg.test.js`. Log: `lab-mcp GET beweeg 200`.

### `POST /lab/tilt`

- Body: JSON `{"gamma": <number>}`, `Content-Type: application/json` (anders `415`), max. 256 bytes (anders `413`). Geen of ongeldig getal (string, `null`, ontbrekend, kapotte JSON): `400 Bad request`, er wordt niets uitgezonden.
- `gamma` wordt begrensd tot [-90, 90] en afgerond op 1 decimaal, daarna als `event: tilt` naar alle open `/lab/events`-streams gestuurd. Zelfde waarde als het vorige event binnen 250 ms: niet opnieuw uitgezonden (minder verkeer); daarna wel, als teken dat de afstandsbediening nog leeft.
- Antwoord `204` zonder body, `Cache-Control: no-store`, `X-Robots-Tag: noindex`, geen CORS-headers. Alleen `POST` (`GET`/`HEAD`/… → `405`, `Allow: POST`).
- Rate limit: 40 verzoeken per seconde per IP (de iPhone stuurt er ~20), daarboven `429` met `Retry-After: 1`. `CF-Connecting-IP`/`X-Forwarded-For` alleen vertrouwd van `127.0.0.1`, zoals bij `/mcp`.
- Log: `lab-mcp POST tilt 204` (nooit de body of het pad). Let op: tijdens het kantelen is dat ~20 regels per seconde in de journal.
- **Afweging: publiek, geen geheim en geen Access.** Dit is een experiment. Wie het pad kent, kan de tekst op een open `/lab` laten schuiven, maar de tekst nooit wijzigen (dat kan alleen via `/mcp/<geheim>`). Niets linkt naar `/lab/tilt` of `/lab/beweeg` en alles is `noindex`. Beperkingen: clamp, rate limit, kleine body en alleen `application/json` (een formulier of `text/plain`-POST van een andere site haalt het niet zonder CORS-preflight, en die staat niet open). Wordt het misbruikt, dan kan er later een gedeeld geheim of Access bij.

### Testen

1. Open `https://carldrx.io/lab` op de laptop en laat het tabblad open.
2. Open `https://carldrx.io/lab/beweeg` op de iPhone (Safari), tik **Start** en kies **Sta toe**.
3. Kantel de iPhone links/rechts: het puntje op de telefoon beweegt mee, en de tekst op de laptop schuift live mee.
4. Leg de iPhone neer of sluit de pagina: na ~1 s veert de tekst op de laptop rustig terug naar het midden.

- **Caddy:** `/lab/beweeg`, `/lab/beweeg/` en `/lab/tilt` staan in de `@lab`-matcher (zie `server/deploy/Caddyfile.example`); zonder die regel valt het pad in de catch-all en geeft het 404 (of 405 van de statische site).

## Pong (laptop + iPhone via QR)

- **Keuze:** `https://carldrx.io/pong` (ook `/pong/`) toont eerst alleen twee rustige knoppen op zwart: **1 speler** en **2 spelers**. Gewone links naar `/pong?spelers=1` en `/pong?spelers=2`, geen script, geen uitleg en nog **geen kamer**. Een andere of ontbrekende waarde van `spelers` toont de keuze opnieuw.
- **Laptop, 1 speler** (`/pong?spelers=1`): zwart-wit: score bovenaan, het veld (canvas), jouw racket links, de CPU rechts. Rechtsonder een kleine QR-code met daaronder de wachttekst *"Scan de QR en druk op Start op je iPhone."* en de controller-URL als platte tekst (voor als scannen faalt). Zodra het spel loopt, verdwijnt de wachttekst en wordt de QR-code vager. Geen titel.
- **Laptop, 2 spelers** (`/pong?spelers=2`): hetzelfde veld, **geen CPU**. Twee QR-codes: linksonder voor de linkerspeler (`…&side=left`), rechtsonder voor de rechterspeler (`…&side=right`), elk met de eigen URL als platte tekst en een statusregel per speler: *"Links · niet verbonden"*, *"Links · verbonden"* (de controllerpagina is open) of *"Links · klaar"* (Start gedrukt), idem voor *Rechts*. Zodra het spel loopt, worden beide QR-codes vager. Score: links en rechts.
- **iPhone:** scan de QR-code: `https://carldrx.io/pong/ctrl?room=<id>` (1 speler) of `…/pong/ctrl?room=<id>&side=left|right` (2 spelers; dan staat bovenaan klein *links* of *rechts*). Zwart, alleen een knop **Start** en daarna een puntje op een verticaal lijntje dat met de kanteling meegaat en oplicht zolang het verzenden lukt. Tik ergens op het scherm om opnieuw te centreren. Zonder `side` is het `left`; een kamer voor 2 spelers vraagt een `side`, een kamer voor 1 speler heeft geen `right` (anders `404`).
- **Kamer:** pas na de keuze maakt `GET /pong?spelers=1|2` server-side een nieuwe kamer (16 URL-veilige tekens, 96 willekeurige bits) **met die modus** en zet het id in de pagina en in de QR-code(s). Beide controllers van een spel voor 2 spelers zitten in **dezelfde kamer**, met elk hun kant. Er is dus geen aparte `POST /pong/room`. `HEAD` maakt geen kamer. Kamers staan alleen in het geheugen van `lab-mcp` (niets op schijf): een herstart wist ze, de laptop toont dan *"Kamer verlopen. Herlaad de pagina voor een nieuwe code."*
- **Verlopen:** een kamer verloopt na 20 minuten zonder open stream én zonder input. Zolang het tabblad op de laptop open staat, blijft de kamer leven. Hooguit 100 kamers; is dat vol, dan valt de oudste kamer zonder open stream weg (zo kan niemand een spelende laptop buitensluiten door de pagina vaak te openen). Zijn alle 100 in gebruik: rustige `503`-pagina *"Even te druk"*.
- **Start pas na Start:** bij het openen van het spel staat het in de wacht: score `0 0`, veld en rackets zichtbaar, geen bal, geen service, de CPU staat stil en losse `tilt` zonder voorafgaande `start` wordt genegeerd. Een **geslaagde** Start op een iPhone (na toestemming; de server antwoordt `204`) stuurt `event: start` met die kant naar de kamer en maakt die speler *klaar*. **1 speler:** die ene Start volstaat. **2 spelers:** het spel start pas als **beide** spelers op Start drukten; één Start alleen laat het spel in de wacht. Daarna volgt na 0,9 s de eerste service.
- **Spel:** de game-loop draait in de browser van de laptop (`requestAnimationFrame`); de server stuurt alleen Start en de kanteling door. De bal stuitert op boven- en onderrand en op de rackets (hoek hangt af van waar hij de racket raakt, elke slag ~6 % sneller tot een maximum). Mist een racket de bal: punt voor de ander, korte pauze, nieuwe service in de richting van wie het punt verloor. Bij 1 speler volgt de CPU de bal met een begrensde snelheid (250 eenheden/s op een veld van 800 × 500) en is dus te verslaan; bij 2 spelers is er geen CPU. Geen geluid, geen power-ups.
- **Vloeiend racket:** geldt voor **elk** racket dat een speler bestuurt (links, en bij 2 spelers ook rechts), elk met een eigen doel. Een `tilt` zet alleen het **doel** van het racket van die kant. Elk frame glijdt het racket naar dat doel met frame-rate-onafhankelijke exponentiële smoothing, `pos += (doel − pos) × (1 − e^(−dt/τ))` met **τ = 75 ms** (na 75 ms is ~63 % van de afstand afgelegd, na ~225 ms ~95 %), plus een snelheidslimiet van 3000 eenheden/s als vangnet. Tussen twee events blijft het doel staan; het racket komt daar tot rust. Een laat of haperend event geeft dus geen sprong, alleen een nieuw doel. `dt` is per frame begrensd op 100 ms (tab op de achtergrond: geen teleport) en wordt in stapjes van ≤ 8 ms gesimuleerd.
- **Controller weg:** ~1,5 s geen `tilt` van een speler die klaar was: die speler is niet meer klaar en het spel gaat terug in de wacht. De bal gaat terug naar het midden en staat stil, de CPU staat stil, geen nieuwe service, de wachttekst (1 speler) of de status (2 spelers) verschijnt weer. De **score blijft**.
  - **Keuze bij 2 spelers: terug naar wachten, niet alleen pauzeren.** Valt één controller weg, dan wacht het spel tot **die speler** opnieuw op Start drukt. De andere speler blijft *klaar* zolang die blijft sturen en hoeft niet opnieuw te drukken. Een `tilt` zonder nieuwe Start telt niet (de speler staat dan op *verbonden*, het racket blijft staan). Zo begint het spel nooit opnieuw terwijl iemand zijn telefoon nog niet in de hand heeft. Zodra beide weer klaar zijn, wordt het onderbroken punt opnieuw gespeeld (zelfde servicekant).
  - Valt de stream van de laptop weg, dan is niemand nog klaar. Herverbindt die terwijl een iPhone nog speelt (Start gedrukt en input in de laatste seconde), dan stuurt de server meteen opnieuw `event: start` voor **elke** kant die nog speelt, zodat een korte hapering niet blijft hangen.
- **`prefers-reduced-motion: reduce`:** laptop: veld en score worden één keer getekend, de bal beweegt niet (spel staat stil), de QR-code werkt gewoon. Het spel start niet (ook niet na Start). iPhone: geen Start-knop, geen sensor, geen POST, alleen *"Kantelen staat uit."*
- **Asje: `beta`** (voor-/achterover kantelen). In portrait voelt dat het natuurlijkst voor een racket die op en neer gaat: kantel de bovenkant van je af = racket omhoog, naar je toe = omlaag. Links/rechts (`gamma`) zou een zijwaartse beweging naar een verticale omzetten. Omdat iedereen de telefoon anders vasthoudt, telt `beta` **relatief tot de houding bij de eerste meting na Start** (tik op het scherm om te hercentreren). 25° kantelen = racket van het midden tot de rand.
- **Verbonden (iPhone):** bij het openen, en daarna elke seconde zolang hij niet speelt, stuurt de controller `{"room","side","join":true}` zodat de laptop hem als *verbonden* toont (tot 3 s na het laatste teken van leven). Een `join` maakt een speler niet klaar.
- **Verzenden (iPhone):** elke POST draagt de `side` van die controller. Start (na toestemming) stuurt eerst `{"room","side","start":true}`; pas na `204` begint het verzenden. Daarna low-pass (`0.8 × vorige + 0.2 × nieuw`) in `requestAnimationFrame`, begrensd tot [-90, 90], en rustig en regelmatig `POST /pong/input` elke 33 ms (**~30/s**), ook als de waarde niet verandert (dat is meteen de keepalive). Geen burst-en-stilte meer. Hooguit 2 verzoeken tegelijk onderweg. Stond de pagina meer dan 1 s stil (scherm vergrendeld, Safari op de achtergrond) of lukte 1,5 s lang geen enkele POST: de iPhone stopt met sturen en toont **Start** opnieuw (*"Gepauzeerd. Druk op Start om verder te spelen."*); Start hercentreert en hervat. Krijgt de iPhone `404` (kamer weg), dan stopt hij en toont hij *"Kamer verlopen. Scan de QR opnieuw."* Geweigerd of geen sensor: geen POST, *"Kantelen staat uit."*
- **Ongeldige of verlopen kamer op `/pong/ctrl`:** `404` met één rustige zin, zonder script.

### `POST /pong/input`

- Body: JSON `{"room":"<id>","side":"left|right","beta":<number>}`, `{"room":"<id>","side":…,"start":true}` of `{"room":"<id>","side":…,"join":true}`. `side` is optioneel (standaard `left`). `Content-Type: application/json` (anders `415`), max. 256 bytes (anders `413`). Ongeldig id, een andere `side`, geen eindig getal, `start`/`join` niet `true`, of niet precies één van `beta`/`start`/`join`: `400`. Geldig maar onbekend of verlopen id, of `right` in een kamer voor 1 speler: `404`. Anders `204` zonder body.
- `beta` wordt begrensd tot [-90, 90] en afgerond op 1 decimaal en gaat als `event: tilt` (met `side`) naar de streams van **die ene kamer**. Zonder buffering of batching: elke nieuwe waarde gaat meteen door. Zelfde waarde van dezelfde kant binnen 250 ms: niet opnieuw uitgezonden (ruim binnen de 1,5 s van de laptop).
- `start: true` gaat als `event: start`, `join: true` als `event: join` (beide met `side`) naar de streams van die kamer.
- Rate limit: 80 verzoeken per seconde per IP (twee iPhones op hetzelfde wifi delen één publiek IP en sturen samen ~60/s), daarboven `429` met `Retry-After: 1`. `CF-Connecting-IP`/`X-Forwarded-For` alleen vertrouwd van `127.0.0.1`.
- Geen CORS-headers, `Cache-Control: no-store`, `X-Robots-Tag: noindex`. Alleen `POST` (anders `405`).
- **Afweging:** zelfde als `/lab/tilt`: publiek, geen geheim, geen Access. Wie een kamer-id kent (staat alleen op het scherm van de laptop), kan in die kamer een racket bewegen of Start drukken, meer niet. Ids zijn willekeurig (96 bits) en niet te raden; niets linkt naar `/pong`, alles is `noindex`. Clamp, rate limit, kleine body en alleen `application/json` (geen formulier- of `text/plain`-POST van een andere site zonder CORS-preflight).

### `GET /pong/events?room=<id>`

- Eigen SSE-stream per kamer, los van `/lab/events` (de `/lab`-tekst en `/lab/tilt` komen hier nooit op, Pong-input nooit op `/lab/events`):
  ```
  retry: 3000

  event: join
  data: {"side":"left"}

  event: start
  data: {"side":"left"}

  event: tilt
  data: {"side":"left","beta":-12.3}

  : ping
  ```
- Headers zoals `/lab/events` (`text/event-stream`, `no-store`, `noindex`, `X-Accel-Buffering: no`). `: ping` elke 25 s. Hooguit 4 streams per kamer, daarboven `503` met `Retry-After: 30`. Onbekende, ontbrekende of verlopen kamer: `404`. Alleen `GET`.

### QR-code

- Server-side als inline SVG (geen `<img>`, geen `data:`-URL, dus de CSP hoeft geen `img-src` toe te laten). Geen CDN en geen request naar een QR-dienst.
- Encoder: [`qrcode-generator`](https://github.com/kazuhikoarase/qrcode-generator) 2.0.4 van Kazuhiko Arase, **MIT**, ongewijzigd gevendored als `server/src/lab/qrcode.mjs` (licentie: `server/src/lab/qrcode.LICENSE`). `server/src/lab/qr.js` zet de matrix om naar één SVG-pad (foutcorrectie M, stille zone van 4 modules, zwart op wit).
- De URL in de QR-code is `${LAB_PUBLIC_ORIGIN}/pong/ctrl?room=<id>` (1 speler) of `…&side=left` / `…&side=right` (2 spelers, één QR per kant). `LAB_PUBLIC_ORIGIN` is optioneel (standaard `https://carldrx.io`); lokaal testen met een iPhone op hetzelfde wifi kan met bv. `LAB_PUBLIC_ORIGIN=http://<ip-van-de-laptop>:8789 LAB_HOST=0.0.0.0` (let op: zonder https geeft iOS geen toegang tot de bewegingssensor).
- Headers en CSP van beide pagina's: zoals `/lab` (nonce per response, `connect-src 'self'`, `noindex, nofollow, noarchive, nosnippet`, `no-store`, robots-meta).
- Logs: `lab-mcp GET pong 200`, `lab-mcp GET pong-ctrl 200`, `lab-mcp POST pong-input 204`, `lab-mcp GET pong-events 200`; nooit de body, het kamer-id of de query.

### Testen

1. Open `https://carldrx.io/pong` op de laptop: alleen **1 speler** en **2 spelers**. Kies **1 speler**. Je ziet het veld, de score `0 0`, geen bal, en rechtsonder een QR-code met *"Scan de QR en druk op Start op je iPhone."* en de URL eronder. Er komt geen service.
2. Scan de QR-code met de camera van de iPhone en open de link in Safari.
3. Houd de iPhone rechtop zoals je hem wilt vasthouden, tik **Start** en kies **Sta toe**. Op de laptop verdwijnt de wachttekst en na 0,9 s komt de eerste service.
4. Kantel de bovenkant van je af: je racket (links op de laptop) gaat omhoog; naar je toe: omlaag, vloeiend, ook als het wifi even hapert. Het puntje op de iPhone beweegt mee en licht op terwijl hij verstuurt. Tik op het iPhone-scherm om opnieuw te centreren.
5. Vergrendel de iPhone: na ~1,5 s staat het spel op de laptop weer in de wacht (bal weg, CPU stil, score blijft). Ontgrendel en tik **Start**: het punt wordt opnieuw gespeeld.
6. Herlaad de laptop: nieuwe kamer en nieuwe QR-code; de oude iPhone-pagina meldt na een tijdje *"Kamer verlopen"* (pas als die kamer verlopen is).
7. **2 spelers:** ga terug naar `/pong` en kies **2 spelers**. Twee QR-codes met *"Links · niet verbonden"* en *"Rechts · niet verbonden"*. Scan links met iPhone A en rechts met iPhone B: beide gaan naar *verbonden*. Druk Start op A: links *klaar*, maar het spel wacht. Druk Start op B: beide *klaar*, na 0,9 s de eerste service. Elke iPhone bestuurt vloeiend zijn eigen racket.
8. Vergrendel iPhone B: na ~1,5 s wacht het spel weer (score blijft), links blijft *klaar*. Ontgrendel B en druk Start: het punt wordt opnieuw gespeeld.

- **Caddy:** `@pong` (`/pong`, `/pong/`, `/pong/ctrl`, `/pong/ctrl/`, `/pong/input`) en apart `@pongEvents` (`/pong/events`, met `flush_interval -1`, zonder encode), zie `server/deploy/Caddyfile.example`.

## Code

| Bestand | Wat |
| --- | --- |
| `server/src/lab/index.js` | startpunt, `127.0.0.1:8789` (systemd: `lab-mcp.service`) |
| `server/src/lab/app.js` | HTTP: routes (`/lab`, `/lab/beweeg`, `/lab/events`, `/lab/text`, `/lab/tilt`, `/pong*`, `/mcp`), geheim, rate limits, body-limieten, logging |
| `server/src/lab/mcp.js` | MCP/JSON-RPC: `initialize`, `ping`, `tools/list`, `tools/call`, notificaties |
| `server/src/lab/page.js` | HTML-template met inline CSS, escaping, het live-script en de CSP met nonce |
| `server/src/lab/beweeg.js` | HTML-template van `/lab/beweeg` (iPhone-afstandsbediening, inline CSS/JS) |
| `server/src/lab/typewriter.js` | typmachine-kern (DOM-vrij, ingevoegd in het live-script) |
| `server/src/lab/live.js` | SSE-hub voor `/lab/events`: eerste event, `text`- en `tilt`-broadcast, heartbeat, limiet |
| `server/src/lab/store.js` | lezen/schrijven van `text.txt` |
| `server/src/lab/pong.js` | HTML-templates van `/pong` (laptop) en `/pong/ctrl` (iPhone), inline CSS/JS |
| `server/src/lab/pong-game.js` | Pong-kern (DOM-vrij, ingevoegd in het laptop-script) |
| `server/src/lab/pong-rooms.js` | kamers in het geheugen, SSE per kamer, verlopen, limieten |
| `server/src/lab/qr.js` | QR-code als inline SVG |
| `server/src/lab/qrcode.mjs` | gevendorde QR-encoder (qrcode-generator 2.0.4, MIT; licentie in `qrcode.LICENSE`) |
| `server/test/lab.test.js` | tests (dummy-geheim, tijdelijke map) |
| `server/test/lab-typewriter.test.js` | tests van het typmachine-effect |
| `server/test/lab-beweeg.test.js` | tests van `/lab/beweeg` (HTTP + script tegen een nep-DOM) |
| `server/test/lab-tilt.test.js` | tests van `POST /lab/tilt`, `event: tilt` en de verschuiving op `/lab` |
| `server/test/lab-pong.test.js` | tests van Pong: kamers, stream, input, verlopen, QR, spelkern, beide scripts tegen een nep-DOM |

Gebruikt alleen Node 22 zelf, geen extra dependencies, en raakt de marathon-API (8788) niet.

## Beveiliging

- Het geheim staat alleen in `/etc/lab-mcp.env` als `LAB_MCP_SECRET` (min. 32 URL-veilige tekens; `openssl rand -hex 32`). Zonder of met een te kort geheim start de service niet.
- Vergelijking in constante tijd (SHA-256 van beide kanten + `timingSafeEqual`).
- Fout of ontbrekend geheim onder `/mcp`: dezelfde `404` als een onbekende pagina (geen `401`, dus niets verraadt dat de route bestaat). Met het juiste geheim: `GET`/`DELETE` geven `405`, alleen `POST` met `application/json`.
- Als alternatief werkt ook `POST /mcp` met `Authorization: Bearer <geheim>` (voor als vaste headers later beschikbaar zijn).
- Logs bevatten nooit het URL of het pad, alleen bv. `lab-mcp POST mcp 200 tools/call`. Ook Caddy logt deze routes niet (`log_skip`).
- Rate limit: 60 verzoeken per minuut per IP op `/mcp` (`CF-Connecting-IP`/`X-Forwarded-For` alleen vertrouwd van `127.0.0.1`). Body-limiet 16 KB.
- Geen CORS-headers. Alle MCP-antwoorden: `Cache-Control: no-store`, `X-Robots-Tag: noindex`.
- Wie het connector-URL kent, kan de tekst op `/lab` aanpassen. Deel het dus niet. Uitgelekt? Nieuw geheim in `/etc/lab-mcp.env`, `sudo systemctl restart lab-mcp`, en de connector in Claude opnieuw toevoegen.

## Connector toevoegen in Claude (Carl)

1. Vraag DRX het volledige connector-URL (`https://carldrx.io/mcp/<geheim>`), via een veilig kanaal, niet op GitHub.
2. In claude.ai of Claude desktop: **Settings → Connectors → Add custom connector**.
3. **Naam:** bv. `carldrx lab`. **URL:** het connector-URL. Laat de OAuth-velden (Advanced settings) leeg.
4. **Add**. In een chat: zet de connector aan via het tools-menu en vraag bv. *"Zet op mijn lab-pagina: Goedemorgen."* Claude roept `set_text` aan; bekijk het resultaat op `https://carldrx.io/lab`.

## Infra (DRX)

1. Gebruiker: `sudo useradd --system --no-create-home --shell /usr/sbin/nologin lab`
2. Geheim:
   ```bash
   sudo install -m 600 -o root -g root /dev/null /etc/lab-mcp.env
   echo "LAB_MCP_SECRET=$(openssl rand -hex 32)" | sudo tee /etc/lab-mcp.env >/dev/null
   ```
3. Service:
   ```bash
   sudo cp /var/www/mijnsite/server/deploy/lab-mcp.service /etc/systemd/system/
   sudo systemctl daemon-reload && sudo systemctl enable --now lab-mcp
   curl -s -o /dev/null -w '%{http_code}\n' http://127.0.0.1:8789/lab          # 200
   curl -s -o /dev/null -w '%{http_code}\n' -X POST http://127.0.0.1:8789/mcp/x # 404
   ```
4. Caddy: neem de blokken `@lab` (met `/lab/tilt`), `@labEvents` (met `flush_interval -1`, anders buffert Caddy de stream), `@pong`, `@pongEvents` (ook met `flush_interval -1`) en `handle /mcp*` uit `server/deploy/Caddyfile.example` over (vóór de catch-all, zonder `forward_auth`, met `log_skip`; Caddy ≥ 2.8, anders `skip_log`) en `sudo systemctl reload caddy`.
5. Cloudflare: `/lab`, `/lab/beweeg`, `/lab/events`, `/lab/text`, `/lab/tilt`, `/pong*` en `/mcp/*` mogen niet achter Access zitten en Claude moet `/mcp/*` kunnen bereiken (geen bot-challenge op dat pad).
6. `deploy.sh`: na `npm ci --omit=dev` ook `sudo systemctl restart lab-mcp`, met de sudo-regel `carl ALL=(root) NOPASSWD: /usr/bin/systemctl restart lab-mcp`.

## Lokaal

```bash
cd server && npm run dev:lab     # dummy-geheim, data in server/data/lab (genegeerd door git)
```
