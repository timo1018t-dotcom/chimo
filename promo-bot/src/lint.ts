// 投稿前リンター。ここで落ちた文面は、承認済みでも投稿しない(最後の安全網)。
// 正規表現による検査なので、言い換えまでは見抜けない。人の承認(approve)が本命で、これは見落としを減らすための網。
import type { Platform, ProductConfig } from './types.ts';
import { THREADS_MAX, X_MAX, threadsLength, xWeightedLength } from './text.ts';

export interface LintIssue { rule: string; message: string; match?: string }
export interface LintResult { ok: boolean; issues: LintIssue[] }
export interface LintContext {
  platform: Platform;
  product: Pick<ProductConfig, 'allowedLinkHosts' | 'adLabel'> & { lintOff?: string[]; link?: string | null; strictLink?: boolean };
  /** true: 雛形({link} などを含む)の検査。false: 投稿直前の、置き換え済みの文面の検査。 */
  template: boolean;
}

interface Rule { id: string; message: string; re: RegExp; negatable?: boolean }

// 「〜しません」「〜ではありません」のような打ち消しが同じ文の中にあれば、その言及は許す。
const NEGATION = /(ません|ありません|できない|しない|いたしません|致しません|行わない|ではない|できかねます|じゃない|じゃなく|ではなく)/;
const NEG_WINDOW = 45;

function isNegated(text: string, end: number): boolean {
  const rest = text.slice(end);
  const stop = rest.search(/[。\n]/);
  const seg = (stop === -1 ? rest : rest.slice(0, stop)).slice(0, NEG_WINDOW);
  return NEGATION.test(seg);
}

