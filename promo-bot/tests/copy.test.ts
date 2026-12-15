import { describe, expect, it } from 'vitest';
import { PRODUCTS } from '../src/products.ts';
import { checkCandidate, isApproved } from '../src/bank.ts';

const p = PRODUCTS[0];
const enabled = p.bank.filter((b) => !b.disabled);
const body = (t: string) => t.replace(/https?:\/\/\S+/g, '').trim();

describe('配信文面の日本語・方針の検査(2026-12-15 校正)', () => {
  it('v9-a01(「別の1個じゃ困るよね」)は配信しない。同じ言い回しは、どの候補にも残さない', () => {
    expect(p.bank.find((b) => b.id === 'v9-a01')?.disabled).toBeTruthy();
    const all = [...enabled.map((b) => b.text), ...p.engage!.library.tips.flatMap((t) => [t.quote, t.reply]), ...p.engage!.library.acks.flatMap((a) => [a.quote, a.reply])].filter(Boolean) as string[];
    for (const t of all) expect(t, t.slice(0, 30)).not.toMatch(/別の1個|別の子|\d+個(じゃ|では|を|から|の)/);
  });
  it('置き換えの文は、自然な仮定の言い回しで、無料版は商品を選べないこと・有料版の発行目安を含む', () => {
    const b = enabled.find((x) => x.id === 'v10-a01')!;
    expect(b.text).toContain('「サンタさんにメロンにゃんお願いしたよ！」って言われたら、なんとか見つけてあげたいよね🎄');
    expect(b.text).toContain('無料版は商品を選べない');
    expect(b.text).toContain('ライセンス発行は申請後1〜2日が目安');
  });
  it('有料版に触れる文は、必ず発行目安(申請後1〜2日)を添える。無料版で商品を選べるとは言わない', () => {
    for (const b of enabled) {
      if (/有料版|1,980円/.test(b.text)) expect(b.text, b.id).toMatch(/ライセンス発行は申請後1〜2日が目安/);
      expect(b.text, b.id).not.toMatch(/無料版[^。\n]{0,20}(商品を選べ(る|ます)|商品を指定(でき|できます|する))/);
      expect(b.text, b.id).not.toMatch(/間に合|すぐ使え/);
    }
  });
  it('一律の型を避ける: 同じ結びの行・同じ書き出しが、有効な候補の中で3本を超えて続かない', () => {
    const count = (f: (t: string) => string) => { const m = new Map<string, number>(); for (const b of enabled) { const k = f(body(b.text)); if (k.length >= 8) m.set(k, (m.get(k) ?? 0) + 1); } return Math.max(0, ...m.values()); };
    expect(count((t) => t.split('\n').filter(Boolean).slice(-1)[0] ?? '')).toBeLessThanOrEqual(3);
    expect(count((t) => t.split('\n')[0] ?? '')).toBeLessThanOrEqual(1);
    const withVideo = enabled.filter((b) => /約2分の動画/.test(b.text)).length;
    expect(withVideo).toBeLessThanOrEqual(5);
  });
  it('広告(リンクつき)は別枠。リンクつきは、無料note以外を指さない。有効な候補は全部、承認済みで検査を通る', async () => {
    for (const b of enabled) {
      for (const u of b.text.match(/https?:\/\/\S+/g) ?? []) expect(u, b.id).toBe('https://note.com/famous_turkey257/n/ne2d21c943c9d');
      expect(await isApproved(b), b.id).toBe(true);
      for (const pl of b.platforms) { const c = await checkCandidate(b, pl, p, { allowUnapproved: false, allowPlaceholderLink: false }); if (b.availability?.[pl]?.until || b.availability?.[pl]?.from) continue; expect(c.ok, `${b.id}/${pl}: ${c.reason}`).toBe(true); }
    }
    expect(p.platforms.threads!.maxLinkPostsPerDay).toBe(2);
  });
  it('旧版・価格の煽り・「よく聞く話」の断定は、有効な候補に残さない', () => {
    for (const b of enabled) { expect(b.id, b.id).not.toMatch(/^v4-/); expect(b.text, b.id).not.toMatch(/よく聞く話|高すぎ|強気|何連敗/); }
  });
});
