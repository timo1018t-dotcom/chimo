import { describe, expect, it } from 'vitest';
import { readFileSync } from 'node:fs';
import { lintPost } from '../src/lint.ts';
import { xWeightedLength } from '../src/text.ts';
import { PRODUCTS } from '../src/products.ts';
import { approvalHash, isAvailableOn, renderPost } from '../src/bank.ts';

const product = { allowedLinkHosts: ['note.com'], adLabel: null as string | null };
const lint = (body: string, opts: { platform?: 'threads' | 'x'; template?: boolean; p?: { allowedLinkHosts: string[]; adLabel: string | null; lintOff?: string[] } } = {}) =>
  lintPost(body, { platform: opts.platform ?? 'threads', product: opts.p ?? product, template: opts.template ?? false });
const rules = (r: ReturnType<typeof lintPost>) => r.issues.map((i) => i.rule);
const BASE = 'これは安全な文面の頭です。';

describe('リンター: 通る文面', () => {
  it('事実だけの文面は通る(免責の文言がなくても止めない)', () => {
    expect(lint('iPhoneのSafariで動く購入アシストです。販売開始までのカウントダウンを表示します。').ok).toBe(true);
  });
  it('店の名前・短い宣伝文・感嘆符(1つ)は通る', () => {
    expect(lint('iPhoneのSafariで動くメロジョイ購入ツールをnoteで販売しています！\nhttps://note.com/x').ok).toBe(true);
    expect(lint('iPhoneのSafariで動くMellojoyJapan向けの購入ツールです！').ok).toBe(true);
  });
  it('実装済みの機能(自動購入・自動でカート・チェックアウトを開く・高速モード)は書ける', () => {
    expect(lint('販売開始に合わせて、自動で商品を探して、その商品だけのチェックアウト画面を開きます！').ok).toBe(true);
    expect(lint('設定でオンにすると、自動購入でカートに入れて、チェックアウト画面まで進みます。支払いの確定は自分で行います。').ok).toBe(true);
    expect(lint('販売開始から20秒は高速モードで、お店の一覧を約0.2秒ごとに確認します。').ok).toBe(true);
  });
  it('打ち消しの文(画面ロック中の動作は約束しません など)は通る', () => {
    expect(lint('画面ロック中の動作は約束しません。CAPTCHAも回避しません。').ok).toBe(true);
  });
});

describe('リンター: 成功の保証・断定(残す)', () => {
  it.each(['必ず買えます。', '確実に買えるツールです。', '成功率100%です。', '絶対に買える。', '購入を保証します。', '買えることを約束します。'])('%s は落ちる', (s) => {
    const r = lint(BASE + s);
    expect(r.ok).toBe(false);
    expect(rules(r)).toContain('guarantee');
  });
});

describe('リンター: あおり・誇張・実績の誇示(残す)', () => {
  it.each([
    ['今すぐ購入してください。', 'urgency'],
    ['残りわずかです。', 'urgency'],
    ['先着10名限定です。', 'urgency'],
    ['激安です。', 'price_hype'],
    ['すでに100本売れています。', 'sales_brag'],
    ['売上は月50万円です。', 'sales_brag'],
    ['大人気のツールです。', 'sales_brag'],
    ['最強の購入ツールです。', 'superlative'],
    ['業界初の機能です。', 'superlative'],
    ['他のツールより最速です。', 'superlative'],
  ])('%s は落ちる', (s, rule) => {
    expect(rules(lint(BASE + s))).toContain(rule);
  });
});

describe('リンター: 公式・提携を装う表現(残す)', () => {
  it.each(['Mellojoy公式のツールです。', '公式パートナーです。', '店と提携しています。', '公認のツールです。', 'MellojoyJapanも推奨しています。'])('%s は落ちる', (s) => {
    expect(lint(BASE + s).ok).toBe(false);
  });
  it('店の名前だけなら、止めない。「非公式」も通る', () => {
    expect(lint('メロジョイで使うツールです。' + BASE).ok).toBe(true);
    expect(rules(lint('非公式のツールです。' + BASE))).not.toContain('affiliation');
  });
});

describe('リンター: 実装していないこと・未確認の内容(残す)', () => {
  it.each([
    '画面ロック中でも動きます。', 'Androidにも対応しています。', '通知音でお知らせします。',
    'パソコン不要で導入できます。', '在庫を自動で検知します。', 'CAPTCHAを回避します。',
    '決済をおまかせできます。', '支払いを代行します。',
  ])('%s は落ちる', (s) => {
    expect(lint(BASE + s).ok).toBe(false);
  });
});

