/** パネルの見た目。Shadow DOM の中だけに効くので、元のサイトの CSS と干渉しない。 */
export const CSS = `
:host { all: initial; }
* { box-sizing: border-box; font-family: -apple-system, "Hiragino Sans", "Yu Gothic UI", sans-serif; -webkit-tap-highlight-color: transparent; }
.wrap { position: fixed; left: 0; right: 0; bottom: 0; z-index: 2147483646; padding: 8px 8px calc(8px + env(safe-area-inset-bottom)); padding-left: calc(8px + env(safe-area-inset-left)); padding-right: calc(8px + env(safe-area-inset-right)); pointer-events: none; display: flex; justify-content: center; }
.sheet { pointer-events: auto; width: min(100%, 460px); background: #fff; color: #1f2937; border: 1px solid #e5e7eb; border-radius: 18px; box-shadow: 0 8px 28px rgba(0,0,0,.2); max-height: 78vh; max-height: min(78dvh, calc(100dvh - 16px - env(safe-area-inset-top) - env(safe-area-inset-bottom))); overflow: auto; overscroll-behavior: contain; }
.pad { padding: 12px 14px 14px; }
.pill { pointer-events: auto; margin-left: auto; min-height: 48px; padding: 0 16px; border: 0; border-radius: 999px; background: #7c3aed; color: #fff; font-size: 15px; font-weight: 700; box-shadow: 0 4px 14px rgba(124,58,237,.45); display: flex; align-items: center; gap: 8px; max-width: calc(100vw - 16px); touch-action: none; user-select: none; -webkit-user-select: none; -webkit-touch-callout: none; cursor: grab; }
.pill .dot { width: 10px; height: 10px; border-radius: 50%; background: #fff; }
.head { display: flex; align-items: center; justify-content: space-between; gap: 8px; }
.title { font-weight: 800; color: #7c3aed; font-size: 16px; }
.ico { min-width: 44px; min-height: 44px; border: 0; background: none; font-size: 20px; color: #6b7280; }
.badge { display: inline-flex; align-items: center; gap: 6px; padding: 5px 12px; border-radius: 999px; font-weight: 800; font-size: 14px; }
.badge::before { content: ""; width: 9px; height: 9px; border-radius: 50%; background: currentColor; }
.paid-only { display: inline-block; margin-left: 6px; padding: 1px 6px; border-radius: 6px; background: #f3f4f6; color: #6b7280; font-size: 11px; font-weight: 700; vertical-align: middle; }
input:disabled, textarea:disabled, button:disabled { opacity: .6; }
.gray { background: #f3f4f6; color: #4b5563; } .blue { background: #dbeafe; color: #1d4ed8; } .green { background: #dcfce7; color: #15803d; } .orange { background: #ffedd5; color: #c2410c; } .red { background: #fee2e2; color: #b91c1c; }
.detail { font-size: 13px; color: #374151; line-height: 1.6; margin: 6px 0 0; }
.progress { font-size: 13px; color: #1e3a8a; background: #eff6ff; border: 1px solid #bfdbfe; border-radius: 8px; padding: 6px 8px; line-height: 1.5; margin: 6px 0 0; }
.pill-progress { font-size: 11px; color: #1e3a8a; background: #eff6ff; border-radius: 999px; padding: 2px 6px; margin-left: 4px; }
.name { font-size: 15px; font-weight: 700; word-break: break-all; margin: 10px 0 2px; }
.grid { display: grid; grid-template-columns: 1fr 1fr; gap: 6px 12px; font-size: 13px; color: #374151; margin: 6px 0; }
.grid b { color: #111827; }
.clock { font-size: 12px; color: #6b7280; }
.count { font-size: 36px; font-weight: 800; color: #7c3aed; font-variant-numeric: tabular-nums; line-height: 1.2; margin: 4px 0; }
.row { display: flex; gap: 8px; margin: 8px 0; }
.b { flex: 1; min-height: 50px; border: 0; border-radius: 12px; font-size: 16px; font-weight: 800; background: #7c3aed; color: #fff; padding: 0 10px; }
.b.stop { background: #b91c1c; } .b.sub { background: #fff; color: #7c3aed; border: 2px solid #7c3aed; } .b.pink { background: #db2777; } .b.small { min-height: 44px; font-size: 14px; } .b:disabled { background: #d1d5db; color: #fff; border-color: #d1d5db; }
.tabs { display: flex; border-top: 1px solid #e5e7eb; position: sticky; bottom: 0; background: #fff; }
.tabs button { flex: 1; min-height: 48px; border: 0; background: none; font-size: 14px; font-weight: 700; color: #6b7280; border-top: 3px solid transparent; }
.tabs button[aria-current=true] { color: #7c3aed; border-top-color: #7c3aed; }
.note { font-size: 12px; color: #6b7280; line-height: 1.7; margin: 8px 0 0; }
.autowarn { margin: 8px 0; padding: 10px 12px; border-radius: 10px; font-size: 13px; line-height: 1.6; background: #fef3c7; color: #92400e; }
.warn { margin: 8px 0; padding: 10px 12px; border-radius: 10px; font-size: 13px; line-height: 1.6; background: #fef3c7; color: #92400e; }
.notice { margin: 8px 0; padding: 10px 12px; border-radius: 10px; font-size: 13px; line-height: 1.6; background: #ede9fe; color: #4c1d95; display: flex; gap: 8px; align-items: flex-start; }
.notice b { display: block; }
.notice .x { margin-left: auto; min-width: 36px; min-height: 36px; border: 0; background: none; font-size: 18px; color: #6d28d9; }
label.f { display: block; font-size: 13px; font-weight: 700; margin-top: 10px; }
label.f input[type=text], label.f input[type=number], label.f input[type=time], label.f input[type=url] { display: block; width: 100%; min-height: 46px; margin-top: 4px; padding: 0 10px; font-size: 16px; border: 1px solid #d1d5db; border-radius: 10px; background: #fff; color: #111827; }
.err { color: #b91c1c; font-size: 12px; min-height: 1em; font-weight: 600; }
.sw { display: flex; align-items: center; gap: 10px; min-height: 44px; font-size: 14px; font-weight: 600; }
.sw input { width: 24px; height: 24px; accent-color: #7c3aed; }
.log { border-bottom: 1px solid #e5e7eb; padding: 8px 2px; font-size: 12.5px; line-height: 1.5; }
.log .t { color: #6b7280; font-variant-numeric: tabular-nums; }
.log .e { font-weight: 700; color: #111827; }
.log .r { color: #374151; word-break: break-all; }
.empty { text-align: center; color: #6b7280; padding: 28px 0; font-size: 14px; }
.diag { font-size: 12px; color: #374151; line-height: 1.7; padding-left: 16px; margin: 6px 0; }
h3 { font-size: 14px; margin: 14px 0 4px; color: #111827; }
ul.plain { margin: 4px 0; padding-left: 18px; font-size: 13px; line-height: 1.7; color: #374151; }
.overlay { position: fixed; inset: 0; z-index: 2147483647; background: #fff; display: flex; flex-direction: column; padding-top: env(safe-area-inset-top); padding-bottom: env(safe-area-inset-bottom); }
.overlay .bar { padding: 8px 12px; border-bottom: 1px solid #e5e7eb; display: flex; align-items: center; gap: 8px; flex-wrap: wrap; }
.overlay .frame { flex: 1; min-height: 0; }
.scn { width: 100%; text-align: left; border: 1px solid #e5e7eb; background: #fff; border-radius: 12px; padding: 10px 12px; margin: 6px 0; min-height: 56px; font-size: 14px; }
.scn b { display: block; color: #7c3aed; margin-bottom: 2px; }
.scn span { color: #4b5563; font-size: 12.5px; line-height: 1.5; }
.tut { position: fixed; inset: 0; z-index: 2147483647; background: rgba(17,24,39,.55); display: flex; align-items: flex-end; justify-content: center; padding: 12px; padding-bottom: calc(12px + env(safe-area-inset-bottom)); }
.tut .card { background: #fff; border-radius: 18px; padding: 18px; width: min(100%, 460px); }
.tut h2 { margin: 0 0 8px; color: #7c3aed; font-size: 18px; }
.tut p { font-size: 14px; line-height: 1.7; color: #374151; margin: 0 0 10px; }
.box { border: 1px solid #e5e7eb; border-radius: 12px; padding: 12px; margin: 8px 0; background: #faf8ff; }
.dots { text-align: center; color: #9ca3af; letter-spacing: 6px; margin: 4px 0 10px; }
.overlay .bar { background: #fef3c7; }
.overlay .bar .title { color: #92400e; font-weight: 800; }
.b { min-width: 0; overflow-wrap: anywhere; }
label.f textarea, label.f select { max-width: 100%; box-sizing: border-box; }
.item { overflow: hidden; }
/* ---- 画面の統一(v1.6.3 以降): 見出し・余白・配色・ボタンの優先度 ----
   ボタン: 主(.b 紫=開始など) / 停止(.stop 赤) / 副(.sub 枠) / 控えめ(.ghost 消す・初期化) / リハーサル(.rehearsal 点線)
   見出し: h3 は左に帯。余白は 8px の倍数。 */
h3 { margin: 20px 0 8px; padding-left: 8px; border-left: 4px solid #7c3aed; font-size: 14px; line-height: 1.4; }
.notice, .warn, .autowarn, .box { margin: 8px 0; }
.row { gap: 8px; margin: 8px 0; }
.statusbar { margin: 8px 0; padding: 10px 12px; border-radius: 12px; border: 1px solid #e5e7eb; border-left: 6px solid #9ca3af; background: #f9fafb; }
.statusbar[data-tone=blue], .statusbar[data-tone=green] { background: #f0fdf4; border-left-color: #16a34a; }
.statusbar[data-tone=orange] { background: #fff7ed; border-left-color: #ea580c; }
.statusbar[data-tone=red] { background: #fef2f2; border-left-color: #dc2626; }
.statusbar .st-label { font-size: 11px; font-weight: 700; color: #6b7280; margin-bottom: 4px; }
.statusbar .detail { margin: 6px 0 0; }
.b.go { font-size: 18px; min-height: 56px; }
.b.stop { min-height: 56px; font-size: 18px; }
.b.ghost { background: #fff; color: #6b7280; border: 1px solid #d1d5db; font-weight: 700; }
.b.rehearsal { background: #fff; color: #9d174d; border: 2px dashed #db2777; }
.b:disabled.go, .b:disabled.stop { opacity: .45; }
details > summary { min-height: 44px; display: flex; align-items: center; }
.notice[data-testid], ul.diag { overflow-wrap: anywhere; }
@media (max-width: 360px) {
  .row { flex-wrap: wrap; }
  .row .b { flex: 1 1 100%; }
  .b.small { min-height: 44px; }
  .grid { grid-template-columns: 1fr; }
  .count { font-size: 30px; }
}
`;
