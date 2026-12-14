import { describe, expect, it } from 'vitest';
import { analyze, compose } from '../src/engageCompose.ts';
import { PRODUCTS } from '../src/products.ts';
import { isEngageApproved } from '../src/engage.ts';
import { textSimilarity } from '../src/bank.ts';

const lib = PRODUCTS[0].engage!.library;
const ctx = (over: Record<string, unknown> = {}) => ({ recentTexts: [] as string[], recentTipIds: [] as string[], rng: () => 0.1, approved: () => true, ...over });
const q = (t: string, c = ctx()) => compose('quote', t, lib, c);
const r = (t: string, c = ctx()) => compose('reply', t, lib, c);

describe('文脈の判定(analyze)', () => {
  it('話題・状況・質問・解決・否定・複数意図', () => {
    expect(analyze('順番待ちの画面で更新を何度も押してしまう').topics).toEqual(['queue']);
    expect(analyze('順番待ちの画面で更新を何度も押してしまう').markers).toContain('refresh');
    expect(analyze('順番待ちって、どうすればいいですか？').isQuestion).toBe(true);
    expect(analyze('順番待ちは問題なかったです。でも決済で止まった').topics).toEqual(['payment']); // 順番待ちは否定されている
    expect(analyze('売り切れの件、解決しました！ありがとう').ambiguous).toBe('resolved');
    expect(analyze('順番待ちも売り切れもつらい').ambiguous).toBe('multiple_topics');
    expect(analyze('順番待ちはどうしたらいいですか？決済はいつ？いつ開始ですか？').ambiguous).toBe('multiple_topics');
    expect(analyze('決済はどうすればいいですか？配送先はいつ入れますか？').ambiguous).toBe('multiple_questions');
    expect(analyze('売り切れで最悪、ふざけるな').ambiguous).toBe('vent_or_sensitive');
    expect(analyze('今日はいい天気ですね。散歩に行きます').ambiguous).toBe('no_topic_or_negated');
    expect(analyze('順番待ち').ambiguous).toBe('too_short');
  });
});

describe('引用: 具体的な状況があり、元の投稿にない補足があるときだけ。曖昧なら見送り', () => {
  it('状況(更新連打)が読み取れ、補足が元の投稿にないとき: あいづち+補足を組み立てる。元の本文は入れない', () => {
    const t = '順番待ちの画面で、更新を何度も押してしまった。結局ずっと待たされる';
    const c = q(t);
    expect(c.ok).toBe(true);
    expect(c.text).toContain('更新を何度も押す状況');
    expect(c.text).toContain('並び直し');
    expect(c.text).not.toContain('結局');
    expect(textSimilarity(c.text!, t)).toBeLessThan(0.3);
  });
  it('具体的な状況がない(ただの話題)・質問・解決済み・否定・複数意図・感情的は、すべて見送り', () => {
    expect(q('順番待ちが長すぎる今日この頃…').reason).toBe('no_specific_situation');
    expect(q('順番待ちの画面で更新を連打したらどうなりますか？').reason).toBe('question_is_for_reply');
    expect(q('順番待ちで更新を何度も押したけど解決しました、ありがとう').reason).toBe('resolved');
    expect(q('順番待ちは問題なかったし、更新も押していない。平和だった').reason).toBe('no_topic_or_negated');
    expect(q('順番待ちと売り切れで更新を押しまくった').reason).toBe('multiple_topics');
    expect(q('売り切れで更新を押しまくって最悪な気分').reason).toBe('vent_or_sensitive');
  });
  it('補足が元の投稿にすでにある場合は、補足にならないので見送り', () => {
    const t = '順番待ちで更新を連打した。並び直しになるって聞いた。開始の合図を待つべきだった';
    expect(q(t).reason).toBe('no_new_useful_supplement');
  });
  it('同文の反復防止: 直近に同じ文を出していたら、同じ組み合わせは使わない(他に無ければ見送り)', () => {
    const t = '順番待ちで更新を何度も押してしまった。落ち着かない';
    const recent: string[] = []; let last = q(t, ctx());
    expect(last.ok).toBe(true);
    for (let i = 0; i < 6 && last.ok; i++) { expect(recent).not.toContain(last.text); recent.push(last.text!); last = q(t, ctx({ recentTexts: recent })); }
    expect(last.ok).toBe(false); // 出せる組み合わせが尽きたら、反復せずに見送り
    expect(last.reason).toBe('repetition_or_too_close_to_target');
  });
  it('承認されていない部品は使わない', () => {
    expect(q('順番待ちの画面で、更新を何度も押してしまった', ctx({ approved: () => false })).reason).toBe('no_new_useful_supplement');
  });
});

describe('返信: 質問・回答を明確に求めていて、1つの話題のときだけ', () => {
  it('質問に直接答える(インストールの質問)。丁寧語', () => {
    const c = r('Userscriptsの入れ方を教えてください');
    expect(c.ok).toBe(true);
    expect(c.text).toContain('App Store');
    expect(c.text).not.toMatch(/https?:/);
  });
  it('状況があれば、あいづち+補足。質問でなければ・複数の質問・解決済みは見送り', () => {
    const c = r('順番待ちの画面で更新を押しても大丈夫ですか？');
    expect(c.ok).toBe(true);
    expect(c.text).toMatch(/更新を何度も押す状況は/);
    expect(r('順番待ち、つらいですよね').reason).toBe('not_a_question');
    expect(r('順番待ちはどうすればいいですか？更新は押していいですか？').reason).toBe('multiple_questions');
    expect(r('順番待ちはどうすればいいですか？と思ってたけど、解決しました').reason).toBe('resolved');
    expect(r('順番待ちって、そもそも何ですか？').reason).toBe('no_new_useful_supplement'); // 状況がなく、答えの部品もない → 見送り
  });
  it('本番の部品は全部承認済み', async () => {
    for (const p of [...lib.tips, ...lib.acks]) expect(await isEngageApproved(p), p.id).toBe(true);
  });
});
