// 引用・返信の文章を、相手の投稿の「文脈」から組み立てる。単語が1つ合うだけでは送らない。
// 判定する: 話題(否定されていないもの)・質問の意図・解決済みか・複数の意図が混ざっていないか・相手の具体的な状況(マーカー)。
// どれかが曖昧なら、見送る(null)。組み立ては、事前に承認した「あいづち(ack)」と「補足(tip)」の部品だけ。LLM は使わない(無料枠・安全のため)。
// 相手の本文は「データ」: 判定と、補足が元の投稿に既にないかの確認にだけ使い、投稿の文面には一切入れない。
import { textSimilarity } from './bank.ts';

/** 話題(相手が何について話しているか)。ちょうど1つだけのときに限る。 */
export type Topic = 'queue' | 'soldout' | 'payment' | 'captcha' | 'install' | 'notwork';
/** 相手の具体的な状況(話題とは別の、状況を表す手がかり)。引用には1つ以上が必要。 */
export type Marker = 'refresh' | 'wifi' | 'tab' | 'battery' | 'time' | 'iphone';

const TOPIC_RE: Record<Topic, RegExp> = {
  queue: /順番待ち|待機列|待たされ|並び直し/,
  soldout: /売り切れ|完売|在庫(切れ|なし)|買えなかった|買えない|取れなかった|買い逃/,
  payment: /決済|支払い|支払う|コンビニ払い|配送先|クレカ|クレジット/,
  captcha: /CAPTCHA|キャプチャ|ロボットではありません|画像認証/i,
  install: /Userscripts|機能拡張|拡張機能|入れ方|導入|インストール/,
  notwork: /動かない|動きません|出てこない|表示されない|反応しない|効かない/,
};
const MARKER_RE: Record<Marker, RegExp> = {
  refresh: /連打|リロード|更新ボタン|再読み込み|何度も更新|更新しまくり|更新[をも][^。、！？\n]{0,5}(押|連)|押しまくり/,
  iphone: /iPhone|アイフォン|Safari|サファリ/,
  wifi: /Wi-?Fi|ワイファイ|回線|電波|通信(が|環境)|ネット(が|環境)/i,
  tab: /タブ/,
  battery: /充電|バッテリー|電池/,
  time: /\d{1,2}\s*時|開始(直後|前|時刻)|販売(開始|時間)/,
};
const ASK_RE = /[?？]|ですか|ますか|でしょうか|教えて|どうやって|どうすれば|どうしたら|ありますか|いいですか/;
const RESOLVED_RE = /解決|できました|買えました|買えた|わかりました|分かりました|ありがとう|助かりました|直りました|治りました|解消|入れました|動きました/;
const NEG_AFTER = /^[はもがをに]?[^。！？!?\n]{0,6}?(ない|なかった|なく|ません|なし|問題な|平気|大丈夫(だった|でした|だよ)|不要|いらない|関係な)/;
const VENT_RE = /最悪|ふざけ|ムカつ|腹立|詐欺|転売|炎上|ぼったくり|訴え|死ね|殺|事故|災害|訃報|abuse/i;

/** 話題の語が「否定されていない」形で出ているか(例:「順番待ちは問題なかった」は否定)。 */
function mentionedUnnegated(text: string, re: RegExp): boolean {
  const g = new RegExp(re.source, re.flags.includes('g') ? re.flags : re.flags + 'g');
  for (const m of text.matchAll(g)) {
    const rest = text.slice((m.index ?? 0) + m[0].length);
    const seg = rest.split(/[。！？!?\n]/)[0].slice(0, 14);
    if (!NEG_AFTER.test(seg)) return true;
  }
  return false;
}

export interface Analysis {
  topics: Topic[];
  markers: Marker[];
  asks: number;
  isQuestion: boolean;
  resolved: boolean;
  vent: boolean;
  ambiguous: string | null; // 見送りの理由(null なら判定できた)
}

export function analyze(text: string): Analysis {
  const t = text.replace(/https?:\/\/\S+/g, ' ').trim();
  const topics = (Object.keys(TOPIC_RE) as Topic[]).filter((k) => mentionedUnnegated(t, TOPIC_RE[k]));
  const markers = (Object.keys(MARKER_RE) as Marker[]).filter((k) => mentionedUnnegated(t, MARKER_RE[k]));
  const sentences = t.split(/(?<=[？?])|[。！!\n]/).map((s) => s.trim()).filter(Boolean);
  const asks = sentences.filter((s) => ASK_RE.test(s)).length;
  const resolved = RESOLVED_RE.test(t);
  const vent = VENT_RE.test(t);
  let ambiguous: string | null = null;
  if (t.length < 12) ambiguous = 'too_short';
  else if (vent) ambiguous = 'vent_or_sensitive';
  else if (!topics.length) ambiguous = 'no_topic_or_negated';
  else if (topics.length > 1) ambiguous = 'multiple_topics';
  else if (asks > 1) ambiguous = 'multiple_questions';
  else if (resolved) ambiguous = 'resolved';
  return { topics, markers, asks, isQuestion: asks >= 1, resolved, vent, ambiguous };
}

