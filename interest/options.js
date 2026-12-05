// Keuzes voor het formulier op /interest (DGB-20). Eén bron voor de pagina (browser)
// en voor de validatie in de API (server/src/interest.js): de ids moeten overal gelijk zijn.
// Gewone ES-module zonder afhankelijkheden.

export const DOMAINS = [
  {
    id: 'strategie-branding',
    title: 'Strategie & merk',
    topics: [
      ['merkstrategie', 'Merkstrategie'],
      ['visuele-identiteit', 'Visuele identiteit'],
      ['contentcreatie', 'Contentcreatie'],
      ['employer-branding', 'Employer branding'],
    ],
  },
  {
    id: 'performance-marketing',
    title: 'Performance marketing',
    topics: [
      ['online-advertising', 'Online advertising'],
      ['seo-geo', 'SEO & GEO'],
      ['marktplaatsen', 'Marktplaatsen'],
      ['e-mailmarketing', 'E-mailmarketing'],
      ['social-media', 'Social media'],
      ['analytics-dashboarding', 'Analytics & dashboarding'],
    ],
  },
  {
    id: 'digitale-platformen',
    title: 'Digitale platformen',
    topics: [
      ['e-commerce', 'E-commerce (Magento, Shopware, Shopify)'],
      ['websites', 'Websites (Craft CMS)'],
      ['b2b-platformen', 'B2B-platformen'],
      ['pim', 'PIM'],
      ['cpq', 'Configure Price Quote'],
      ['custom-development', 'Custom development'],
      ['design-ux', 'Design/UX'],
    ],
  },
  {
    id: 'crm-automation',
    title: 'CRM & marketing automation',
    topics: [
      ['hubspot', 'HubSpot (Gold Partner)'],
      ['dotdigital', 'Dotdigital'],
      ['brevo', 'Brevo'],
      ['mailchimp', 'Mailchimp'],
      ['leadinfo', 'Leadinfo'],
      ['een-klantbeeld', 'Marketing, sales en service op één klantbeeld'],
    ],
  },
  {
    id: 'ai-automatisatie',
    title: 'Automatisatie & AI',
    topics: [
      ['procesautomatisatie', 'Procesautomatisatie (n8n, Make.com)'],
      ['ai-procesintegratie', 'AI-procesintegratie'],
      ['custom-ai-agents', 'Custom AI agents'],
      ['ai-workshops-adoptie', 'AI-workshops en adoptie'],
    ],
  },
  {
    id: 'mensen-groei',
    title: 'Mensen & kennis',
    topics: [
      ['ai-adoptiebegeleiding', 'AI-workshops en adoptiebegeleiding'],
      ['indie-cafe-events', 'Indie Café en events'],
      ['teams-veranderen', 'Teams die mee veranderen'],
    ],
  },
];

export const BLOCKERS = [
  ['systemen-processen', 'Systemen en processen die de groei niet bijhouden'],
  ['versnipperde-expertise', 'Versnipperde expertise en tooling'],
  ['nieuwe-producten', 'Nieuwe producten of diensten die moeilijk hun markt vinden'],
  ['internationale-expansie', 'Internationale expansie die moeilijk lijkt'],
  ['mensen-vaardigheden', 'Mensen en vaardigheden die de snelheid van verandering niet bijbenen'],
];

export const AMBITIONS = [
  ['groeien', 'Groeien'],
  ['investeren', 'Meer investeren'],
  ['beide', 'Beide'],
];

export const BUDGETS = [
  ['lt-10k', '< €10k'],
  ['10-25k', '€10–25k'],
  ['25-50k', '€25–50k'],
  ['50-100k', '€50–100k'],
  ['gt-100k', '> €100k'],
  ['onbekend', 'Nog niet bekend'],
];

export const TIMINGS = [
  ['q1-2027', 'Q1 2027'],
  ['q2-2027', 'Q2 2027'],
  ['h2-2027', 'H2 2027'],
  ['onbekend', 'Nog niet bekend'],
];

export const LIMITS = { name: 100, company: 150, email: 254, role: 100, message: 1000 };