const RULES: Rule[] = [
  // 1. 成功の保証・断定
  { id: 'guarantee', message: '購入の成功などを保証・断定する表現', negatable: true,
    re: /(必ず|かならず)(買|購入|手に入|ゲット|取れ|勝|成功)|確実|絶対|間違いなく|100\s*[%％]|百パーセント|買え(ます|る|ました|るよう)|手に入(る|ります)|ゲットでき|(購入|入手)(の|に|が)?(成功|できます|できる)|(約束|保証)|勝て(る|ます)|負けな(い|く)|無敵|負け知らず/ },
  // 1b. 実績・体験・利用者数の捏造(測っていない数字・してもいない体験を言わない)
  { id: 'fabricated', message: '実績・体験・口コミ・利用者数など、裏づけのない主張(でっち上げの禁止)',
    re: /実績|口コミ|レビュー|体験談|利用者の声|ユーザーの声|\d[\d,]*\s*(人|名|件)\s*(が|の|以上)?\s*(利用|使って|購入|ダウンロード|導入)|(買えました|購入できました|ゲットしました|ゲットできました|成功しました|使ってみました|試してみました|届きました|買えたよ)/ },
  // 1c. 有料版は、ライセンス発行に申請後1〜2日かかる。「直前でも間に合う」「すぐ使える」と受け取れる表現は使わない
  { id: 'last_minute', message: '「直前でも間に合う」「すぐ使える」など、発行待ちを無視した表現(有料版のライセンス発行は申請後1〜2日が目安)', negatable: true,
    re: /直前(でも|からでも|に買っても|の購入でも)|(当日|前日)(でも|からでも)(間に合|OK|大丈夫|使え|買え)|間に合(う|い|って|います)|すぐ(に)?(使え|使える|使い始め|発行|届)|即(日|時)?(発行|利用|使用|使え)|購入(後|したら)すぐ|買ったらすぐ/ },
  // 2. 購入をあおる表現
  { id: 'urgency', message: '購入をあおる(急がせる・希少性を強調する)表現', negatable: true,
    re: /今すぐ|急いで|お急ぎ|急げ|残りわずか|残り\d+|先着|(本日|今日|今週|今月)限り|期間限定|数量限定|限定\d+(名|個|本|部)|\d+(名|人|個)(様)?限定|(ラスト|最後の)チャンス|見逃すな|見逃せない|見逃し厳禁|逃すと損|今だけ|今が(買い|チャンス)|なくなる前|売り切れ(る)?前|早い者勝ち/ },
  // 3. 価格・お得さの誇張
  { id: 'price_hype', message: '価格・お得さを誇張する表現',
    re: /激安|格安|最安|大特価|特価|お得|セール|割引|無料(プレゼント|配布)/ },
  // 4. 売上・実績・利益の誇示(note の禁止事項)
  { id: 'sales_brag', message: '売上・販売実績・利益を誇示する表現',
    re: /売上|売れ(て|ました|ています|行き|筋)|完売|累計\s*\d|\d+\s*(本|個|件|人)\s*(突破|販売|売れ)|突破|ベストセラー|大人気|人気(No|ナンバー)|好評(発売|販売|につき)|ご好評|儲|稼|利益|収益|月収|副業/ },
  // 5. 誇大・最上級表現
  { id: 'superlative', message: '誇大な最上級・速さの表現',
    re: /最強|最高|最良|神(ツール|アプリ)|革命|画期的|圧倒的|他にない|唯一|No\.?\s?1|ナンバーワン|日本初|業界初|完璧|万能|最速|爆速|秒速|瞬時|ミリ秒/ }, // 「高速モード」は製品の機能名なので、書いてよい(2026-12-12)。測っていない速さの断定・比較は、引き続き止める
  // 6. 対象店・運営との関係を思わせる表現
  { id: 'affiliation', message: '公式・提携・公認を思わせる表現(「非公式」以外は使わない)',
    re: /(?<!非)公式|オフィシャル|正規(品|販売|ツール)|お墨付き|協力(を得|関係)/ },
  { id: 'affiliation2', message: '提携・公認・認定・認可を思わせる表現', negatable: true,
    re: /提携|公認|認定|認可/ },
  // 店名を出すこと自体は、してよい(2026-12-12)。ただし、お店が推奨・許可・認めている、と読める書き方は、公式を装うことになるので止める。
  { id: 'affiliation3', message: 'お店(運営)が推奨・許可・容認していると読める表現', negatable: true,
    re: /(Mellojoy(Japan)?|メロジョイ(ジャパン)?|お店|店舗|運営(元)?|店側)(も|が|から|は)?[^。\n]{0,6}(推奨|推薦|おすすめ|お薦め|許可|容認|認めて|太鼓判|協力)/i },
  // 7. 実装していないこと・やってはいけないこと
  //    (自動購入・自動でカートに入れる、は実装済みの機能なので、書いてよい。2026-12-12 の仕様変更で、旧 auto_ops ルールを削除)
  //    決済の代行・肩代わりは、実装していない(支払いの確定は購入者が行う)ので、書かない。
  { id: 'payment_proxy', message: '決済・支払いの代行を示す表現(支払いの確定は、購入者が行う。ツールは決済しない)', negatable: true,
    re: /(決済|支払い|購入)(を|の確定を)?(代行|肩代わり|おまかせ|お任せ)|(代わりに|かわりに)(決済|支払|購入を確定)/ },
  { id: 'circumvent', message: 'CAPTCHA・購入制限・順番待ちの回避を思わせる表現', negatable: true,
    re: /(CAPTCHA|キャプチャ|購入制限|数量制限|順番待ち|アクセス制限)[^。]{0,8}(回避|突破|すり抜|無視|バイパス)/i },
  // 8. 実機・実店舗で未確認の内容
  { id: 'unverified_lock', message: '画面ロック中・バックグラウンドでの動作(未確認)', negatable: true,
    re: /(ロック(中|画面)|バックグラウンド|スリープ中)(でも|も|に|で)?[^。]{0,10}(動|作動|通知|使え|お知らせ|監視)/ },
  { id: 'unverified_sound', message: '通知音(実機で未確認)', negatable: true,
    re: /通知音|アラーム|音(で|が)(お知らせ|鳴)/ },
  { id: 'unverified_android', message: 'Android での動作(未確認)', negatable: true, re: /Android|アンドロイド/ },
  { id: 'unverified_pc_free', message: '「パソコン不要」「iPhoneだけで導入」(実機で未確認)',
    re: /(パソコン|PC)(が|は|も)?(いらない|不要|必要ありません|なしで)|iPhoneだけで(導入|セットアップ|完結)/ },
  { id: 'unverified_stock', message: '実店舗での在庫の検知・読み取り・通知(未確認)', negatable: true,
    re: /在庫[^。]{0,12}(検知|読み取|知らせ|通知|自動|チェック)/ },
  // 9. スパム・エンゲージメント誘導
  { id: 'engagement', message: 'フォロー・いいね・拡散の依頼、プレゼント・抽選(スパム扱いのリスク)',
    // 「プレゼント」は、贈り物の話(子供のクリスマスプレゼントなど)は許し、景品を配る話(企画・当選・応募・差し上げる・あげます)だけ止める
    re: /(フォロー|いいね|リポスト|拡散)(して|お願い|で)|プレゼント(企画|キャンペーン|抽選|します|を?(差し上げ|進呈|配|あげ)|が?(当た|当選)|.{0,6}(応募|当選|抽選))|(応募|当選|抽選).{0,6}プレゼント|抽選|キャンペーン|拡散希望|\bRT\b/ },
  { id: 'mention', message: '@メンションは使わない(無関係な相手への宣伝になるため)', re: /@\w/ },
  { id: 'emphasis', message: '感嘆符・疑問符の連続、同じ文字の連続', re: /[!！]{2,}|[?？]{2,}|(.)\1{4,}/ },
];

