// Towns within 20 km (haversine) of Kortrijk city centre, for the /jobs scraper.
// Coordinates: town centres from OpenStreetMap Nominatim (rounded to 5 decimals), looked up once
// on 2026-11-30 and kept here so the scraper needs no geocoding requests.
// Format: [display name, lat, lon, aliases?]. Only towns with distance ≤ 20.0 km are listed.

import { distanceFromOrigin } from './feed.js';
import { normalize } from './classify.js';

const TOWNS = [
  ["Kortrijk", 50.82764, 3.26599],
  ["Aalbeke", 50.77886, 3.22946],
  ["Bellegem", 50.77364, 3.29485],
  ["Bissegem", 50.82325, 3.22702],
  ["Heule", 50.84332, 3.23486],
  ["Kooigem", 50.73987, 3.33137],
  ["Marke", 50.80705, 3.23362],
  ["Rollegem", 50.76884, 3.2626],
  ["Harelbeke", 50.85751, 3.31137],
  ["Bavikhove", 50.8754, 3.31134],
  ["Hulste", 50.88197, 3.29559],
  ["Kuurne", 50.85971, 3.27333],
  ["Zwevegem", 50.78286, 3.37559],
  ["Heestert", 50.78181, 3.41158],
  ["Moen", 50.76858, 3.39756],
  ["Otegem", 50.80853, 3.42182],
  ["Sint-Denijs", 50.75171, 3.36839],
  ["Wevelgem", 50.80896, 3.1841],
  ["Gullegem", 50.84321, 3.20461],
  ["Moorsele", 50.85181, 3.14891],
  ["Lendelede", 50.88636, 3.23804],
  ["Menen", 50.79374, 3.16704],
  ["Lauwe", 50.79439, 3.18513],
  ["Rekkem", 50.78619, 3.16274],
  ["Wervik", 50.77822, 3.04397],
  ["Geluwe", 50.81143, 3.07716],
  ["Ledegem", 50.85306, 3.12609],
  ["Rollegem-Kapelle", 50.86883, 3.14558],
  ["Sint-Eloois-Winkel", 50.87487, 3.1848],
  ["Deerlijk", 50.8536, 3.35465],
  ["Waregem", 50.88682, 3.43236],
  ["Beveren-Leie", 50.87532, 3.34583],
  ["Desselgem", 50.88663, 3.34973],
  ["Sint-Eloois-Vijve", 50.90593, 3.40381],
  ["Anzegem", 50.83254, 3.4784],
  ["Ingooigem", 50.81736, 3.4345],
  ["Kaster", 50.81414, 3.49625],
  ["Tiegem", 50.80852, 3.47535],
  ["Vichte", 50.83549, 3.40489],
  ["Gijzelbrechtegem", 50.82832, 3.50588],
  ["Avelgem", 50.77751, 3.44967],
  ["Bossuit", 50.74802, 3.40791],
  ["Kerkhove", 50.79826, 3.50178],
  ["Outrijve", 50.75592, 3.42987],
  ["Waarmaarde", 50.79038, 3.48542],
  ["Spiere-Helkijn", 50.72799, 3.36677, ["Spiere","Helkijn"]],
  ["Izegem", 50.91983, 3.21543],
  ["Emelgem", 50.92315, 3.23014],
  ["Kachtem", 50.93193, 3.1924],
  ["Ingelmunster", 50.92169, 3.26314],
  ["Meulebeke", 50.94984, 3.28885],
  ["Oostrozebeke", 50.9204, 3.33469],
  ["Wielsbeke", 50.90948, 3.36998],
  ["Ooigem", 50.89314, 3.33671],
  ["Sint-Baafs-Vijve", 50.91008, 3.39094],
  ["Dentergem", 50.96428, 3.41916],
  ["Wakken", 50.93078, 3.39787],
  ["Markegem", 50.94642, 3.40092],
  ["Oeselgem", 50.93477, 3.43187],
  ["Roeselare", 50.94495, 3.12439],
  ["Rumbeke", 50.93333, 3.15416],
  ["Beveren (Roeselare)", 50.96873, 3.14416],
  ["Oekene", 50.92086, 3.16028],
  ["Moorslede", 50.8914, 3.06303],
  ["Dadizele", 50.8518, 3.09718],
  ["Ardooie", 50.97979, 3.19743],
  ["Koolskamp", 51.00207, 3.20923],
  ["Pittem", 50.99519, 3.26677],
  ["Tielt", 51.00029, 3.32734],
  ["Passendale", 50.9003, 3.02039],
  ["Beselare", 50.84815, 3.02442],
  ["Komen", 50.76874, 2.99976, ["Comines","Komen-Waasten","Comines-Warneton"]],
  ["Moeskroen", 50.74367, 3.21427, ["Mouscron"]],
  ["Dottenijs", 50.7274, 3.30373, ["Dottignies"]],
  ["Herzeeuw", 50.72264, 3.23408, ["Herseaux"]],
  ["Lowingen", 50.73905, 3.2337, ["Luingne"]],
  ["Estaimpuis", 50.70598, 3.26402, ["Steenput"]],
  ["Pecq", 50.68562, 3.34075, ["Pek"]],
  ["Celles", 50.71254, 3.45717, ["Celle"]],
  ["Kluisbergen", 50.7783, 3.52125],
  ["Wortegem-Petegem", 50.84853, 3.53755],
  ["Zulte", 50.94005, 3.47531],
  ["Olsene", 50.9358, 3.46516],
  ["Halewijn", 50.78267, 3.12492, ["Halluin"]],
  ["Tourcoing", 50.7235, 3.16057, ["Toerkonje"]],
  ["Wattrelos", 50.7016, 3.21539, ["Watteloo"]],
  ["Roncq", 50.75312, 3.1209],
  ["Neuville-en-Ferrain", 50.75026, 3.15258],
  ["Bousbecque", 50.77209, 3.07676],
  ["Wervicq-Sud", 50.77289, 3.04979, ["Zuid-Wervik"]],
  ["Linselles", 50.73782, 3.07943],
  ["Comines (FR)", 50.76533, 3.00663],
  ["Roubaix", 50.69159, 3.17417, ["Robaais"]],
  ["Mouvaux", 50.7029, 3.13689],
];

