// Every indexable page. build.mjs writes each page's <head> metadata, JSON-LD and
// sitemap entry from this list.
//
// path   the address visitors get with no redirect. Cloudflare serves
//        public/x/index.html at /x/ and public/x.html at /x (auto-trailing-slash).
// file   the output file in public/
// source set for pages built from site/content/ with the shared template;
//        pages without it are edited by hand in public/, apart from their
//        <!-- seo:start --> block.
export const pages = [
  {
    path: '/',
    file: 'index.html',
    kind: 'home',
    title: 'Distral Docs: self-hosted MCP knowledge base for AI assistants',
    description: 'Distral Docs is an open-source, self-hosted MCP server and wiki. Claude, ChatGPT, Cursor and Claude Code read and write one Git repo of Markdown pages.',
    socialTitle: 'Distral Docs: one memory for every AI assistant and coding agent',
    socialDescription: "An open-source, self-hosted MCP server and wiki. Your assistants and coding agents read and write one Git repo of Markdown pages, and agents can't overwrite your team's work.",
  },
  {
    path: '/compare/distral-vs-notion',
    file: 'compare/distral-vs-notion.html',
    source: 'compare/distral-vs-notion.html',
    kind: 'compare',
    crumb: 'Distral vs. Notion',
    title: 'Distral Docs vs. Notion for AI agent memory',
    description: 'How Distral Docs and Notion compare as shared memory for AI assistants: MCP access, agent edits, Git and Markdown storage, self-hosting and price.',
  },
  {
    path: '/compare/distral-vs-confluence',
    file: 'compare/distral-vs-confluence.html',
    source: 'compare/distral-vs-confluence.html',
    kind: 'compare',
    crumb: 'Distral vs. Confluence',
    title: 'Distral Docs vs. Confluence: self-hosted wiki for AI',
    description: 'How Distral Docs and Confluence compare for teams using AI agents: MCP access, agent edits, Git storage, self-hosting after Data Center and price.',
  },
  {
    path: '/compare/distral-vs-mintlify',
    file: 'compare/distral-vs-mintlify.html',
    source: 'compare/distral-vs-mintlify.html',
    kind: 'compare',
    crumb: 'Distral vs. Mintlify',
    title: 'Distral Docs vs. Mintlify: agent memory or public docs?',
    description: 'Mintlify publishes product docs. Distral Docs is internal memory for AI agents. Compare MCP access, review flow, Git storage, self-hosting and price.',
  },
  {
    path: '/guides/claude-code-shared-memory',
    file: 'guides/claude-code-shared-memory.html',
    source: 'guides/claude-code-shared-memory.html',
    kind: 'guide',
    crumb: 'Claude Code shared memory',
    title: 'Give Claude Code a shared team memory over MCP',
    description: 'Connect Claude Code to a self-hosted Distral Docs server with the plugin or one MCP command, so it reads team decisions first and records new ones.',
  },
  {
    path: '/guides/cursor-mcp-knowledge-base',
    file: 'guides/cursor-mcp-knowledge-base.html',
    source: 'guides/cursor-mcp-knowledge-base.html',
    kind: 'guide',
    crumb: 'Cursor MCP knowledge base',
    title: 'Connect Cursor to a self-hosted MCP knowledge base',
    description: 'Set up Distral Docs in Cursor with .cursor/mcp.json, sign in with OAuth or a token, and add a rule so the agent checks team decisions before it codes.',
  },
  {
    path: '/guides/self-hosted-ai-memory-git',
    file: 'guides/self-hosted-ai-memory-git.html',
    source: 'guides/self-hosted-ai-memory-git.html',
    kind: 'guide',
    crumb: 'Self-hosted AI memory in Git',
    title: 'Self-hosted AI memory in Git and Markdown',
    description: 'Run one Docker container that keeps AI memory as Markdown in a Git repo on your own volume. Install, connect an assistant, back up and move it.',
  },
  {
    path: '/support/',
    file: 'support/index.html',
    kind: 'page',
    crumb: 'Support',
    title: 'Support · Distral Docs',
    description: 'Get help with Distral Docs: connect Claude or ChatGPT, fix common connection problems, find the self-hosting docs and contact support.',
  },
  {
    path: '/privacy/',
    file: 'privacy/index.html',
    kind: 'page',
    crumb: 'Privacy Policy',
    title: 'Privacy Policy · Distral Docs',
    description: 'The privacy policy for Distral Cloud and Distral Connect: what the hosted service collects, how it is used, who it is shared with and how to delete it.',
  },
  {
    path: '/terms/',
    file: 'terms/index.html',
    kind: 'page',
    crumb: 'Terms of Service',
    title: 'Terms of Service · Distral Docs',
    description: 'The terms of service for Distral Cloud, the hosted version of Distral Docs. The self-hosted Community edition is covered by the Apache-2.0 license.',
  },
];
