// 自動更新の置き場所(認証サーバーの静的ファイル)に、販売用の版を置く。
//   node scripts/publish-update.mjs            … dist-mobile の販売用の版を license-server/public/dl/ にコピー
// そのあと、所有者の承認を得て `npx wrangler deploy --config license-server/wrangler.toml` で公開する。
// 置くのは「販売用(難読化・ライセンスあり・更新の場所入り)」だけ。検証版・開発版は置かない。
import { copyFileSync, mkdirSync, readFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';

const root = join(dirname(fileURLToPath(import.meta.url)), '..');
const items = [{ name: 'StockAssist-Mobile', productId: 'stock-assist-mobile' }];
const outDir = join(root, 'license-server', 'public', 'dl');
mkdirSync(outDir, { recursive: true });
for (const it of items) {
  const src = join(root, 'dist-mobile', `${it.name}.user.js`);
  const meta = join(root, 'dist-mobile', `${it.name}.meta.js`);
  const head = readFileSync(src, 'utf8').slice(0, 3000);
  const version = /@version\s+(\S+)/.exec(head)?.[1];
  if (!/@downloadURL\s+https:\/\/\S+\/dl\/stock-assist-mobile\.user\.js/.test(head)) throw new Error(`${it.name}: 更新の場所(@downloadURL)が入っていません。UPDATE_BASE_URL を付けて release でビルドしてください`);
  if (/@name[^\n]*(検証|販売不可)/.test(head) || /@version\s+\S*(VERIFY|dev)/.test(head)) throw new Error(`${it.name}: 販売用の版ではありません`);
  if (!/@version\s+\S+/.test(readFileSync(meta, 'utf8'))) throw new Error(`${it.name}: 見出しのファイルが読めません`);
  copyFileSync(src, join(outDir, `${it.productId}.user.js`));
  copyFileSync(meta, join(outDir, `${it.productId}.meta.js`));
  console.log(`placed ${it.productId} v${version} → license-server/public/dl/`);
}