const key = (s) => normalize(s).replace(/[0-9]/g, '').replace(/[^a-z]+/g, '');

const PLACES = TOWNS.map(([name, lat, lon, aliases = []]) => ({
  name, lat, lon, aliases, distance_km: distanceFromOrigin(lat, lon),
}));
const BY_KEY = new Map();
for (const p of PLACES) for (const n of [p.name, ...p.aliases]) BY_KEY.set(key(n), p);

/** All known places (copy), with distance_km from Kortrijk. */
export function allPlaces() {
  return PLACES.map((p) => ({ ...p, aliases: [...p.aliases] }));
}

const result = (p) => ({ name: p.name, lat: p.lat, lon: p.lon, distance_km: p.distance_km });

/**
 * Looks up a location string as VDAB writes it ("KORTRIJK", "8500 Kortrijk", "Sint-Eloois-Vijve",
 * "Kortrijk, België"). Returns { name, lat, lon, distance_km } or null when unknown or ambiguous.
 */
export function lookupPlace(raw) {
  const s = String(raw ?? '').trim();
  if (!s) return null;
  const direct = BY_KEY.get(key(s));
  if (direct) return result(direct);
  // "Regio Kortrijk": distance of that town, but the label stays a region.
  const region = /^regio\s+(.+)$/i.exec(s);
  if (region) {
    const p = BY_KEY.get(key(region[1]));
    return p ? { ...result(p), name: `Regio ${p.name}` } : null;
  }
  // "Gemeente, regio" or "adres, 8500 Kortrijk": try the parts, last first.
  const parts = s.split(/[,;/]| - /).map((x) => x.trim()).filter(Boolean).reverse();
  for (const part of parts) {
    const p = BY_KEY.get(key(part));
    if (p) return result(p);
  }
  return null;
}

const NAME_RES = PLACES.map((p) => ({
  p,
  re: new RegExp(`(?:^|[^a-z])(?:${[p.name, ...p.aliases]
    .map((n) => normalize(n).replace(/[()]/g, '').replace(/[-\s]+/g, '[-\\s]+').replace(/\./g, '\\.'))
    .join('|')})(?![a-z])`),
}));

/** Places named in a free text (e.g. a franchise description). */
export function placesInText(text) {
  const t = normalize(text).replace(/[()]/g, '');
  if (!t) return [];
  return NAME_RES.filter(({ re }) => re.test(t)).map(({ p }) => result(p));
}
