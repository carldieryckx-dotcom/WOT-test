// Title classification for the /jobs scraper (JOBS.md).
//
// Categories: administratie, sales, horeca-franchise. Retail floor jobs (shop, till,
// butcher-sales, …) are dropped. Order: horeca-franchise, then sales, then administratie.

export const CATEGORIES = ['administratie', 'sales', 'horeca-franchise'];

/** Lower case, without accents, single spaces. */
export function normalize(s) {
  return String(s ?? '')
    .normalize('NFD')
    .replace(/[̀-ͯ]/g, '')
    .toLowerCase()
    .replace(/\s+/g, ' ')
    .trim();
}

// Winkelvloer, kassa en verwante functies: nooit sales of administratie.
const RETAIL = new RegExp([
  'winkel', 'kassa', 'kassier', 'caissi', 'slager', 'beenhouwer', 'bakker', 'vulploeg', 'rekkenvuller',
  'rayon', 'filiaal', 'store', '\\bshop\\b', 'shopmanager', 'magazijn', 'vendeu', 'verkoopster',
  'toonbank', 'traiteur', 'apotheek', 'tankstation', 'showroomverkoper', 'kledingverkoper',
  'schoenverkoper', 'verkoper (in de )?(winkel|zaak|kledij|mode|schoenen|bakkerij|slagerij)',
].join('|'));

const FRANCHISE = /franchis/;
const OPERATOR = /\b(uitbater|uitbaatster|zaakvoerder|zelfstandig (uitbater|ondernemer|zaakvoerder))/;
const HORECA = new RegExp([
  'horeca', 'restaurant', 'resto', 'brasserie', 'bistro', '\\bcafe', 'koffie', 'coffee', '\\bbar\\b',
  'frituur', 'friet', 'snack', 'take ?away', 'food', 'pizza', 'burger', 'broodje', 'sandwich', 'lunch',
  'tearoom', 'ijssalon', 'wafel', 'waffle', 'bakery', 'grill', 'ribs', 'kip',
].join('|'));

// Technische, zorg- en productiefuncties die toevallig "commercieel", "onthaal" of "receptie" bevatten.
const NOT_OFFICE = new RegExp([
  'onthaalouder', 'laborant', 'monteur', 'installateur', 'technieker', 'operator', 'chauffeur', 'lasser',
  'elektricien', 'mecanicien', 'verpleeg', 'zorgkundige', 'zorgondersteuner', 'arbeider', 'plaatser', 'schrijnwerker',
  'loodgieter', 'kinderbegeleid', 'poetshulp', 'schoonmaak', '\\bkok\\b', 'keukenhulp', 'redder',
].join('|'));

// Duidelijk sales.
const SALES = new RegExp([
  'sales', 'account ?manager', 'key account', 'accountmanager', 'account executive', 'business develop',
  'verkoper', 'verkoopadviseur', 'verkoopsadviseur', 'verkoopingenieur', 'verkoopsingenieur',
  'verkoopmedewerker binnendienst', 'verkoop binnendienst', 'verkoop buitendienst', 'vertegenwoordiger',
  'technisch[- ]+commercieel', 'inside sales', 'area manager', 'export ?manager', 'commercieel adviseur',
  'commercieel (technisch )?(medewerker|bediende) (binnen|buiten)dienst', 'commerciele binnendienst',
].join('|'));
// Commercieel zonder meer: sales, tenzij de titel ook administratief is ("commercieel administratief bediende").
const SALES_WEAK = /commercie(el|le)|commercial|binnendienst/;

const ADMIN = new RegExp([
  'administra', 'administrtie', 'secretar', 'receptie', 'receptionist', 'onthaal', 'office manager', 'office assistant',
  'officemanager', 'office support', 'kantoormedewerker', 'kantoorbediende', 'bureaubediende',
  'boekhoudkundig (medewerker|bediende|assistent)', '(medewerker|bediende|assistent) boekhouding',
  'management assistant', 'executive assistant', 'directieassistent', 'directiesecretar', 'dossierbeheerder',
  'data ?entry', 'back ?office', 'backoffice', 'klantendienst', 'customer service', 'facturat',
  'debiteuren', 'crediteuren', 'payroll', 'loonadministratie', 'personeelsadministratie',
  'aankoopassistent', 'order ?desk', 'orderverwerk', 'bediende (administratie|aankoop|onthaal|facturatie)',
].join('|'));

/**
 * Category for a job title, or null when it falls outside the three categories.
 * `text` (optional) is extra context, e.g. a franchise description, used only for horeca.
 */
export function classifyTitle(title, text = '') {
  const t = normalize(title);
  if (!t) return null;
  const ctx = `${t} ${normalize(text)}`;
  if ((FRANCHISE.test(t) || OPERATOR.test(t)) && HORECA.test(ctx)) return 'horeca-franchise';
  if (RETAIL.test(t) || NOT_OFFICE.test(t)) return null;
  if (SALES.test(t)) return 'sales';
  if (ADMIN.test(t)) return 'administratie';
  if (SALES_WEAK.test(t)) return 'sales';
  return null;
}

/** True when a Franchise.be item is a HoReCa/Food formula recruiting in West-Vlaanderen (or all of Belgium). */
export function isHorecaFranchise(item) {
  const sector = normalize(item?.SectorTags);
  const region = normalize(item?.Region);
  if (!/\bhoreca\b|\bfood\b/.test(sector)) return false;
  return /west-vlaanderen|heel belgie|\bbelgie\b|\bnationaal\b/.test(region);
}
