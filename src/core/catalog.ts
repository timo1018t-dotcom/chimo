/**
 * メロジョイの商品カタログ(商品名 → 種類ID)。設定のプルダウンで選ぶと、その種類のカートリンク(/cart/<種類ID>:<個数>)を使う。
 * 2026-12-12 版(63件)。更新するときは、このファイルを差し替えて版を上げる(自動更新で利用者に届く)。
 * price は円(不明は null)。checked は、その種類IDが販売ページに出ていたのを最後に確かめた日。
 */
export interface CatalogItem {
  group: string;
  name: string;
  code: string;
  price: number | null;
  checked: string;
  variantId: number;
}

export const CATALOG_VERSION = '2026-12-12';

export const CATALOG: readonly CatalogItem[] = [
  { group: "スフレM（ミディアム・Z072系）", name: "贅沢スフレ", code: "Z072-2", price: 2399, checked: "2026-12-07", variantId: 49841091936496 },
  { group: "スフレM（ミディアム・Z072系）", name: "贅沢スフレ", code: "Z072-5", price: 2399, checked: "2026-12-10", variantId: 49612062621936 },
  { group: "スフレM（ミディアム・Z072系）", name: "いちごスフレ", code: "Z072-8", price: 2399, checked: "2026-12-04", variantId: 49956579901680 },
  { group: "スフレM（ミディアム・Z072系）", name: "いちごスフレ", code: "Z072-15", price: 2399, checked: "2026-12-04", variantId: 51213673431280 },
  { group: "スフレM（ミディアム・Z072系）", name: "シーソルトスフレ", code: "Z072-9", price: 2399, checked: "2026-12-05", variantId: 50481458151664 },
  { group: "スフレM（ミディアム・Z072系）", name: "タロ芋スフレ", code: "Z072-12", price: 2399, checked: "2026-12-12", variantId: 50755623289072 },
  { group: "スフレM（ミディアム・Z072系）", name: "抹茶スフレ", code: "Z072-13", price: 2399, checked: "2026-12-10", variantId: 50358908748016 },
  { group: "スフレL クリーミークリーム", name: "贅沢スフレL（クリーミー）", code: "Z001-1", price: 2599, checked: "2026-12-09", variantId: 47712222806256 },
  { group: "スフレL クリーミークリーム", name: "いちごスフレL（クリーミー）", code: "Z001-2", price: 2599, checked: "2026-12-09", variantId: 47712222839024 },
  { group: "スフレL クリーミークリーム", name: "抹茶スフレL（クリーミー）", code: "Z001-3", price: 2599, checked: "2026-12-09", variantId: 47712222871792 },
  { group: "スフレL クリーミークリーム", name: "シーソルトスフレL（クリーミー）", code: "Z001-4", price: 2599, checked: "2026-12-09", variantId: 48086199894256 },
  { group: "スフレL クリーミークリーム", name: "タロ芋スフレL（クリーミー）", code: "Z001-5", price: 2599, checked: "2026-12-09", variantId: 48086199927024 },
  { group: "スフレL クリーミークリーム", name: "チョコレートスフレL（クリーミー）", code: "Z001-6", price: 2599, checked: "2026-12-09", variantId: 48086199959792 },
  { group: "スフレL ムースクリーム", name: "贅沢スフレL（ムース）", code: "Z001-10", price: 2599, checked: "2026-12-12", variantId: 51268935155952 },
  { group: "スフレL ムースクリーム", name: "チョコレートスフレL（ムース）", code: "Z001-12", price: 2599, checked: "2026-12-12", variantId: 51332797595888 },
  { group: "スフレL ムースクリーム", name: "いちごスフレL（ムース）", code: "Z001-13", price: 2599, checked: "2026-12-12", variantId: 51268935188720 },
  { group: "スフレL ムースクリーム", name: "タロ芋スフレL（ムース）", code: "Z001-14", price: 2599, checked: "2026-12-12", variantId: 51268935221488 },
  { group: "スフレL ムースクリーム", name: "抹茶スフレL（ムース）", code: "Z001-15", price: 2599, checked: "2026-12-12", variantId: 51332796514544 },
  { group: "定番", name: "モメンドウフ（クリーミークリーム）", code: "Z087-1", price: 2399, checked: "2026-12-12", variantId: 50731794399472 },
  { group: "定番", name: "モメンドウフ（ムースクリーム）", code: "Z087-2", price: 2399, checked: "2026-12-12", variantId: 50772836188400 },
  { group: "定番", name: "チョコレコード（もちもちもち）", code: "Z089-1", price: 2799, checked: "2026-12-12", variantId: 50667291476208 },
  { group: "定番", name: "チョコレコード（ムースクリーム）", code: "Z089-2", price: 2799, checked: "2026-12-12", variantId: 50740929528048 },
  { group: "定番", name: "バター", code: "Z002", price: 1599, checked: "2026-12-12", variantId: 47712223985904 },
  { group: "定番", name: "特濃牛乳アイス", code: "Z079-3", price: 2599, checked: "2026-12-12", variantId: 50408637661424 },
  { group: "定番", name: "プレミアム抹茶アイス", code: "Z079-4", price: 2599, checked: "2026-12-12", variantId: 50408637694192 },
  { group: "定番", name: "もこもこ山の野菜＆フルーツパーティー", code: "A040", price: 2799, checked: "2026-12-12", variantId: 50159556395248 },
  { group: "定番", name: "メロイアの暮らしの図鑑", code: "A037", price: 2699, checked: "2026-12-10", variantId: 50271437521136 },
  { group: "定番", name: "トーストスティック、集合！（ムースクリーム）", code: "A036", price: 2799, checked: "2026-12-11", variantId: 49831452737776 },
  { group: "定番", name: "オー！ドーナツー（ムースクリーム）", code: "A041", price: 2899, checked: "2026-12-10", variantId: 50556280537328 },
  { group: "定番", name: "ピザのお届け", code: "A030", price: 2699, checked: "2026-12-03", variantId: 48818747506928 },
  { group: "定番", name: "にぎにぎおにぎり", code: "A032", price: 2699, checked: "2026-12-09", variantId: 49015389946096 },
  { group: "定番", name: "ふわふわ肉球ミルクパフ（ねっとりヨーグルト）", code: "Z078-1", price: 2499, checked: "2026-12-11", variantId: 49968294854896 },
  { group: "定番", name: "ふわふわ肉球ミルクパフ（ムースクリーム）", code: "Z078-2", price: 2499, checked: "2026-12-11", variantId: 50368876839152 },
  { group: "定番", name: "ふわふわ肉球ミルクパフ（もちもちもち）", code: "Z078-3", price: 2499, checked: "2026-12-11", variantId: 50647964614896 },
  { group: "定番", name: "クリームわん（ねっとりヨーグルト）", code: "Z080-1", price: null, checked: "2026-12-01", variantId: 50407745487088 },
  { group: "定番", name: "クリームわん（ムースクリーム）", code: "Z080-2", price: 2399, checked: "2026-12-01", variantId: 50576204202224 },
  { group: "定番", name: "クリームわん（ねっとりヨーグルト-砂糖）", code: "Z080-3", price: null, checked: "2026-12-01", variantId: 50408710832368 },
  { group: "定番", name: "クリームわん（ムースクリーム-砂糖）", code: "Z080-4", price: null, checked: "2026-12-01", variantId: 50576204234992 },
  { group: "定番", name: "いちごショートケーキスライス", code: "Z048-8", price: 2299, checked: "2026-12-11", variantId: 49487400534256 },
  { group: "定番", name: "いちごショートケーキホール（ムースクリーム）", code: "Z048-10", price: 2499, checked: "2026-12-04", variantId: 49494150086896 },
  { group: "定番", name: "ダブルブレッド・極厚仕立て ココナッツアイル", code: "Z060-2", price: 2499, checked: "2026-12-12", variantId: 49734474694896 },
  { group: "定番", name: "スノークラウド", code: "Z060-1", price: null, checked: "2026-11-22", variantId: 49686881304816 },
  { group: "定番", name: "こんがり焼き餅（ムースクリーム）", code: "Z067-3", price: 2499, checked: "2026-12-01", variantId: 49566849630448 },
  { group: "定番", name: "柴犬おしり", code: "Z076-2", price: 2399, checked: "2026-11-27", variantId: 50473733161200 },
  { group: "定番", name: "スウォールマウス", code: "Z084-1", price: null, checked: "2026-11-22", variantId: 50614508191984 },
  { group: "定番", name: "ドカン！やきいも（もちもちもち）", code: "Z092-1", price: 2899, checked: "2026-12-05", variantId: 50702255358192 },
  { group: "定番", name: "ふわふわマシュマロ", code: "Z066-4", price: 2000, checked: "2026-12-01", variantId: 49031641366768 },
  { group: "定番", name: "レインボーウエハース", code: "Z063-2", price: 2499, checked: "2026-12-01", variantId: 48921922273520 },
  { group: "定番", name: "浴衣", code: "Z071-8", price: 2799, checked: "2026-12-01", variantId: 49491752190192 },
  { group: "定番", name: "ハッピー・メロウィーン（もちもちもち）", code: "Z091", price: null, checked: "2026-10-23", variantId: 50597032296688 },
  { group: "人気・季節", name: "メロジョイの日", code: "A043", price: 2799, checked: "2026-12-10", variantId: 51085871874288 },
  { group: "人気・季節", name: "クリスマスジンジャーブレッドシリーズ", code: "Z094", price: 2799, checked: "2026-12-12", variantId: 51244933808368 },
  { group: "人気・季節", name: "Melloya 誕生石ぬいぐるみマスコットシリーズ", code: "B002", price: 3740, checked: "2026-12-12", variantId: 51331910271216 },
  { group: "人気・季節", name: "キングオブバーガー", code: "A028", price: 2899, checked: "2026-12-11", variantId: 48632480399600 },
  { group: "人気・季節", name: "極み・鮨", code: "A039", price: 2899, checked: "2026-12-12", variantId: 50407719010544 },
  { group: "人気・季節", name: "ドーパミン王国シリーズ第二弾", code: "A042", price: 2999, checked: "2026-12-11", variantId: 51203252846832 },
  { group: "人気・季節", name: "ミニランド（2ボックス）", code: "A035", price: 3598, checked: "2026-12-06", variantId: 49705257763056 },
  { group: "人気・季節", name: "ミニランド（かいふうあり・メモかき）", code: "A035", price: 3598, checked: "2026-12-06", variantId: 49705274605808 },
  { group: "人気・季節", name: "空色の鯉物語（ねっとりヨーグルト）", code: "A038", price: 2599, checked: "2026-12-11", variantId: 50041823101168 },
  { group: "人気・季節", name: "クリームまみれ大福シリーズ", code: "A026", price: 2399, checked: "2026-12-02", variantId: 48247107584240 },
  { group: "人気・季節", name: "Melloyaスターウィッシュツリー", code: "D002", price: 4400, checked: "2026-12-12", variantId: 51281641570544 },
  { group: "人気・季節", name: "クリスマスイブの大変身！", code: "Z095-1", price: 2999, checked: "2026-12-12", variantId: 51245492535536 },
  { group: "人気・季節", name: "クリスマス ストッキングのクリームわん", code: "Z095-2", price: 2999, checked: "2026-12-12", variantId: 51245719388400 },
];

/** 種類IDからカタログの商品を探す */
export function catalogById(id: number | undefined | null): CatalogItem | null {
  if (!id) return null;
  return CATALOG.find((c) => c.variantId === id) ?? null;
}

/** カートリンク(お店のURL) */
export function cartLink(origin: string, variantId: number, quantity: number): string {
  return `${origin.replace(/\/+$/, '')}/cart/${variantId}:${Math.max(1, Math.min(99, Math.floor(quantity)))}`;
}

/** 商品名から、一覧で探すときの言葉(かっこ書きを外した部分) */
export function catalogKeyword(item: CatalogItem): string {
  return item.name.replace(/[（(].*$/, '').trim();
}
