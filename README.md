# carldrx.io

## Homepage (`/`)

`index.html` in the root: a black page with `hello world` (typewriter, blinking caret). Push the letters away with the mouse or a finger; after 2.5 s they float back. One self-contained file (inline CSS and JS, no external requests). Small links at the bottom to Marketingland and LinkedIn. Test: `server/test/home.test.js`.

## Marketingland 3D (`/marketingland/`)

A browsable 3D world of **Marketingland** — the journey from *Diagnosis* through *Strategy* to *Execution*.

Open `marketingland/index.html` through any static web server (e.g. `python3 -m http.server`) or publish the repo with GitHub Pages. No build step; Three.js loads from a CDN.

## What you can do
- **Explore** – drag to rotate, right-drag to pan, scroll to zoom.
- **Click a numbered pin** (or a stop in the side list) to fly there and read what that stop means.
- **Proper route tour** – visits all 10 stops in order, starting where proper marketers start: Market Orientation.
- **Drive the road** – follow a little car along the road from the hilltop to Brand Beach.
- Keyboard: ← / → step through stops, Esc stops the tour or drive.

## Files (in `marketingland/`)
- `index.html` – page shell and UI
- `style.css` – UI styling
- `main.js` – the 3D world (islands, road, buildings, bridges, theme park, beach) and interactions
- `sky.js` – the message board in the sky (planes with banners)

The 3D letters use the Bangers typeface (SIL Open Font License, see `marketingland/fonts/OFL.txt`). A copy stays in the root `fonts/` for `/jobs` and `/finance`, which load `/fonts/Bangers-Regular.ttf`.

Based on the Marketingland concept by The Proper Marketing Club (2019).

## Marathonschema

Privé trainingsschema op `/marathon` met een kleine Node-API in `server/` (handmatige invoer en GPX-upload): zie [MARATHON.md](MARATHON.md).

## Prikbord in de lucht

Bezoekers laten 24 uur een bericht achter in een wolk: zie [PRIKBORD.md](PRIKBORD.md).