const SHORTENERS = ['bit.ly', 't.co', 'tinyurl.com', 'goo.gl', 'ow.ly', 'is.gd', 'buff.ly', 'lnkd.in', 't.ly', 'cutt.ly', 'rebrand.ly', 'x.gd', 'amzn.to', 'ift.tt'];

export function lintPost(text: string, ctx: LintContext): LintResult {
  const issues: LintIssue[] = [];
  const add = (rule: string, message: string, match?: string) => issues.push({ rule, message, match });

  for (const r of RULES) {
    const re = new RegExp(r.re.source, r.re.flags.includes('g') ? r.re.flags : r.re.flags + 'g');
    for (const m of text.matchAll(re)) {
      if (r.negatable && isNegated(text, (m.index ?? 0) + m[0].length)) continue;
      add(r.id, r.message, m[0]);
    }
  }

  // (2026-12-12 の仕様変更: 「非公式」「購入の成功は保証しません」「関係ありません」の必須チェックと、店名の使用制限は廃止。
  //  免責の文言が無いことだけを理由に、投稿を止めない。必要な注意事項は、販売ページと利用規約に書く。
  //  一方、成功の保証・公式を装う表現・架空の実績・未確認の機能の断定は、引き続き止める。)

  // 有料版の訴求には、ライセンス発行の目安(申請後1〜2日)を必ず添える
  if (/有料|買い切り|1,980|1980\s*円/.test(text) && !/ライセンス(の)?発行[^。\n]{0,12}1[〜~～-]2日|1[〜~～-]2日[^。\n]{0,12}発行/.test(text)) add('paid_eta', '有料版に触れる文面には「ライセンス発行は申請後1〜2日が目安」を入れる');

  // リンク
  const urls = text.match(/https?:\/\/[^\s]+/g) ?? [];
  if (urls.length > 1) add('links', 'URL は1つまで');
  for (const u of urls) {
    let host = '';
    try { host = new URL(u).hostname.toLowerCase(); } catch { add('link_invalid', 'URL を解釈できない', u); continue; }
    if (ctx.product.strictLink && ctx.product.link && u.replace(/[)）。、.,!！]+$/, '') !== ctx.product.link) add('link_not_unified', '導線の統一: リンクは無料note(product.link)だけ', u);
    if (!u.startsWith('https://')) add('link_https', 'https の URL だけ使う', u);
    if (SHORTENERS.some((s) => host === s || host.endsWith('.' + s))) add('link_shortener', '短縮URL は使わない', u);
    else if (!ctx.product.allowedLinkHosts.some((h) => host === h || host.endsWith('.' + h))) add('link_host', '許可していないドメインの URL', u);
  }

  // 雛形・置き換え済みの検査
  const placeholders = text.match(/\{[a-zA-Z_]+\}/g) ?? [];
  if (ctx.template) {
    for (const p of placeholders) if (!['{price}', '{link}', '{product}'].includes(p)) add('placeholder_unknown', '未知のプレースホルダー', p);
  } else {
    for (const p of placeholders) add('placeholder_unresolved', '置き換えられていないプレースホルダー', p);
    if (ctx.product.adLabel && !text.startsWith(ctx.product.adLabel)) add('ad_label', `先頭に「${ctx.product.adLabel}」がない`);
  }

  // 文字数(プラットフォーム別)
  if (ctx.platform === 'x') {
    const n = xWeightedLength(text.replaceAll('{link}', 'https://x.invalid/' + 'a'.repeat(5)));
    if (n > X_MAX) add('length_x', `X の上限(重み付き${X_MAX})を超える: ${n}`);
  } else {
    const n = threadsLength(text.replaceAll('{link}', 'https://x.invalid/' + 'a'.repeat(30)));
    if (n > THREADS_MAX) add('length_threads', `Threads の上限(${THREADS_MAX}字)を超える: ${n}`);
  }
  if (text.trim().length < 20) add('too_short', '短すぎる');

  // 所有者が止めたルール(products/*.json の lintOff)は、結果から外す。何を止めているかは、approve / lint-bank の表示で分かる。
  const off = new Set(ctx.product.lintOff ?? []);
  const kept = off.size ? issues.filter((i) => !off.has(i.rule)) : issues;
  return { ok: kept.length === 0, issues: kept };
}

export function formatIssues(r: LintResult): string {
  return r.issues.map((i) => `${i.rule}${i.match ? `「${i.match}」` : ''}: ${i.message}`).join(' / ');
}
