// 投稿バンク: 承認の検証・文面の組み立て・選び方。
import type { BankPost, Platform, PlatformPolicy, ProductConfig } from './types.ts';
import { lintPost, type LintResult } from './lint.ts';
import { sha256Hex } from './text.ts';

/** 承認の対象は「ID・対象プラットフォーム・文面の雛形」。1文字でも変えると承認は無効になる。 */
export async function approvalHash(p: Pick<BankPost, 'id' | 'platforms' | 'text'>): Promise<string> {
  return sha256Hex(`${p.id}\n${[...p.platforms].sort().join(',')}\n${p.text.trim()}`);
}
export async function isApproved(p: BankPost): Promise<boolean> {
  return !!p.approvedHash && p.approvedHash === (await approvalHash(p));
}

export const DRY_RUN_PLACEHOLDER_LINK = 'https://note.com/dry-run-placeholder';

/** 雛形から、投稿する文面を作る。リンク未設定のときは null(リンク付きの文面は出せない)。 */
export function renderPost(p: BankPost, product: ProductConfig, opts: { allowPlaceholderLink?: boolean } = {}): { text: string; linkIsPlaceholder: boolean } | null {
  let link = product.link;
  let linkIsPlaceholder = false;
  if (p.text.includes('{link}') && !link) {
    if (!opts.allowPlaceholderLink) return null;
    link = DRY_RUN_PLACEHOLDER_LINK;
    linkIsPlaceholder = true;
  }
  let t = p.text.trim().replaceAll('{price}', product.price).replaceAll('{product}', product.name).replaceAll('{link}', link ?? '');
  if (product.adLabel) t = `${product.adLabel}${t}`;
  return { text: t, linkIsPlaceholder };
}

/** プラットフォームごとの、文面の絞り込み(X を、特定の記事への文面だけに限る、など)。合わなければ理由を返す。 */
export function platformTextFilter(text: string, policy: PlatformPolicy | undefined): string | null {
  if (!policy) return null;
  for (const must of policy.textMustInclude ?? []) if (!text.includes(must)) return `must_include:${must}`;
  for (const src of policy.textMustNotMatch ?? []) {
    let re: RegExp;
    try { re = new RegExp(src, 'i'); } catch { return `bad_filter_regex:${src}`; } // 壊れた設定は、安全側(使わない)
    if (re.test(text)) return `must_not_match:${src}`;
  }
  return null;
}

export interface CandidateCheck { ok: boolean; reason?: string; lint?: LintResult }

/** この文面を、このプラットフォームで投稿してよいか(対象・承認・リンター)。 */
export async function checkCandidate(p: BankPost, platform: Platform, product: ProductConfig, opts: { allowUnapproved: boolean; allowPlaceholderLink: boolean }): Promise<CandidateCheck & { text?: string; linkIsPlaceholder?: boolean }> {
  if (!p.platforms.includes(platform)) return { ok: false, reason: 'platform_not_targeted' };
  if (!opts.allowUnapproved && !(await isApproved(p))) return { ok: false, reason: 'not_approved' };
  const tpl = lintPost(p.text, { platform, product, template: true });
  if (!tpl.ok) return { ok: false, reason: 'lint_template', lint: tpl };
  const r = renderPost(p, product, { allowPlaceholderLink: opts.allowPlaceholderLink });
  if (!r) return { ok: false, reason: 'link_unset' };
  const fin = lintPost(r.text, { platform, product, template: false });
  // ドライランのダミーリンクは、ドメイン検査だけ免除する(note.com は許可リストに入っている)
  if (!fin.ok) return { ok: false, reason: 'lint_final', lint: fin };
  if (platformTextFilter(r.text, product.platforms[platform])) return { ok: false, reason: 'platform_filter' };
  return { ok: true, text: r.text, linkIsPlaceholder: r.linkIsPlaceholder };
}

/** この日(JST)に、このプラットフォームで配信できる文面か。 */
export function isAvailableOn(p: BankPost, platform: Platform, jstDate: string): boolean {
  if (p.disabled) return false;
  const a = p.availability?.[platform];
  if (!a) return true;
  if (a.from && jstDate < a.from) return false;
  if (a.until && jstDate > a.until) return false;
  return true;
}
/** 季節の文面(until がある)か。配信できる期間内なら、先に選ぶ。 */
export function isSeasonal(p: BankPost, platform: Platform): boolean {
  return !!p.availability?.[platform]?.until;
}

/** 文字の2文字組の重なり具合(0〜1)。URL・空白・記号を除いて比べる。 */
export function textSimilarity(a: string, b: string): number {
  const grams = (s: string) => { const t = s.replace(/https?:\/\/\S+/g, '').replace(/[\s\p{P}\p{S}]/gu, ''); const o = new Set<string>(); for (let i = 0; i < t.length - 1; i++) o.add(t.slice(i, i + 2)); return o; };
  const A = grams(a), B = grams(b);
  if (!A.size || !B.size) return 0;
  let inter = 0; for (const x of A) if (B.has(x)) inter++;
  return inter / (A.size + B.size - inter);
}
/** リンクつきの宣伝か(本文に URL か {link} がある)。 */
export function hasLink(p: Pick<BankPost, 'text'>): boolean { return /\{link\}|https?:\/\//.test(p.text); }

export interface HistoryEntry { bankId: string; lastAtMs: number; angle?: string }

/**
 * 候補から1つ選ぶ。
 * - クールダウン(cooldownDays)内に使った文面は選ばない(尽きたら投稿しない。再投稿で埋めない)
 * - 一度も使っていない文面を優先
 * - 直前と同じ切り口(angle)は、他に選べるなら避ける
 * - 残りは、乱数でゆらぎをつける
 */
export function pickPost<T extends { post: BankPost }>(cands: T[], history: Map<string, HistoryEntry>, lastAngle: string | undefined, nowMs: number, cooldownDays: number, rng: () => number, weights?: Record<string, number>): T | null {
  const coolMs = cooldownDays * 86400_000;
  let pool = cands.filter((c) => {
    const h = history.get(c.post.id);
    return !h || nowMs - h.lastAtMs >= coolMs;
  });
  if (!pool.length) return null;
  const fresh = pool.filter((c) => !history.has(c.post.id));
  if (fresh.length) pool = fresh;
  const diff = pool.filter((c) => c.post.angle !== lastAngle);
  if (diff.length) pool = diff;
  if (weights) {
    // 切り口ごとの重み(週次の見直しで決まる)。重みがない切り口は 1。
    const w = pool.map((c) => Math.max(0, weights[c.post.angle] ?? 1));
    const total = w.reduce((s, x) => s + x, 0);
    if (total > 0) { let r = rng() * total; for (let i = 0; i < pool.length; i++) { r -= w[i]; if (r < 0) return pool[i]; } }
  }
  return pool[Math.floor(rng() * pool.length) % pool.length];
}
