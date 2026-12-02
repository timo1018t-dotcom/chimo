// ビルド: dist/ に Chrome で読み込める拡張機能を出力する。
//   node scripts/build.mjs          本番ビルド(ソースマップなし)
//   node scripts/build.mjs --dev    ソースマップつき
import { build } from 'vite';
import { cpSync, existsSync, mkdirSync, readdirSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { dirname, join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { makeIcon } from './icons.mjs';

const root = resolve(dirname(fileURLToPath(import.meta.url)), '..');
const dist = join(root, 'dist');
const dev = process.argv.includes('--dev');
const pkg = JSON.parse(readFileSync(join(root, 'package.json'), 'utf8'));

rmSync(dist, { recursive: true, force: true });
mkdirSync(dist, { recursive: true });

const htmlInputs = {
  sidepanel: join(root, 'sidepanel.html'),
  offscreen: join(root, 'offscreen.html'),
  ...Object.fromEntries(
    readdirSync(join(root, 'mock-store'))
      .filter((f) => f.endsWith('.html'))
      .map((f) => [`mock-${f.replace('.html', '')}`, join(root, 'mock-store', f)]),
  ),
};

const common = {
  configFile: false,
  root,
  base: './',
  logLevel: 'warn',
};

// 1) サイドパネル / オフスクリーン / 模擬サイト(HTML) + バックグラウンド(ES module)
await build({
  ...common,
  build: {
    outDir: dist,
    emptyOutDir: false,
    sourcemap: dev,
    minify: !dev,
    modulePreload: false,
    target: 'chrome116',
    rollupOptions: {
      input: { ...htmlInputs, background: join(root, 'src/background/index.ts') },
      output: {
        entryFileNames: (chunk) => (chunk.name === 'background' ? 'background.js' : 'assets/[name]-[hash].js'),
        chunkFileNames: 'assets/[name]-[hash].js',
        assetFileNames: 'assets/[name]-[hash][extname]',
      },
    },
  },
});

// 2) コンテンツスクリプト(クラシックスクリプトである必要があるため IIFE で別ビルド)
await build({
  ...common,
  build: {
    outDir: dist,
    emptyOutDir: false,
    sourcemap: dev,
    minify: !dev,
    target: 'chrome116',
    lib: { entry: join(root, 'src/content/index.ts'), formats: ['iife'], name: 'StockAssistContent', fileName: () => 'content.js' },
  },
});

// 3) manifest とアイコン
const manifest = readFileSync(join(root, 'manifest.template.json'), 'utf8').replace('__VERSION__', pkg.version);
JSON.parse(manifest); // 構文チェック
writeFileSync(join(dist, 'manifest.json'), manifest);
mkdirSync(join(dist, 'icons'), { recursive: true });
for (const s of [16, 32, 48, 128]) writeFileSync(join(dist, 'icons', `icon${s}.png`), makeIcon(s));

if (!existsSync(join(dist, 'background.js'))) throw new Error('background.js was not generated');
console.log(`built ${pkg.name}@${pkg.version} -> ${dist}${dev ? ' (dev)' : ''}`);
