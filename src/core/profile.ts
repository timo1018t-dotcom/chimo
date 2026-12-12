/**
 * 配布物(お店)ごとの違い。画面の文言・初期値だけを持つ。動きの違いは、お店ごとのアダプター(src/adapters/)に置く。
 *
 * どの配布物かは、ビルドのときに scripts/build-mobile.mjs が `__STORE__` に入れる(--store=…)。
 * 入っていない(Chrome 拡張・テスト・これまでのビルド)ときは Mellojoy 版。Mellojoy 版の文言は、分ける前とまったく同じ。
 */
declare const __STORE__: string | undefined;

export interface StoreProfile {
  id: 'mellojoy' | 'chiikawa';
  /** 画面の見出し・バージョン表示に使う名前 */
  appTitle: string;
  /** 販売開始時刻の初期値(日本時間) */
  defaultSaleTime: string;
  urlLabel: string;
  urlPlaceholder: string;
  urlNote: string;
  keywordPlaceholder: string;
  optionPlaceholder: string;
  /** 自動購入の注意書きの、最初の段落(動き方の説明) */
  autoNoticeHow: string;
  /** 「いま開いているページから登録」で、一覧ページ+商品名のときの案内 */
  listingWithKeyword: string;
  /** 設定画面の「ほかのアイテム」の説明 */
  itemsNote: string;
  /** 2つ目以降のアイテムに、商品ページのURLが必要か(一覧ページを読まないお店) */
  itemUrlRequired: boolean;
  /** 使い方タブに出す更新履歴(null なら、共通の履歴) */
  changes: { v: string; note: string }[] | null;
}

const MELLOJOY: StoreProfile = {
  id: 'mellojoy',
  appTitle: 'Stock Assist Mobile',
  defaultSaleTime: '12:00',
  urlLabel: 'URL(お店のトップページ、または商品ページ)',
  urlPlaceholder: 'https://www.mellojoyjapan.com/',
  urlNote:
    '商品ページのURLは、販売開始のときに初めて出ることが多いので、ふだんは、お店のトップページのURLを入れてください。販売開始のあとに、一覧から、下の商品名を含む商品を探して開きます。商品ページのURLが分かっているときは、そのURLでも使えます。',
  keywordPlaceholder: '例:&#10;大福&#10;ムースクリーム',
  optionPlaceholder: '例:&#10;ブルーベリー&#10;グアバ',
  autoNoticeHow:
    'オンにすると、販売開始の時刻ちょうどから、画面を切り替えずに、裏で約0.2秒おきにお店のデータを確認し(最初の20秒)、商品が出たら、自動でカートに入れて、チェックアウト画面まで進みます。20秒たっても買えないときは、約2秒おきの再読み込み(最大2分間・60回)に切り替わります。',
  listingWithKeyword: 'いま開いているのは、お店のトップ・一覧ページです。「商品名」があるので、販売開始のあとに、一覧から商品を探して開きます。',
  itemsNote:
    '上の商品のほかにも買いたいものがあるときに追加します(10個まで)。商品名で一覧から探すか、商品ページのURLで確かめます。詳細は、種類の名前か、商品名に含まれる言葉(キャラクター名など)。販売開始のあと、買えるものをまとめて1つのチェックアウトで開きます(買えないものは入れません)。2つ以上のときは、高速モードのあとも約2秒おきに2分まで確かめ、それでも買えなければ止まります。',
  itemUrlRequired: false,
  changes: null,
};

const CHIIKAWA: StoreProfile = {
  id: 'chiikawa',
  appTitle: 'Stock Assist Mobile(ちいかわマーケット版)',
  defaultSaleTime: '11:00',
  urlLabel: 'URL(買いたい商品の、商品ページ)',
  urlPlaceholder: 'https://chiikawamarket.jp/products/…',
  urlNote:
    'ちいかわマーケットは、発売前から商品ページが開けます(「販売開始前」と表示されます)。買いたい商品の商品ページを開いて、上の「いま開いているページから登録」を押してください。高速モードは、商品ページを登録したときだけ動きます。発売日の一覧ページのURLと商品名でも使えますが、そのときは約2秒おきの再読み込みで探します(高速モードは使いません)。',
  keywordPlaceholder: '例:&#10;マスコット&#10;ラバーストラップ',
  optionPlaceholder: '例:&#10;ハチワレ&#10;うさぎ',
  autoNoticeHow:
    'オンにすると、販売開始の時刻ちょうどから、画面を切り替えずに、登録した商品ページのデータを約0.5秒おきに確認し(最初の20秒・一覧ページは読みません)、買えるようになったら、チェックアウト画面を直接開きます。20秒たっても買えないときは、約2秒おきの再読み込み(最大2分間・60回)に切り替わります。希望数量が、お店の購入上限(例: 1会計につき1個まで)を超えるときは、上限まで減らします。',
  listingWithKeyword:
    'いま開いているのは、一覧ページです。「商品名」があるので、販売開始のあとに、一覧から商品を探して開きます(約2秒おきの再読み込み。高速モードは、商品ページを登録したときだけ動きます)。',
  itemsNote:
    '上の商品のほかにも買いたいものがあるときに追加します(10個まで)。買いたい商品の商品ページを開いて「いま開いている商品ページをアイテムに追加」を押してください(商品ページのURLが必要です)。販売開始のあと、買えるものをまとめて1つのチェックアウトで開きます(買えないものは入れません)。お店への通信の量は1つのときと同じにするため、アイテムが多いほど確かめる間隔は広がります(3つなら約1.5秒おき)。',
  itemUrlRequired: true,
  changes: [
    { v: '1.1.0', note: '複数のアイテム(10個まで)と、詳細(種類・キャラクター)・個数を設定できるようにした。買えるものをまとめて1つのチェックアウトで開く。お店への通信の量は、アイテムが1つのときと同じ。' },
    { v: '1.0.0', note: 'ちいかわマーケット版の最初の版。登録した商品ページのデータだけを約0.5秒おきに確認し、買えるようになったらチェックアウトを直接開く。お店の購入上限を超える数量は上限まで減らす。' },
  ],
};

export const PROFILE: StoreProfile = typeof __STORE__ === 'string' && __STORE__ === 'chiikawa' ? CHIIKAWA : MELLOJOY;