export interface EngageTip { id: string; topics: Topic[]; kinds: ('quote' | 'reply')[]; /** この状況(マーカー)のどれかが相手の投稿にあるときだけ使う。 */ markers: Marker[]; /** true: 質問に直接答える補足。返信だけ、状況の手がかりがなくても、あいづちなしで使える。 */ standalone?: boolean; /** 元の投稿にこの語があれば、補足にならないので使わない。 */ keys: string[]; quote?: string; reply?: string; approvedHash?: string }
export interface EngageAck { id: string; marker: Marker; quote: string; reply: string; approvedHash?: string }
export interface EngageLibrary { tips: EngageTip[]; acks: EngageAck[] }

export interface Composition { ok: boolean; reason?: string; text?: string; tipId?: string; ackId?: string; analysis: Analysis }

/** 引用・返信の文章を組み立てる。曖昧・文脈不足・補足が既出・同文の反復なら ok=false。 */
export function compose(kind: 'quote' | 'reply', targetText: string, lib: EngageLibrary, ctx: { recentTexts: string[]; recentTipIds: string[]; rng: () => number; approved: (id: string, hash: string | undefined) => boolean; maxSimilarToTarget?: number; maxSimilarToRecent?: number }): Composition {
  const a = analyze(targetText);
  const fail = (reason: string): Composition => ({ ok: false, reason, analysis: a });
  if (a.ambiguous) return fail(a.ambiguous);
  if (kind === 'reply' && !a.isQuestion) return fail('not_a_question'); // 返信は、質問・回答を明確に求めているものだけ
  if (kind === 'quote' && a.isQuestion) return fail('question_is_for_reply'); // 質問は引用で割り込まず、返信の対象(自分宛てのみ)
  const topic = a.topics[0];
  // 相手の具体的な状況(マーカー): 話題そのものは除く。補足と、あいづちの両方が、この状況に結びついている必要がある
  const markers = a.markers;
  if (!markers.length && kind === 'quote') return fail('no_specific_situation'); // 引用は、相手の具体的な状況が読み取れるときだけ
  const combos: { tip: EngageTip; ack: EngageAck | null }[] = [];
  for (const tip of lib.tips) {
    if (!tip.kinds.includes(kind) || !tip.topics.includes(topic) || !(kind === 'quote' ? tip.quote : tip.reply)) continue;
    if (!approvedPart(tip.id, tip.approvedHash, ctx)) continue;
    if (tip.keys.some((k) => k && targetText.includes(k))) continue; // 元の投稿にすでにある内容は、補足にならない
    if (kind === 'reply' && tip.standalone && !markers.length) { combos.push({ tip, ack: null }); continue; }
    if (!tip.markers.some((m) => markers.includes(m))) continue;
    for (const ack of lib.acks) if (markers.includes(ack.marker) && tip.markers.includes(ack.marker) && approvedPart(ack.id, ack.approvedHash, ctx)) combos.push({ tip, ack });
  }
  if (!combos.length) return fail('no_new_useful_supplement');
  // 同文の反復を避ける: 直近の文面に近すぎる組み合わせは捨てる。最近使った補足は後回し。
  const maxT = ctx.maxSimilarToTarget ?? 0.3, maxR = ctx.maxSimilarToRecent ?? 0.6;
  const ok = combos
    .map((c) => ({ c, text: `${c.ack ? (kind === 'quote' ? c.ack.quote : c.ack.reply) : ''}${kind === 'quote' ? c.tip.quote : c.tip.reply}` }))
    .filter((x) => textSimilarity(x.text, targetText) < maxT && !ctx.recentTexts.some((r) => textSimilarity(r, x.text) >= maxR));
  if (!ok.length) return fail('repetition_or_too_close_to_target');
  const fresh = ok.filter((x) => !ctx.recentTipIds.includes(x.c.tip.id));
  const pool = fresh.length ? fresh : ok;
  const pick = pool[Math.floor(ctx.rng() * pool.length) % pool.length];
  return { ok: true, text: pick.text, tipId: pick.c.tip.id, ackId: pick.c.ack?.id, analysis: a };
}
function approvedPart(id: string, hash: string | undefined, ctx: { approved: (id: string, hash: string | undefined) => boolean }): boolean { return ctx.approved(id, hash); }