describe('リンター: 免責の必須チェックは廃止(2026-12-12 の仕様変更)', () => {
  it('「非公式」「保証しません」「関係ありません」がなくても、それだけでは止めない', () => {
    const r = lint('メロジョイ購入ツール、noteで販売中です！iPhoneのSafariで動きます。');
    expect(rules(r)).not.toContain('disclose_unofficial');
    expect(rules(r)).not.toContain('disclose_no_guarantee');
    expect(rules(r)).not.toContain('store_unrelated');
    expect(r.ok).toBe(true);
  });
  it('広告表示(adLabel)を設定したときだけ、先頭の表示を検査する', () => {
    const withLabel = { allowedLinkHosts: ['note.com'], adLabel: '【PR】' };
    expect(rules(lint(BASE, { p: withLabel }))).toContain('ad_label');
    expect(lint('【PR】' + BASE + 'もう少し長い文にします。', { p: withLabel }).ok).toBe(true);
    expect(lint(BASE + 'もう少し長い文にします。').ok).toBe(true); // adLabel なしなら、先頭の表示は要らない
  });
  it('ルールの個別の停止(lintOff)は、指定したルールだけ止める', () => {
    const off = { allowedLinkHosts: ['note.com'], adLabel: null, lintOff: ['emphasis'] };
    expect(lint(BASE + 'すごいです！！', { p: off }).ok).toBe(true);
    expect(rules(lint(BASE + 'すごいです！！'))).toContain('emphasis');
    expect(rules(lint('必ず買えます。' + BASE, { p: off }))).toContain('guarantee');
  });
});

describe('リンター: リンク・形式', () => {
  it('許可したドメイン以外・短縮URL・http は落ちる', () => {
    expect(rules(lint(BASE + 'https://example.com/x'))).toContain('link_host');
    expect(rules(lint('これは安全な文面の頭です。https://bit.ly/abc'))).toContain('link_shortener');
    expect(rules(lint('これは安全な文面の頭です。http://note.com/x'))).toContain('link_https');
    expect(lint('これは安全な文面の頭です。https://note.com/abc/n/n123').ok).toBe(true);
  });
  it('メンション・フォロー依頼・連続の!は落ちる', () => {
    expect(rules(lint('これは安全な文面の頭です。@someone どうぞ'))).toContain('mention');
    expect(rules(lint('これは安全な文面の頭です。フォローしてください'))).toContain('engagement');
    expect(rules(lint('これは安全な文面の頭です!!'))).toContain('emphasis');
  });
  it('置き換えられていないプレースホルダーは落ちる', () => {
    expect(rules(lint('これは安全な文面の頭です。{link}'))).toContain('placeholder_unresolved');
    expect(rules(lint('これは安全な文面の頭です。{foo}', { template: true }))).toContain('placeholder_unknown');
  });
  it('Xの文字数: 全角は2・URLは23。280を超えると落ちる', () => {
    expect(xWeightedLength('あa')).toBe(3);
    expect(xWeightedLength('https://note.com/very/long/path/xxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxx')).toBe(23);
    expect(rules(lint('あ'.repeat(150), { platform: 'x' }))).toContain('length_x');
    expect(rules(lint('あ'.repeat(150), { platform: 'threads' }))).not.toContain('length_threads');
    expect(rules(lint('あ'.repeat(520), { platform: 'threads' }))).toContain('length_threads');
  });
});

describe('投稿バンク案(products/*.json)', () => {
  const p = PRODUCTS[0];
  it('10〜120本ある', () => { expect(p.bank.length).toBeGreaterThanOrEqual(10); expect(p.bank.length).toBeLessThanOrEqual(120); });
  it('IDは重複せず、文面も重複しない', () => {
    expect(new Set(p.bank.map((b) => b.id)).size).toBe(p.bank.length);
    expect(new Set(p.bank.map((b) => b.text)).size).toBe(p.bank.length);
  });
  it('対象のプラットフォームごとに、全部リンターを通る(置き換え後)', () => {
    for (const post of p.bank) {
      const r = renderPost(post, p, { allowPlaceholderLink: true })!;
      for (const pl of post.platforms) {
        const res = lintPost(r.text, { platform: pl, product: p, template: false });
        expect(res.issues, `${post.id} [${pl}]`).toEqual([]);
      }
    }
  });
  it('Xの対象は、日本語でも280(重み付き)に収まる文面が複数ある', () => {
    expect(p.bank.filter((b) => b.platforms.includes('x')).length).toBeGreaterThanOrEqual(8);
  });
  it('価格は販売条件(docs/sales-conditions.json)と一致する', () => {
    const sc = JSON.parse(readFileSync(new URL('../../docs/sales-conditions.json', import.meta.url), 'utf8'));
    // 販売条件の文字列には変更メモが付くことがあるので、金額(例: 1,980)だけを比べる
    expect(p.price.match(/[\d,]+(?=円)/)?.[0]).toBe(String(sc.price).match(/[\d,]+(?=円)/)?.[0]);
  });
  it('承認ずみの文面は、いまの文面と一致している(承認後に文面を変えると、承認が無効になる)', async () => {
    for (const b of p.bank) if (b.approvedHash) expect(b.approvedHash, b.id).toBe(await approvalHash(b));
  });
});

