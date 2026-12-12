/**
 * 管理画面(単一ページ)。Worker から配信し、Cloudflare Access で保護する。
 * 画面内の値はすべて textContent で入れる(HTML として解釈させない)。スマートフォンでも使える作り。
 * ライセンスキーは「発行した直後の1回だけ」表示される(サーバーにはハッシュしか残らない)。
 */
export function adminPageHtml(): string {
  return PAGE;
}

const PAGE = `<!doctype html>
<html lang="ja"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1,viewport-fit=cover">
<title>ライセンス管理</title>
<style>
:root{--bg:#fff;--fg:#1f2433;--muted:#5d6479;--line:#e6e3ef;--acc:#6d3fd8;--soft:#f5f1ff;--bad:#b91c1c;--ok:#15803d;--warn:#b45309}
@media(prefers-color-scheme:dark){:root{--bg:#14121c;--fg:#ece9f6;--muted:#a29fb4;--line:#2f2a42;--acc:#a98bff;--soft:#211c33;--bad:#ff8f80;--ok:#6fd69a;--warn:#f2c46d}}
*{box-sizing:border-box}body{margin:0;background:var(--bg);color:var(--fg);font:15px/1.6 -apple-system,"Hiragino Sans","Yu Gothic UI",sans-serif;padding:16px max(16px,env(safe-area-inset-right)) 48px max(16px,env(safe-area-inset-left))}
h1{font-size:20px;margin:0 0 12px}h2{font-size:16px;margin:20px 0 8px}
nav{display:flex;gap:6px;flex-wrap:wrap;margin-bottom:14px}
button,.btn{font:inherit;min-height:44px;padding:0 14px;border-radius:10px;border:2px solid var(--acc);background:var(--acc);color:#fff;cursor:pointer}
button.sub{background:transparent;color:var(--acc)}button.bad{background:var(--bad);border-color:var(--bad);color:#fff}
nav button[aria-current=true]{outline:3px solid var(--soft);outline-offset:1px}
input,select{font:inherit;min-height:44px;padding:0 10px;border:1px solid var(--line);border-radius:10px;background:var(--bg);color:var(--fg);max-width:100%}
.grid{display:grid;grid-template-columns:repeat(auto-fit,minmax(150px,1fr));gap:10px}
.card{border:1px solid var(--line);border-radius:12px;padding:12px;background:var(--soft)}
.card b{display:block;font-size:22px}
table{width:100%;border-collapse:collapse;font-size:13px}th,td{text-align:left;padding:6px 4px;border-bottom:1px solid var(--line);vertical-align:top;word-break:break-all}
.wrap{overflow-x:auto}.row{display:flex;gap:8px;flex-wrap:wrap;margin:8px 0;align-items:center}
.pill{display:inline-block;padding:1px 8px;border-radius:999px;border:1px solid var(--line);font-size:12px}
.sus{color:var(--bad);font-weight:700}.msg{min-height:1.5em}.keybox{font:700 18px ui-monospace,Menlo,Consolas,monospace;padding:10px;border:2px dashed var(--acc);border-radius:10px;word-break:break-all}
a{color:var(--acc)}
</style></head><body>
<h1>ライセンス管理</h1>
<nav id="nav"></nav>
<div id="msg" class="msg" role="status" aria-live="polite"></div>
<main id="main"></main>
<script>
(function(){
var API='/api/v1/admin/';var main=document.getElementById('main');var msg=document.getElementById('msg');var tab='dash';var confirmKey=null;
function el(t,a,c){var e=document.createElement(t);if(a)for(var k in a){if(k==='class')e.className=a[k];else if(k==='onclick')e.onclick=a[k];else e.setAttribute(k,a[k]);}
 (c===undefined?[]:[].concat(c)).forEach(function(x){e.append(x&&x.nodeType?x:document.createTextNode(String(x)))});return e;}
function say(t,bad){msg.textContent=t;msg.style.color=bad?'var(--bad)':'var(--ok)';}
function fmt(ms){if(!ms)return '-';var d=new Date(ms+9*3600000);return d.toISOString().slice(0,16).replace('T',' ');}
function api(path,opt){return fetch(API+path,opt).then(function(r){return r.json().catch(function(){return {ok:false,message:'応答を読み取れません'}})});}
function post(path,body){return api(path,{method:'POST',headers:{'Content-Type':'application/json'},body:JSON.stringify(body||{})});}
var TABS=[['dash','概要'],['lic','ライセンス'],['issue','発行'],['sus','不正の疑い'],['rst','機種変更申請']];
function nav(){var n=document.getElementById('nav');n.replaceChildren();TABS.forEach(function(t){n.append(el('button',{class:tab===t[0]?'':'sub','aria-current':String(tab===t[0]),onclick:function(){tab=t[0];confirmKey=null;render();}},t[1]));});}
function table(cols,rows){var w=el('div',{class:'wrap'});var t=el('table');t.append(el('tr',null,cols.map(function(c){return el('th',null,c);})));rows.forEach(function(r){t.append(el('tr',null,r.map(function(c){return el('td',null,[c]);})));});w.append(t);return w;}
function render(){nav();main.replaceChildren();({dash:dash,lic:lic,issue:issue,sus:sus,rst:rst})[tab]();}
function dash(){api('stats').then(function(r){if(!r.ok)return say('読み込めませんでした',1);var s=r.stats;var L=[['総販売数',s.sales],['発行数',s.issued],['認証済み',s.active],['未使用',s.unused],['停止中',s.stopped],['本日の認証',s.authToday],['本日の失敗',s.failToday],['不正の疑い(7日)',s.suspicious7d],['機種変更申請',s.pendingResets]];
 var g=el('div',{class:'grid'});L.forEach(function(x){g.append(el('div',{class:'card'},[x[0],el('b',null,x[1])]));});main.append(g);});}
function lic(){var q=el('input',{placeholder:'検索(ID・末尾4文字・購入参照)',id:'q'});var st=el('select',{id:'st'},[['','すべて'],['unused','未使用'],['active','認証済み'],['suspended','一時停止'],['revoked','無効'],['refunded','返金済み']].map(function(o){return el('option',{value:o[0]},o[1]);}));
 var go=el('button',{onclick:load},'検索');var csv=el('a',{class:'btn sub',href:API+'licenses/export.csv'},'CSV');main.append(el('div',{class:'row'},[q,st,go,csv]));var box=el('div');main.append(box);
 function load(){var p='licenses?limit=100';if(q.value)p+='&q='+encodeURIComponent(q.value);if(st.value)p+='&status='+st.value;api(p).then(function(r){box.replaceChildren();if(!r.ok)return say('読み込めませんでした',1);
  box.append(table(['末尾','状態','登録','最終認証','購入参照',''],r.licenses.map(function(l){return [l.key_hint,l.status,l.active_installations+'/'+l.max_installations,fmt(l.last_verified_at),l.purchase_reference||'-',el('button',{class:'sub',onclick:function(){detail(l.id);}},'詳細')];})));});}
 load();}
function detail(id){main.replaceChildren();api('licenses/'+id).then(function(r){if(!r.ok)return say('見つかりません',1);var l=r.license;main.append(el('button',{class:'sub',onclick:function(){tab='lic';render();}},'← 一覧へ'));
 main.append(el('h2',null,'ライセンス …'+l.key_hint+' ('+l.status+')'));
 main.append(table(['項目','内容'],[['ID',l.id],['製品',l.product_id],['購入参照',l.purchase_reference||'-'],['配布ID',l.distribution_id||'-'],['発行',fmt(l.issued_at)],['メモ',l.note||'-']]));
 var acts=[['suspend','一時停止'],['revoke','無効にする'],['restore','利用を再開'],['refund','返金済みにする'],['reset','登録を解除'],['reissue','キーを再発行']];
 var row=el('div',{class:'row'});acts.forEach(function(a){var danger=a[0]!=='restore';row.append(el('button',{class:danger?'bad':'',onclick:function(){var k=id+a[0];if(confirmKey!==k){confirmKey=k;this.textContent='本当に実行(もう一度タップ)';return;}confirmKey=null;post('licenses/'+id+'/'+a[0]).then(function(x){if(x.ok){say('実行しました');if(x.key){main.append(el('h2',null,'新しいキー(この画面でだけ表示されます)'));main.append(el('div',{class:'keybox'},x.key));}else detail(id);}else say(x.message||'失敗しました',1);});}},a[1]));});main.append(row);
 main.append(el('h2',null,'登録されている端末環境'));main.append(table(['ID(先頭)','状態','登録','最終認証','解除'],r.installations.map(function(i){return [i.installation_id.slice(0,8),i.status,fmt(i.activated_at),fmt(i.last_verified_at),fmt(i.released_at)];})));
 main.append(el('h2',null,'履歴'));main.append(table(['日時','種類','結果','疑い'],r.events.map(function(e){return [fmt(e.created_at),e.event_type,e.result+(e.detail?' ('+e.detail+')':''),e.suspicious?el('span',{class:'sus'},'要確認'):''];})));});}
function issue(){var ch=el('input',{id:'ch',value:'note',placeholder:'販売チャネル'});var ref=el('input',{id:'ref',placeholder:'購入参照(note の注文番号など。個人情報は入れない)'});var nt=el('input',{id:'nt',placeholder:'メモ(任意)'});var pid=el('input',{id:'pid',value:'stock-assist-mobile'});var out=el('div');
 main.append(el('h2',null,'ライセンスを発行'));main.append(el('div',{class:'row'},[pid]));main.append(el('div',{class:'row'},[ch,ref]));main.append(el('div',{class:'row'},[nt]));
 main.append(el('button',{onclick:function(){post('licenses',{productId:pid.value,salesChannel:ch.value,purchaseReference:ref.value,note:nt.value}).then(function(r){out.replaceChildren();if(!r.ok)return say(r.error==='conflict'?'この購入は発行済みです':(r.message||'失敗しました'),1);say('発行しました。キーは今だけ表示されます。控えてください。');out.append(el('div',{class:'keybox'},r.key));out.append(el('div',{class:'row'},[el('button',{class:'sub',onclick:function(){navigator.clipboard&&navigator.clipboard.writeText(r.key).then(function(){say('コピーしました');});}},'コピー')]));});}},'発行する'));main.append(out);}
function sus(){api('events?suspicious=1&limit=200').then(function(r){if(!r.ok)return say('読み込めませんでした',1);main.append(el('h2',null,'不正の疑いのあるイベント'));main.append(el('p',null,'IPアドレスの変化だけでは疑いにしていません。確認してから、必要なら利用停止してください。'));
 main.append(table(['日時','種類','結果','ライセンス',''],r.events.map(function(e){return [fmt(e.created_at),e.event_type,e.result+(e.detail?' ('+e.detail+')':''),e.license_id?e.license_id.slice(0,8):'-',e.license_id?el('button',{class:'sub',onclick:function(){detail(e.license_id);}},'詳細'):''];})));});}
function rst(){api('resets').then(function(r){if(!r.ok)return say('読み込めませんでした',1);main.append(el('h2',null,'機種変更・登録解除の申請'));main.append(table(['日時','末尾','理由','連絡先',''],r.requests.map(function(q){return [fmt(q.requested_at),q.key_hint,q.reason||'-',q.contact||'-',el('div',{class:'row'},[el('button',{class:'sub',onclick:function(){detail(q.license_id);}},'確認する'),el('button',{class:'bad',onclick:function(){if(confirmKey!==q.id){confirmKey=q.id;this.textContent='本当に却下(もう一度タップ)';return;}confirmKey=null;post('resets/'+q.id+'/reject').then(function(x){if(x.ok){say('却下しました');render();}else say(x.message||'失敗しました',1);});}},'却下')])];})));});}
render();
})();
</script></body></html>`;
