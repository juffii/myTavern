import { BASE_CSS } from '../theme';

export const UI_CSS = `${BASE_CSS}
/* —— the HUD at the top left */
#hy-hud{position:fixed;z-index:2900;left:14px;top:calc(var(--topBarBlockSize,40px) + 12px);width:214px;user-select:none;pointer-events:none}
#hy-hud>*{pointer-events:auto}
#hy-hud:empty{display:none}
.hy .hy-mm{position:relative;width:172px;height:172px}
.hy .hy-disc{position:absolute;inset:0;border-radius:50%;overflow:hidden;background:#09090a;border:2px solid #2c2a28;box-shadow:0 0 0 1px #000,0 10px 30px rgba(0,0,0,.6);cursor:pointer}
.hy .hy-disc::after{content:'';position:absolute;inset:0;border-radius:50%;background:radial-gradient(circle,transparent 50%,rgba(9,9,10,.94) 100%);pointer-events:none}
.hy .hy-disc svg{display:block}
.hy .hy-ring{position:absolute;inset:-6px;border-radius:50%;border:1px solid rgba(179,36,28,.35);pointer-events:none}
.hy .hy-area{position:absolute;top:-3px;left:50%;transform:translateX(-50%);background:var(--hy-bg);border:1px solid #2c2a28;border-radius:9px;font-size:11px;padding:0 9px;color:var(--hy-dim);letter-spacing:.15em;white-space:nowrap;max-width:150px;overflow:hidden;text-overflow:ellipsis}
.hy .hy-rb{position:absolute;width:32px;height:32px;border-radius:50%;background:#121214;border:1px solid #3a3733;font:14px var(--hy-serif);display:flex;align-items:center;justify-content:center;box-shadow:0 3px 10px rgba(0,0,0,.5);transition:border-color .15s,color .15s;padding:0}
.hy .hy-rb:hover,.hy .hy-rb.on{border-color:var(--hy-red2);color:var(--hy-red2)}
.hy .hy-rb i{position:absolute;top:-1px;right:-1px;width:8px;height:8px;border-radius:50%;background:var(--hy-red2);box-shadow:0 0 0 2px #121214}
.hy .hy-clock{margin-top:12px;display:flex;align-items:baseline;gap:10px;padding-left:4px;text-shadow:0 1px 3px #000}
.hy .hy-clock b{font:600 22px/1 var(--hy-mono);letter-spacing:.04em}
.hy .hy-clock span{font:15px var(--hy-serif)}
.hy .hy-stat{margin-top:8px;display:flex;flex-direction:column;gap:5px;padding-left:4px;font-size:12px;text-shadow:0 1px 3px #000}
.hy .hy-sr{display:flex;align-items:center;gap:8px}
.hy .hy-sl{width:26px;color:var(--hy-dim)}
.hy .hy-pips{display:flex;gap:3px}
.hy .hy-pips i{width:18px;height:6px;border-radius:1px;background:#2a2826}
.hy .hy-pips i.w1{background:var(--hy-warn)} .hy .hy-pips i.w2,.hy .hy-pips i.w3{background:var(--hy-red2)}
.hy .hy-mtr{width:60px;height:5px;border-radius:3px;background:#2a2826;overflow:hidden}
.hy .hy-mtr i{display:block;height:100%;background:var(--hy-red)}
.hy .hy-money{font-family:var(--hy-mono)}
#hy-toasts{margin-top:14px;display:flex;flex-direction:column;gap:6px;width:230px}
.hy .hy-toast{background:rgba(12,12,14,.95);border:1px solid var(--hy-line2);border-left:2px solid var(--hy-red2);border-radius:3px;padding:6px 10px;font-size:12.5px;cursor:pointer;animation:hySlide .35s ease;transition:opacity .5s}
.hy .hy-toast.out{opacity:0}
.hy .hy-toast .hy-tk{color:var(--hy-dim);font-size:11px;letter-spacing:.2em;display:block}
.hy .hy-toast b{font:400 14px var(--hy-serif)}
@keyframes hySlide{from{opacity:0;transform:translateX(-14px)}to{opacity:1;transform:none}}

/* —— the windows */
.hy-win{position:fixed;z-index:2910;max-width:calc(100vw - 16px);max-height:calc(100dvh - var(--topBarBlockSize,40px) - 190px);display:flex;flex-direction:column;
  background:rgba(19,19,21,.97);border:1px solid var(--hy-line2);border-radius:4px;box-shadow:0 24px 70px rgba(0,0,0,.65);animation:hyPop .16s ease}
@keyframes hyPop{from{opacity:0;transform:scale(.98)}to{opacity:1;transform:none}}
.hy-win .hy-wh{display:flex;align-items:center;gap:10px;padding:7px 8px 7px 12px;border-bottom:1px solid var(--hy-line);cursor:move;touch-action:none;background:linear-gradient(90deg,rgba(179,36,28,.12),transparent 60%)}
.hy-win .hy-wg{width:22px;height:22px;border-radius:50%;border:1px solid var(--hy-red);color:var(--hy-red2);font:12px var(--hy-serif);display:flex;align-items:center;justify-content:center;flex:none}
.hy-win .hy-wt{font:15px var(--hy-serif);letter-spacing:.3em;flex:1}
.hy-win .hy-wx{background:none;border:0;color:var(--hy-dim);font-size:16px;padding:2px 6px}
.hy-win .hy-wx:hover{color:var(--hy-text)}
.hy-win .hy-wb{overflow-y:auto;padding:14px 16px 16px;scrollbar-width:thin;scrollbar-color:#333 transparent}
.hy .hy-sec{font-size:11.5px;color:var(--hy-dim);letter-spacing:.3em;margin:16px 0 8px;display:flex;align-items:center;gap:8px}
.hy .hy-sec:first-child{margin-top:0}
.hy .hy-sec::after{content:'';flex:1;height:1px;background:var(--hy-line)}
.hy .hy-row{display:flex;justify-content:space-between;gap:12px;padding:2px 0;font-size:13px}
.hy .hy-row>span:first-child{color:var(--hy-dim);flex:none}
.hy .hy-row>span:last-child{text-align:right}
.hy .hy-look{font-size:13px;color:#cbc6ba;line-height:1.7;white-space:pre-wrap}
.hy .hy-hint{font-size:12px;color:var(--hy-faint);margin:6px 0}
.hy .hy-empty{color:var(--hy-faint);font-size:13px;padding:4px 0}
.hy .hy-ok{color:var(--hy-ok)} .hy .hy-warn{color:var(--hy-warn)}
.hy .hy-w0{color:var(--hy-dim)} .hy .hy-w1{color:var(--hy-warn)} .hy .hy-w2,.hy .hy-w3{color:var(--hy-red2)}
.hy .hy-chips{display:flex;flex-wrap:wrap;gap:6px}
.hy .hy-chip{font-size:12px;padding:2px 9px;border:1px solid var(--hy-line2);border-radius:11px;color:var(--hy-text);background:none}
.hy button.hy-chip:hover{border-color:var(--hy-dim)}
.hy .hy-chip.on{border-color:var(--hy-red);color:var(--hy-red2)}
.hy .hy-acts{display:flex;flex-wrap:wrap;gap:5px;justify-content:flex-end}
.hy .hy-a{font-size:12.5px;background:var(--hy-raise);border:1px solid #3a3733;border-radius:3px;padding:2px 10px;transition:border-color .15s,color .15s;white-space:nowrap}
.hy .hy-a:hover:not(:disabled){border-color:var(--hy-red2);color:#fff}
.hy .hy-a:disabled{opacity:.35;cursor:default}
.hy .hy-a.hy-p{background:var(--hy-red);border-color:var(--hy-red);color:#fff}
.hy .hy-a.hy-p:hover:not(:disabled){background:var(--hy-red2)}
.hy .hy-a.on{border-color:var(--hy-red2);color:var(--hy-red2)}
.hy .hy-a.hy-p.on{background:none}
.hy .hy-picker{margin:6px 0 4px;padding:8px 10px;border:1px dashed #3a3733;border-radius:3px}
.hy .hy-pl{font-size:11.5px;color:var(--hy-dim);margin-bottom:5px}
.hy .hy-say{display:flex;gap:6px}
.hy .hy-say input{flex:1;padding:3px 8px;font-size:13px}
.hy .hy-thing{display:flex;justify-content:space-between;align-items:center;gap:10px;padding:5px 0;border-bottom:1px dashed var(--hy-line)}
.hy .hy-tn{font-size:13.5px;min-width:0}
.hy .hy-tn small{display:block;font-size:11.5px;color:var(--hy-faint)}
.hy .hy-card{background:var(--hy-bg);border:1px solid var(--hy-line);border-radius:3px;padding:8px 10px;margin-bottom:6px;font-size:12.5px}
.hy .hy-card .hy-h{font:14.5px var(--hy-serif)}
.hy .hy-meter{height:5px;background:rgba(255,255,255,.07);border-radius:3px;overflow:hidden;margin-top:3px}
.hy .hy-meter i{display:block;height:100%;background:var(--hy-red)}

/* 角色 */
.hy .hy-chars{display:grid;grid-template-columns:160px 1fr;min-height:360px}
.hy .hy-clist{border-right:1px solid var(--hy-line);margin:-14px 0 -16px -16px;padding:6px 0}
.hy .hy-grp{font-size:11px;color:var(--hy-faint);letter-spacing:.25em;padding:8px 14px 4px}
.hy .hy-ci{display:flex;align-items:center;gap:9px;width:100%;text-align:left;background:none;border:0;border-left:2px solid transparent;padding:6px 12px;position:relative}
.hy .hy-ci:hover{background:rgba(255,255,255,.03)}
.hy .hy-ci.on{border-left-color:var(--hy-red2);background:rgba(179,36,28,.08)}
.hy .hy-ci>span:last-child{display:flex;flex-direction:column;min-width:0}
.hy .hy-cn{font-size:13.5px;line-height:1.3;overflow:hidden;text-overflow:ellipsis;white-space:nowrap}
.hy .hy-cs{font-size:11px;color:var(--hy-faint);white-space:nowrap;overflow:hidden;text-overflow:ellipsis}
.hy .hy-near{position:absolute;left:34px;top:28px;width:9px;height:9px;border-radius:50%;background:var(--hy-ok);box-shadow:0 0 0 2px #131315}
.hy .hy-av{width:30px;height:30px;border-radius:50%;flex:none;display:inline-flex;align-items:center;justify-content:center;font:13px var(--hy-serif);background:#24221f;border:1px solid #3a3733}
.hy .hy-av.me{border-color:var(--hy-red2);color:var(--hy-red2)}
.hy .hy-av.big{width:46px;height:46px;font-size:18px}
.hy .hy-av.small{width:18px;height:18px;font-size:10px}
.hy .hy-cdetail{padding-left:16px;min-width:0}
.hy .hy-chead{display:flex;gap:12px;align-items:center;margin-bottom:10px}
.hy .hy-cname{font:18px var(--hy-serif)}
.hy .hy-csub{font-size:12px;color:var(--hy-dim)}
.hy .hy-attrs{display:grid;grid-template-columns:repeat(5,1fr);gap:6px}
.hy .hy-attr{background:var(--hy-bg);border:1px solid var(--hy-line);border-radius:3px;padding:5px 0;text-align:center}
.hy .hy-attr b{display:block;font:600 19px/1.2 var(--hy-mono)}
.hy .hy-attr span{font-size:11px;color:var(--hy-dim)}
.hy .hy-notes{margin:0;padding:0;list-style:none}
.hy .hy-notes li{font-size:13px;padding:3px 0;border-bottom:1px dashed var(--hy-line)}
.hy .hy-notes .hy-t,.hy .hy-ev .hy-t{font:11.5px var(--hy-mono);color:var(--hy-faint);margin-right:6px}

/* 地图 */
.hy .hy-plan{background:#09090a;border:1px solid var(--hy-line);border-radius:3px;overflow:auto;max-height:340px}
.hy .hy-plan svg,.hy .hy-disc svg{display:block}
.hy .hy-plan-bg{fill:#09090a}
.hy .hy-room rect{fill:#1d1c1f;stroke:#55514a;stroke-width:1.2}
.hy .hy-room.here rect{fill:rgba(179,36,28,.2);stroke:var(--hy-red2);stroke-width:1.6}
.hy .hy-room.known rect{fill:#0e0e10;stroke:#4a4740;stroke-dasharray:4 3}
.hy .hy-room.picked rect{stroke:#cfc9bc;stroke-width:2}
.hy .hy-room text{fill:#cfc9bc;text-anchor:middle;dominant-baseline:central;font-family:var(--hy-serif)}
.hy .hy-room.known text{fill:var(--hy-faint)}
.hy .hy-plan .hy-room{cursor:pointer}
.hy .hy-plan .hy-room:hover rect{stroke:#8c877d}
.hy .hy-gap{fill:#09090a}
.hy .hy-door{fill:#8c877d}
.hy .hy-door.shut{fill:var(--hy-red2)}
.hy .hy-door.open{fill:none;stroke:#8c877d}
.hy .hy-path{stroke:#3a3733;stroke-width:2}
.hy .hy-path.rough{stroke-dasharray:3 4}
.hy .hy-stub,.hy .hy-arealabel{fill:var(--hy-faint);font-size:11px}
.hy .hy-stub{text-anchor:middle}
.hy .hy-you{fill:var(--hy-red2)}
.hy .hy-you-ring{fill:none;stroke:var(--hy-red2);animation:hyRing 2.4s ease-out infinite;transform-box:fill-box;transform-origin:center}
@keyframes hyRing{0%{opacity:1;transform:scale(1)}100%{opacity:0;transform:scale(2.6)}}
.hy .hy-dot circle{fill:#cfc9bc}
.hy .hy-dot.dead circle{fill:#5d5a54}
.hy .hy-dot text{fill:#111;font-size:9.5px;text-anchor:middle;dominant-baseline:central}
.hy .hy-legend{font-size:11.5px;color:var(--hy-faint);margin:6px 0 4px;display:flex;gap:12px;flex-wrap:wrap}
.hy .hy-legend span{display:inline-flex;align-items:center;gap:5px}
.hy .hy-legend i{display:inline-block;width:14px;height:9px;border:1px solid}
.hy .hy-legend i.here{border-color:var(--hy-red2);background:rgba(179,36,28,.2)}
.hy .hy-legend i.seen{border-color:#55514a;background:#1d1c1f}
.hy .hy-legend i.known{border:1px dashed #4a4740}

/* 物品 */
.hy .hy-purse{display:flex;align-items:baseline;justify-content:space-between;gap:12px;margin-bottom:12px}
.hy .hy-purse b{font:600 22px var(--hy-mono)}
.hy .hy-slots{display:grid;grid-template-columns:repeat(5,1fr);gap:7px}
.hy .hy-slot{aspect-ratio:1;background:var(--hy-bg);border:1px solid var(--hy-line);border-radius:3px;position:relative;display:flex;flex-direction:column;align-items:center;justify-content:center;gap:2px;padding:4px;text-align:center}
.hy .hy-slot.full{border-color:#34312d;cursor:pointer;background:linear-gradient(180deg,#1b1a1c,#111113)}
.hy .hy-slot.full:hover,.hy .hy-slot.on{border-color:var(--hy-red2)}
.hy .hy-slot .hy-ic{font:20px var(--hy-serif);color:#bdb6a8;line-height:1}
.hy .hy-slot.weapon .hy-ic{color:#c9877f}
.hy .hy-slot .hy-sn{font-size:11px;color:var(--hy-dim);line-height:1.2;max-width:100%;overflow:hidden;text-overflow:ellipsis;white-space:nowrap}
.hy .hy-slot .hy-q{position:absolute;right:4px;bottom:2px;font:11px var(--hy-mono)}
.hy .hy-new-dot{position:absolute;left:4px;top:3px;width:6px;height:6px;border-radius:50%;background:var(--hy-warn)}
.hy .hy-item{margin-top:12px;background:var(--hy-bg);border:1px solid var(--hy-line);border-radius:3px;padding:10px 12px}
.hy .hy-ih{display:flex;justify-content:space-between;align-items:center;gap:8px;margin-bottom:4px}
.hy .hy-in{font:16px var(--hy-serif)}
.hy .hy-tags{display:flex;gap:4px;flex-wrap:wrap;justify-content:flex-end}
.hy .hy-tag{font-size:11px;padding:0 6px;border:1px solid var(--hy-line2);border-radius:8px;color:var(--hy-dim);white-space:nowrap}
.hy .hy-tag.r{border-color:rgba(226,72,61,.5);color:var(--hy-red2)}

/* 线索 */
.hy .hy-rule{font-family:var(--hy-serif);font-size:15px;border-left:2px solid var(--hy-red);padding:6px 0 6px 12px;margin-bottom:8px;background:linear-gradient(90deg,rgba(179,36,28,.08),transparent);white-space:pre-wrap}
.hy .hy-rule small{display:block;font:11.5px var(--hy-sans);color:var(--hy-faint);margin-top:2px}
.hy .hy-clue{background:#17150f;border:1px solid #2e2a20;border-radius:2px;padding:10px 12px;margin-bottom:9px}
.hy .hy-clue .hy-h{font:15px var(--hy-serif);color:#e3dcc9}
.hy .hy-ct{font-size:13px;color:#c9c1ab;margin-top:3px;white-space:pre-wrap}
.hy .hy-cm{display:flex;justify-content:space-between;align-items:center;gap:8px;margin-top:7px;font-size:11.5px;color:var(--hy-faint)}
.hy .hy-knows{display:flex;align-items:center;gap:3px;white-space:nowrap}
.hy .hy-new{font:10px var(--hy-sans);color:#fff;background:var(--hy-red);border-radius:2px;padding:0 4px;letter-spacing:.1em;vertical-align:2px}

/* 记录 */
.hy .hy-gt{font:13px var(--hy-serif);color:var(--hy-dim);margin:12px 0 6px;letter-spacing:.2em}
.hy .hy-gt:first-of-type{margin-top:0}
.hy .hy-tl{position:relative;margin-left:4px}
.hy .hy-tl::before{content:'';position:absolute;left:46px;top:4px;bottom:4px;width:1px;background:var(--hy-line2)}
.hy .hy-ev{display:grid;grid-template-columns:42px 16px 1fr;gap:0 6px;padding:3px 0;font-size:13px;align-items:start}
.hy .hy-ev .hy-t{padding-top:2px;margin:0}
.hy .hy-dot{width:9px;height:9px;border-radius:50%;margin:6px 0 0 1px;background:var(--hy-faint);position:relative;z-index:1;box-shadow:0 0 0 3px rgba(19,19,21,.97)}
.hy .hy-ev .hy-k{font-size:11px;color:var(--hy-dim);margin-right:6px;letter-spacing:.1em}
.hy .hy-ev.c .hy-dot{background:#d8c27a} .hy .hy-ev.e .hy-dot{background:var(--hy-red2)} .hy .hy-ev.d .hy-dot{background:#8aa0c8} .hy .hy-ev.h .hy-dot{background:var(--hy-warn)}
.hy .hy-dice{display:inline-flex;gap:3px;vertical-align:-3px;margin:0 3px}
.hy .hy-dice i{width:16px;height:16px;border:1px solid #6b665d;border-radius:3px;font:600 10.5px/14px var(--hy-mono);font-style:normal;text-align:center}

/* 售卖机 */
.hy .hy-screen{font:12px var(--hy-mono);color:#9fd0c0;background:#0b1513;border:1px solid #1d3530;border-radius:3px;padding:5px 10px;display:flex;justify-content:space-between;gap:10px}
.hy .hy-search{max-width:220px;padding:4px 8px}
.hy .hy-goods{display:grid;grid-template-columns:1fr 1fr;gap:8px}
.hy .hy-good{background:var(--hy-bg);border:1px solid var(--hy-line);border-radius:3px;padding:8px 10px;display:flex;flex-direction:column;gap:3px}
.hy .hy-gn{display:flex;justify-content:space-between;gap:8px;font-size:13.5px}
.hy .hy-gp{font-family:var(--hy-mono);white-space:nowrap}
.hy .hy-gp small{color:var(--hy-dim)}
.hy .hy-gt{font-size:11.5px;color:var(--hy-faint);min-height:17px}
.hy .hy-buy{display:flex;gap:6px;justify-content:flex-end;align-items:center}
.hy .hy-buy input{width:52px;padding:1px 4px;font:12px var(--hy-mono)}

/* —— the action list above the input box */
#hy-actions{padding:0 4px 6px}
#hy-actions .hy-ql{background:rgba(12,12,14,.96);border:1px solid #3a3733;border-left:2px solid var(--hy-red2);border-radius:4px;padding:7px 10px}
#hy-actions .hy-qh{display:flex;justify-content:space-between;gap:10px;font-size:11.5px;color:var(--hy-dim);letter-spacing:.15em;margin-bottom:5px}
#hy-actions .hy-qh span:last-child{letter-spacing:0;color:var(--hy-faint);text-align:right}
#hy-actions .hy-qa{display:flex;flex-wrap:wrap;gap:6px}
#hy-actions .hy-qc{display:inline-flex;align-items:center;gap:6px;font-size:12.5px;background:#1d1b19;border:1px solid #3a3733;border-radius:12px;padding:1px 4px 1px 10px}
#hy-actions .hy-qc.done{border-color:#2f4a34;background:#141c16;padding-right:10px}
#hy-actions .hy-qn{font:11px var(--hy-mono);color:var(--hy-faint)}
#hy-actions .hy-qc button{background:none;border:0;color:var(--hy-faint);padding:0 4px;font-size:12px}
#hy-actions .hy-qc button:hover{color:var(--hy-red2)}

/* —— the same actions under the player's message (the card's regexes make them; the page prefixes message classes with custom-) */
.custom-hy-acts,.hy-acts-msg{display:flex;flex-wrap:wrap;gap:5px;align-items:center;margin-top:4px}
.custom-hy-acts br{display:none}
.custom-hy-acts>b{font-weight:400;font-size:11px;opacity:.6;letter-spacing:.2em;margin-right:2px}
.custom-hy-act{font-size:12.5px;border:1px solid rgba(255,255,255,.18);border-radius:10px;padding:0 9px;opacity:.85}
.custom-hy-done{border-color:rgba(125,154,118,.6)}

/* —— a narrow screen: a smaller HUD, windows as sheets at the bottom */
@media (max-width:760px){
  #hy-hud{left:6px;top:calc(var(--topBarBlockSize,40px) + 6px);transform:scale(.62);transform-origin:top left}
  #hy-toasts{display:none}
  .hy-win{left:0!important;right:0;top:auto!important;bottom:0;width:auto!important;max-width:none;max-height:72dvh;border-radius:8px 8px 0 0}
  .hy-win .hy-wh{cursor:default}
  .hy .hy-chars{grid-template-columns:1fr}
  .hy .hy-clist{margin:0 0 10px;border-right:0;border-bottom:1px solid var(--hy-line);display:flex;overflow-x:auto;padding:0 0 6px}
  .hy .hy-grp{display:none}
  .hy .hy-ci{flex:none;width:auto;border-left:0;border-bottom:2px solid transparent}
  .hy .hy-ci.on{border-bottom-color:var(--hy-red2)}
  .hy .hy-cdetail{padding-left:0}
  .hy .hy-goods{grid-template-columns:1fr}
}

/* —— the system's notices: black paper, red writing */
.hy .hy-notice{position:relative;width:min(460px,100%);background:#050505;border:1px solid #2a0d0b;padding:34px 30px 24px;
  font-family:var(--hy-serif);color:#d3271d;text-align:center;box-shadow:0 0 80px rgba(179,36,28,.18)}
.hy .hy-notice h2{font-size:20px;letter-spacing:.4em;margin:0 0 18px;font-weight:600;color:#e2483d}
.hy .hy-notice p{margin:6px 0;line-height:1.8}
.hy .hy-notice .hy-sum{font-size:26px;margin:16px 0 6px;font-family:var(--hy-mono);letter-spacing:.05em}
.hy .hy-notice .hy-btn{margin-top:18px;background:none;border-color:#5a1610;color:#e2483d}
.hy .hy-notice .hy-btn:hover{border-color:#e2483d}
#hy-dead .hy-mask{background:rgba(0,0,0,.92)}
#hy-dead .hy-big{font-size:44px;letter-spacing:.6em;margin:6px 0 18px;padding-left:.6em}
`;
