// JSON-LD builders. Every page's structured data comes from here, so names, URLs
// and prices stay the same across the site. Facts must match the visible page.
export const ORIGIN = 'https://distral.app';
const id = (name) => `${ORIGIN}/#${name}`;
const LICENSE = 'https://www.apache.org/licenses/LICENSE-2.0';

export const organization = () => ({
  '@type': 'Organization',
  '@id': id('org'),
  name: 'Distral Docs',
  url: `${ORIGIN}/`,
  logo: `${ORIGIN}/icon-512.png`,
  email: 'support@distral.app',
  sameAs: ['https://github.com/Distral-Docs'],
});

export const website = () => ({
  '@type': 'WebSite',
  '@id': id('website'),
  name: 'Distral Docs',
  url: `${ORIGIN}/`,
  publisher: { '@id': id('org') },
  inLanguage: 'en',
});

export const softwareApplication = ({ description }) => ({
  '@type': 'SoftwareApplication',
  '@id': id('software'),
  name: 'Distral Docs',
  description,
  featureList: [
    'Remote MCP server (Streamable HTTP) with 33 tools and scoped toolset profiles',
    'Flags conflicting facts from different agents, weighs the evidence and shows why',
    'OAuth 2.1 sign-in for chat assistants and scoped tokens for coding agents',
    'Revision-checked writes and human-locked sections',
    'Pages stored as Markdown in a Git repository',
    'Full-text search with optional vector search',
    'Typed page properties and relations',
    'Live multi-editor Yjs collaboration with shared drafts',
    'Page comments, @mentions, watch lists and email notifications',
    'Universal importers for Notion, Confluence, Google Docs, Word, Obsidian and docs sites',
    'Signed outgoing webhooks, Slack notifications and distral.extension/v1 extensions',
  ],
  url: `${ORIGIN}/`,
  softwareVersion: '0.18.0',
  applicationCategory: 'DeveloperApplication',
  applicationSubCategory: 'Knowledge base',
  operatingSystem: 'Linux, macOS, Windows (Docker or Node.js 22)',
  softwareRequirements: 'Docker with the Compose plugin, or Node.js 22.5 or later and Git',
  softwareHelp: { '@type': 'CreativeWork', url: 'https://github.com/Distral-Docs/distral-app/tree/main/docs' },
  downloadUrl: 'https://github.com/Distral-Docs/distral-app/releases',
  image: `${ORIGIN}/og.png`,
  license: LICENSE,
  isAccessibleForFree: true,
  offers: { '@type': 'Offer', name: 'Community', price: '0', priceCurrency: 'USD' },
  publisher: { '@id': id('org') },
  sameAs: ['https://github.com/Distral-Docs/distral-app'],
});

export const sourceCode = () => ({
  '@type': 'SoftwareSourceCode',
  name: 'distral-app',
  codeRepository: 'https://github.com/Distral-Docs/distral-app',
  programmingLanguage: 'TypeScript',
  license: LICENSE,
  targetProduct: { '@id': id('software') },
});

/** items: [{ question, answer }], read from the visible page by build.mjs. */
export const faqPage = (items) => ({
  '@type': 'FAQPage',
  '@id': id('faq'),
  mainEntity: items.map(({ question, answer }) => ({
    '@type': 'Question',
    name: question,
    acceptedAnswer: { '@type': 'Answer', text: answer },
  })),
});

/** crumbs: [{ name, path }], home first. */
export const breadcrumbList = (crumbs) => ({
  '@type': 'BreadcrumbList',
  itemListElement: crumbs.map(({ name, path }, i) => ({
    '@type': 'ListItem',
    position: i + 1,
    name,
    item: ORIGIN + path,
  })),
});

/** type is WebPage or a subtype of Article, such as TechArticle. */
export const webPage = ({ type, path, title, description, modified }) => ({
  '@type': type,
  '@id': `${ORIGIN}${path}#page`,
  url: ORIGIN + path,
  ...(type === 'WebPage' ? { name: title } : { headline: title, author: { '@id': id('org') }, image: `${ORIGIN}/og.png` }),
  description,
  dateModified: modified,
  inLanguage: 'en',
  isPartOf: { '@id': id('website') },
  publisher: { '@id': id('org') },
  about: { '@id': id('software') },
});

export const graph = (...nodes) => ({ '@context': 'https://schema.org', '@graph': nodes });