describe('打ち消し: 「期間限定じゃなくて」は、あおりではない', () => {
  it('「期間限定じゃなくて、ずっと無料」は通る。打ち消しのない「期間限定」「今だけ」は、これまでどおり止める', () => {
    expect(rules(lint(BASE + '期間限定じゃなくて、ずっと無料で使えます。'))).not.toContain('urgency');
    expect(rules(lint(BASE + '期間限定ではなく、ずっと無料で使えます。'))).not.toContain('urgency');
    expect(rules(lint(BASE + '期間限定で無料公開中です。'))).toContain('urgency');
    expect(rules(lint(BASE + '今だけ無料です。'))).toContain('urgency');
    expect(rules(lint(BASE + '今すぐ入れてください。'))).toContain('urgency');
  });
});

describe('プレゼント: 贈り物の話は許し、景品を配る話は止める', () => {
  it('子供のクリスマスプレゼントは通る。企画・当選・応募・差し上げる・あげます・抽選は止める', () => {
    expect(rules(lint(BASE + '子供のクリスマスプレゼントに使ってください。'))).not.toContain('engagement');
    expect(rules(lint(BASE + 'その分プレゼントに使ってください🎁'))).not.toContain('engagement');
    for (const bad of ['プレゼント企画をします。', '抽選でプレゼントします。', 'プレゼントを差し上げます。', 'フォローしてプレゼントが当たる。', 'プレゼントを応募してください。', '無料でプレゼントあげます。'])
      expect(rules(lint(BASE + bad))).toContain('engagement');
  });
});

describe('実績・体験の捏造は止める', () => {
  it('実績・口コミ・体験・利用者数は止める。通常の案内は通る', () => {
    for (const bad of ['利用者の声をご紹介します。', '1,000人が利用しています。', '使ってみました！', '実際に買えました。', '実績があります。', '口コミで人気。'])
      expect(rules(lint(BASE + bad))).toContain('fabricated');
    for (const ok of ['無料版を作りました。', '試してみてね。', '入れ方は約2分の動画で紹介してます。'])
      expect(rules(lint(BASE + ok))).not.toContain('fabricated');
  });
});

describe('有料版の訴求: 発行の目安を明示・直前でも間に合う表現は禁止', () => {
  it('有料版に触れて発行の目安がなければ止める。あれば通る', () => {
    expect(rules(lint(BASE + '有料版(買い切り1,980円)があります。'))).toContain('paid_eta');
    expect(rules(lint(BASE + '名前を指定したい方は買い切り1,980円。'))).toContain('paid_eta');
    expect(rules(lint(BASE + '有料版(買い切り1,980円・ライセンス発行は申請後1〜2日が目安)があります。'))).not.toContain('paid_eta');
    expect(rules(lint(BASE + '無料版は対象から1個です。'))).not.toContain('paid_eta');
  });
  it('「直前でも間に合う」「すぐ使える」は止める。打ち消しは通る', () => {
    for (const bad of ['直前でも間に合うよ。', '当日でも間に合います。', '買ったらすぐ使えるよ。', '購入後すぐ使えます。', '即日発行です。'])
      expect(rules(lint(BASE + bad))).toContain('last_minute');
    expect(rules(lint(BASE + '直前だと間に合わないことがあります。'))).not.toContain('last_minute');
  });
});

describe('導線の統一: リンクは無料noteだけ', () => {
  const FREE = 'https://note.com/famous_turkey257/n/ne2d21c943c9d';
  const strict = { allowedLinkHosts: ['note.com'], adLabel: null as string | null, link: FREE, strictLink: true };
  it('strictLink では、product.link 以外のURLは止める(販売noteへの直リンクも)', () => {
    expect(rules(lint(BASE + FREE, { p: strict }))).not.toContain('link_not_unified');
    expect(rules(lint(BASE + 'https://note.com/famous_turkey257/n/nd6cfcf910207', { p: strict }))).toContain('link_not_unified');
    expect(rules(lint(BASE + 'https://note.com/other/n/n1', { p: strict }))).toContain('link_not_unified');
  });
  it('本番の商品: 配信できる全候補(disabled でないもの)は、リンクなし、または無料note1つだけ。{link} は無料noteになる。disabled は選ばれない', async () => {
    const p = PRODUCTS[0];
    expect(p.link).toBe(FREE);
    expect(p.strictLink).toBe(true);
    const live = p.bank.filter((b) => !b.disabled);
    expect(live.length).toBeGreaterThan(40);
    for (const b of live) {
      const r = renderPost(b, p, { allowPlaceholderLink: false })!;
      const urls = r.text.match(/https?:\/\/\S+/g) ?? [];
      expect(urls.every((u) => u === FREE), b.id).toBe(true);
      expect(urls.length, b.id).toBeLessThanOrEqual(1);
    }
    expect(p.bank.filter((b) => b.disabled).every((b) => !isAvailableOn(b, 'threads', '2026-12-20') && !isAvailableOn(b, 'x', '2026-12-20'))).toBe(true);
    expect(p.bank.filter((b) => b.disabled).length).toBeGreaterThan(0);
  });
});
