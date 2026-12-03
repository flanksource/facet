import * as path from 'node:path';
import { defineConfig } from '@rspress/core';

const REPO_ROOT = path.join(__dirname, '..');
const DOCS_DIR = path.join(REPO_ROOT, 'docs');
const GITHUB = 'https://github.com/flanksource/facet';

// The repository's docs/*.md files are served in place, without moving or editing them.
const REFERENCE_PAGES = [
  { slug: 'page-sizes', text: 'Page sizes' },
  { slug: 'themes', text: 'Themes' },
  { slug: 'inspection', text: 'Inspecting output' },
  { slug: 'runtimes', text: 'Rendering runtimes' },
  { slug: 'consumer-dependencies', text: 'Consumer dependencies' },
];

type MdNode = { type: string; url?: string; children?: MdNode[] };

// docs/*.md link to files elsewhere in the repository (`../openapi.yaml`). The site
// does not serve those files, so point such links at the same file on GitHub.
function remarkRepoLinks() {
  return (tree: MdNode, file: { path?: string }) => {
    if (!file.path?.startsWith(DOCS_DIR + path.sep)) return;
    const visit = (node: MdNode) => {
      if (node.type === 'link' && node.url && /^\.{1,2}\//.test(node.url)) {
        const [target, hash] = node.url.split('#');
        const resolved = path.relative(REPO_ROOT, path.resolve(path.dirname(file.path!), target!));
        if (resolved.startsWith('..')) throw new Error(`${file.path} links outside the repository: ${node.url}`);
        if (!resolved.startsWith('docs' + path.sep)) {
          node.url = `${GITHUB}/blob/main/${resolved.split(path.sep).join('/')}${hash ? `#${hash}` : ''}`;
        }
      }
      node.children?.forEach(visit);
    };
    visit(tree);
  };
}

export default defineConfig({
  root: path.join(__dirname, 'content'),
  title: 'facet',
  description: 'React templates to PDF, Word and slides.',
  lang: 'en',
  base: process.env.FACET_SITE_BASE_PATH ?? '/',
  icon: '/brand/favicon.svg',
  logo: '/brand/facet-horizontal-reversed.svg',
  logoText: '',
  globalStyles: path.join(__dirname, 'theme/landing.css'),
  markdown: {
    // Rspress checks links before user remark plugins run, so the `../` links that
    // remarkRepoLinks rewrites to GitHub are exempt from its dead-link check.
    link: { checkDeadLinks: { excludes: (url: string) => url.startsWith('../') } },
    remarkPlugins: [remarkRepoLinks],
  },
  plugins: [
    {
      name: 'facet-repo-docs',
      addPages: () => REFERENCE_PAGES.map(({ slug }) => ({ routePath: `/guide/${slug}`, filepath: path.join(DOCS_DIR, `${slug}.md`) })),
    },
  ],
  themeConfig: {
    darkMode: 'force-dark',
    nav: [
      { text: 'Quick start', link: '/guide/quick-start' },
      { text: 'Docs', link: '/guide/page-sizes', activeMatch: '^/guide/(?!quick-start)' },
    ],
    sidebar: {
      '/guide/': [
        { text: 'Get started', items: [{ text: 'Quick start', link: '/guide/quick-start' }] },
        { text: 'Reference', items: REFERENCE_PAGES.map(({ slug, text }) => ({ text, link: `/guide/${slug}` })) },
      ],
    },
    socialLinks: [{ icon: 'github', mode: 'link', content: GITHUB }],
  },
});
