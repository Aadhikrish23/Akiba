import tailwindcss from '@tailwindcss/vite';
import react from '@vitejs/plugin-react';
import { defineConfig } from 'vite';

/**
 * Builds Akiba's screens for Hina's shell: `web/dist/plugin.js` (a classic script that reuses the shell's React and
 * router through `window.HinaShared`) and `web/dist/plugin.css` next to it. Run with `pnpm --filter @akiba/web build:hina`.
 * The standalone site is built by `vite.config.ts` and is not touched by this file.
 */
const ROOT = '#akiba-root';

interface PostcssNode {
  type: string;
  name?: string;
  selector?: string;
  selectors?: string[];
  nodes?: PostcssNode[];
  parent?: PostcssNode;
  replaceWith: (...nodes: PostcssNode[]) => void;
  remove: () => void;
}
interface PostcssRoot {
  walkAtRules: (name: string, callback: (rule: PostcssNode) => void) => void;
  walkRules: (callback: (rule: PostcssNode) => void) => void;
}

/** `html`, `body` and `:root` rules become rules about the plugin's own root element. */
function scopeSelector(selector: string): string {
  const sel = selector.trim();
  if (sel.startsWith(ROOT)) return sel;
  // Theme switches sit on the page's <html>: the plugin root is inside it.
  const themed = /^(?::root|html)(\[[^\]]+\])$/.exec(sel);
  if (themed) return `${themed[1]} ${ROOT}`;
  if (sel === ':root' || sel === ':host' || sel === 'html' || sel === 'body') return ROOT;
  const rest = /^(?::root|html|body)\s+(.*)$/.exec(sel);
  if (rest) return `${ROOT} ${rest[1]}`;
  return `${ROOT} ${sel}`;
}

/**
 * Keeps everything the plugin ships inside `#akiba-root` (so it cannot restyle the shell) and takes the rules out of
 * their cascade layers (an unlayered shell rule would otherwise always win over a layered Akiba one).
 */
const scopeToRoot = {
  postcssPlugin: 'akiba-scope-to-root',
  Once(input: unknown) {
    const root = input as PostcssRoot;
    for (;;) {
      let found = false;
      root.walkAtRules('layer', (at) => {
        found = true;
        if (at.nodes) at.replaceWith(...at.nodes);
        else at.remove();
      });
      if (!found) break;
    }
    root.walkRules((rule) => {
      let parent = rule.parent;
      while (parent) {
        if (parent.type === 'atrule' && /keyframes$/i.test(parent.name ?? '')) return;
        parent = parent.parent;
      }
      const scoped = (rule.selectors ?? []).map(scopeSelector);
      rule.selector = [...new Set(scoped)].join(', ');
    });
  },
};

export default defineConfig({
  plugins: [react(), tailwindcss()],
  base: './',
  define: { 'process.env.NODE_ENV': '"production"' },
  css: { postcss: { plugins: [scopeToRoot] } },
  build: {
    outDir: '../../web/dist',
    emptyOutDir: true,
    cssCodeSplit: false,
    // Fonts stay files, as on the standalone site.
    assetsInlineLimit: (file) =>
      file.endsWith('.woff2') || file.endsWith('.woff') ? false : undefined,
    rollupOptions: {
      input: 'src/hina/plugin-entry.ts',
      external: ['react', 'react-dom', 'react/jsx-runtime', 'react-router-dom', 'react-router'],
      output: {
        format: 'iife',
        name: 'HinaPluginAkiba',
        entryFileNames: 'plugin.js',
        // The stylesheet is `plugin.css`; fonts and images go in `assets/`, found relative to it.
        assetFileNames: (asset) =>
          asset.names.some((name) => name.endsWith('.css'))
            ? 'plugin.css'
            : 'assets/[name]-[hash][extname]',
        globals: {
          react: 'HinaShared.React',
          'react-dom': 'HinaShared.ReactDOM',
          'react/jsx-runtime': 'HinaShared.ReactJSXRuntime',
          'react-router-dom': 'HinaShared.ReactRouterDOM',
          // The shell's react-router-dom re-exports everything from react-router.
          'react-router': 'HinaShared.ReactRouterDOM',
        },
      },
    },
  },
});
