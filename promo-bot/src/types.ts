// 共通の型。D1 は必要な部分だけを自前で定義する(@cloudflare/workers-types に依存しない)。
export type Platform = 'threads' | 'x';
export type Mode = 'dry_run' | 'live';

export interface D1Result<T> { results: T[]; success: boolean }
export interface D1PreparedStatement {
  bind(...values: unknown[]): D1PreparedStatement;
  first<T = Record<string, unknown>>(): Promise<T | null>;
  all<T = Record<string, unknown>>(): Promise<D1Result<T>>;
  run(): Promise<{ success: boolean; meta: { changes?: number } }>;
}
export interface D1Database { prepare(query: string): D1PreparedStatement }

export interface Env {
  DB: D1Database;
  /** "false" のときだけ実投稿モードの候補になる(さらに D1 の live_ack が必要)。それ以外はドライラン。 */
  DRY_RUN?: string;
  /** 有効にするプラットフォーム(カンマ区切り)。既定は threads のみ。 */
  PLATFORMS?: string;
  /** ここに入れたプラットフォームは、全体が実投稿でも常にドライラン(手動投稿用の文面を記録するだけ)。既定は x。 */
  DRYRUN_PLATFORMS?: string;
  /** "true" で全停止(wrangler の var / secret で即時に止める用)。 */
  FORCE_HALT?: string;
  /** "true" のとき、ドライランに限り、未承認の文面もプレビューとして選ぶ。実投稿では無視される。 */
  PREVIEW_UNAPPROVED?: string;
  ADMIN_KEY?: string;
  THREADS_TOKEN?: string;
  THREADS_USER_ID?: string;
  /** X の公式API(読み取り)の Bearer トークン。未設定なら X 監視は「接続待ち」。 */
  X_BEARER_TOKEN?: string;
  X_CONSUMER_KEY?: string;
  X_CONSUMER_SECRET?: string;
  X_ACCESS_TOKEN?: string;
  X_ACCESS_SECRET?: string;
  /** X の投稿経路。"buffer" のときだけ Buffer(docs/BUFFER_X.md)。それ以外(未設定を含む)は、これまでどおり X の直接API。Buffer は初期は無効。 */
  X_BACKEND?: string;
  /** Buffer の API キー(Secret)。X_BACKEND="buffer" のときだけ使う。 */
  BUFFER_API_TOKEN?: string;
  /** Buffer の X チャンネルのID(service が twitter のもの)。 */
  BUFFER_CHANNEL_ID?: string;
  /** "true" のときだけ、引用・返信(engage)を実投稿する(全体の live との二重の鍵)。それ以外は「planned」の記録だけ。 */
  ENGAGE_LIVE?: string;
}

export interface Deps {
  fetch: typeof fetch;
  sleep: (ms: number) => Promise<void>;
  rng: () => number;
}

export interface BankPost {
  id: string;
  /** 話の切り口。直前と同じ切り口が続かないようにするために使う。 */
  angle: string;
  platforms: Platform[];
  /** 文面の雛形。{price} {link} {product} を使える。 */
  text: string;
  /** 所有者が承認した時点の approvalHash(). 文面を変えると一致しなくなり、投稿されない。 */
  approvedHash?: string;
  approvedAt?: string;
  /**
   * プラットフォームごとの、配信できる日(JST・YYYY-MM-DD・両端を含む)。範囲の外では選ばれない。
   * until がある文面は「季節の文面」: その期間のあいだは、通年の文面より先に選ばれる(クリスマスなど)。
   */
  /** Threads のトピックタグ(この文面だけ。省略時は、プラットフォームの設定 topicTag)。承認の対象ではない。 */
  topicTag?: string;
  availability?: Partial<Record<Platform, { from?: string; until?: string }>>;
  /** 配信から外す理由(空でない文字列なら、どの媒体でも選ばない)。文面は消さずに残す。 */
  disabled?: string;
  /** 'react': X 監視の新着をきっかけに出す「速報」の文面。通常の枠では選ばない。 */
  kind?: 'react';
  /** react の文面が使える時間帯(販売前 11:00〜、販売後 12:00〜13:30 の日本時間。any は問わない)。 */
  phase?: 'before' | 'after' | 'any';
}

export interface Window { startHour: number; endHour: number }
export interface PlatformPolicy {
  postsPerDay: number;
  windows: Window[];
  minIntervalHours: number;
  /** この製品・プラットフォームだけ、同一文面の再投稿までの日数を変える(省略時は製品の cooldownDays)。 */
  cooldownDays?: number;
  /** Threads のトピックタグ(API の topic_tag)。1〜50文字・ピリオドとアンパサンド不可。省略時は付けない。 */
  topicTag?: string;
  /** 1日(日本時間)に出してよい「リンクつきの宣伝」の本数の上限。超えたら、リンクなしの文面だけを選ぶ。省略時は制限なし。 */
  maxLinkPostsPerDay?: number;
  /** 1日(日本時間)に出してよい「リンクなしの通常投稿(速報を含む)」の本数の上限。省略時は制限なし。 */
  maxNormalPostsPerDay?: number;
  /** このプラットフォームでは、これを全部含む文面(リンク込みの最終文面)だけを使う。例: 無料版の note 記事のURL。省略時は制限なし。 */
  textMustInclude?: string[];
  /** この正規表現のどれかに当たる文面は使わない(大文字小文字を区別しない)。省略時は制限なし。 */
  textMustNotMatch?: string[];
}

/** 引用・返信に使う文面。所有者が承認したものだけ使う(approvalHash は id を "engage:<id>" として計算)。 */
/** 引用・返信の文章の部品(あいづち・補足)。事前に承認し、実行時に相手の文脈に合わせて組み立てる(src/engageCompose.ts)。 */
export type { EngageLibrary, EngageTip, EngageAck } from './engageCompose.ts';
export interface EngageConfig {
  enabled: boolean;
  /** キーワード検索の語(例: メロジョイ)。 */
  queries: string[];
  searchType?: 'TOP' | 'RECENT';
  maxPerDay: number;
  /** 引用の1日の上限 / 返信の1日の上限(合計は maxPerDay まで)。 */
  maxQuotePerDay?: number;
  maxReplyPerDay?: number;
  minIntervalHours: number;
  /** 日本時間の、実行してよい時間帯。 */
  windows: Window[];
  /** 同じ相手に、続けて引用・返信しない日数。 */
  authorCooldownDays: number;
  /** これより古い投稿には、引用・返信しない。 */
  maxPostAgeHours: number;
  skipAuthors: string[];
  /** この正規表現に当たる投稿には、引用・返信しない(悲しい話題・転売の話題など)。 */
  skipTextPatterns: string[];
  library: import('./engageCompose.ts').EngageLibrary;
}

export interface ProductConfig {
  engage?: EngageConfig;
  id: string;
  name: string;
  /** 販売ページのURL。未定のうちは null(実投稿では、リンク付きの文面を出さない)。 */
  link: string | null;
  price: string;
  allowedLinkHosts: string[];
  /** true なら、投稿の中のURLは、すべて product.link と同じでなければならない(導線の統一)。 */
  strictLink?: boolean;
  /** 投稿の先頭に付ける表示。広告であることを明示する。null で付けない。 */
  adLabel: string | null;
  /** 所有者が止めたリンターのルールID(例: "emphasis")。ここに書いたルールは検査しない。未指定は、全部検査する。 */
  lintOff?: string[];
  /** 同じ文面を再投稿しない日数。 */
  cooldownDays: number;
  platforms: Partial<Record<Platform, PlatformPolicy>>;
  bank: BankPost[];
}
