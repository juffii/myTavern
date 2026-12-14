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
.hy .hy-set .hy-lead{font-size:12.5px;color:var(--hy-dim);margin:-2px 0 12px;line-height:1.6}
.hy .hy-opts{border:1px solid var(--hy-line);border-radius:6px;background:rgba(255,255,255,.025)}
.hy .hy-opt{padding:11px 14px}
.hy .hy-opt+.hy-opt{border-top:1px solid var(--hy-line)}
.hy .hy-opt.off{opacity:.45}
.hy .hy-ol{display:flex;align-items:center;justify-content:space-between;gap:12px;margin-bottom:7px}
.hy .hy-opt>.hy-ol:last-child{margin-bottom:0}
.hy .hy-ol b{font-weight:500;font-size:13.5px;letter-spacing:.08em}
.hy .hy-set select{appearance:none;-webkit-appearance:none;height:32px;padding:0 28px 0 10px;font-size:13px;background:var(--hy-bg) url("data:image/svg+xml,%3Csvg xmlns='http://www.w3.org/2000/svg' width='10' height='6'%3E%3Cpath d='M1 1l4 4 4-4' fill='none' stroke='%238c877d' stroke-width='1.4'/%3E%3C/svg%3E") no-repeat right 10px center;border-color:#3a3733;border-radius:4px;cursor:pointer;text-overflow:ellipsis}
.hy .hy-set select:hover:not(:disabled){border-color:#5a554e}
.hy .hy-set select:disabled{cursor:default}
.hy .hy-num{display:flex;align-items:center;gap:7px;flex:none}
.hy .hy-num input{width:64px;height:28px;padding:0 8px;font-size:13px;text-align:right;background:var(--hy-bg);color:inherit;border:1px solid #3a3733;border-radius:4px;-moz-appearance:textfield;appearance:textfield}
.hy .hy-num input::-webkit-inner-spin-button,.hy .hy-num input::-webkit-outer-spin-button{-webkit-appearance:none;margin:0}
.hy .hy-num input:hover:not(:disabled){border-color:#5a554e}
.hy .hy-num input:focus{outline:none;border-color:var(--hy-red2)}
.hy .hy-num em{font-style:normal;font-size:12px;color:var(--hy-dim)}
.hy .hy-on{font-size:11.5px;color:var(--hy-faint);margin-top:6px;line-height:1.5}
.hy .hy-on.warn{color:var(--hy-warn)}
.hy .hy-foot{font-size:11.5px;color:var(--hy-faint);margin-top:10px}
.hy .hy-sw{position:relative;display:inline-block;width:36px;height:20px;flex:none;cursor:pointer}
.hy .hy-sw input{position:absolute;opacity:0;width:100%;height:100%;margin:0;padding:0;cursor:pointer}
.hy .hy-sw i{position:absolute;inset:0;border-radius:10px;background:#2a2826;border:1px solid #3a3733;transition:background .15s,border-color .15s;pointer-events:none}
.hy .hy-sw i::after{content:'';position:absolute;top:2px;left:2px;width:14px;height:14px;border-radius:50%;background:var(--hy-dim);transition:transform .15s,background .15s}
.hy .hy-sw input:checked+i{background:rgba(179,36,28,.35);border-color:var(--hy-red)}
.hy .hy-sw input:checked+i::after{transform:translateX(16px);background:var(--hy-red2)}
.hy .hy-sw input:focus-visible+i{outline:1px solid var(--hy-red2);outline-offset:2px}
.hy .hy-band{position:absolute;left:-40px;top:-40px;overflow:visible;pointer-events:none}
.hy .hy-band path{fill:none;stroke:transparent;stroke-width:40px;pointer-events:stroke;cursor:grab}
.hy .hy-rb[data-i]{touch-action:none;transition:border-color .15s,color .15s}
#hy-hud.hy-turning,#hy-hud.hy-turning *{cursor:grabbing!important;user-select:none}
.hy .hy-rb i{position:absolute;top:-1px;right:-1px;width:8px;height:8px;border-radius:50%;background:var(--hy-red2);box-shadow:0 0 0 2px #121214}
.hy .hy-mdot,.hy-back{display:none}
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
  background:#131315;border:1px solid var(--hy-line2);border-radius:4px;box-shadow:0 24px 70px rgba(0,0,0,.65);animation:hyPop .16s ease}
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

/* 地图：窗口里只有地图，点上面的东西弹出它能做的事 */
.hy-win[data-win="地图"] .hy-wb{padding:0;overflow:hidden}
.hy .hy-map{position:relative}
.hy .hy-pad{padding:14px 16px}
.hy .hy-plan{background:#09090a;overflow:auto;max-height:340px;scrollbar-width:thin;scrollbar-color:#333 transparent}
.hy-win .hy-plan{max-height:none;height:min(520px,calc(100dvh - var(--topBarBlockSize,40px) - 250px));border-radius:0 0 4px 4px;overflow:hidden;touch-action:none;cursor:grab;user-select:none}
.hy-win .hy-plan.dragging{cursor:grabbing}
.hy .hy-plan-in{position:relative;transform-origin:0 0}
/* 拖动、缩放的时候交给显卡，停下来再按新的大小重画，放大了也清楚 */
.hy-win .hy-plan.moving .hy-plan-in{will-change:transform}
.hy .hy-zoom{position:absolute;z-index:2;right:8px;bottom:8px;display:flex;flex-direction:column;gap:4px}
.hy .hy-zoom button{width:28px;height:28px;border-radius:4px;border:1px solid #3d3a35;background:rgba(12,11,10,.86);color:#cfc7b6;font-size:14px;line-height:1;cursor:pointer;padding:0}
.hy .hy-zoom button:hover{border-color:#8c867a;color:#fff}
.hy .hy-plan svg,.hy .hy-disc svg{display:block}
.hy .hy-mapbar{position:absolute;z-index:2;top:8px;left:8px;right:8px;display:flex;flex-wrap:wrap;gap:5px;pointer-events:none}
.hy .hy-mapbar .hy-chip{pointer-events:auto;background:rgba(9,9,10,.86);font-size:11.5px}
.hy .hy-floors{display:flex;gap:5px;margin-left:auto}
.hy .hy-plan-bg{fill:#070708}
.hy .hy-plan-bg.region{fill:#121110}
.hy .hy-plan [data-pop]{cursor:pointer}
.hy .hy-hit{fill:transparent}
/* 平面图的地面：材质由副本给，图案在 decor.ts */
.hy .gb.wood{fill:#3d2d21}.hy .gb.tile{fill:#3a3935}.hy .gb.terrazzo{fill:#3b3934}.hy .gb.concrete{fill:#2e2d2a}.hy .gb.carpet{fill:#3b2626}
.hy .gb.mud{fill:#2f2920}.hy .gb.sand{fill:#4a4234}.hy .gb.grass{fill:#233022}.hy .gb.water{fill:#16242c}
.hy .gv{fill:rgba(0,0,0,.1)}.hy .gl{fill:none;stroke:rgba(0,0,0,.45);stroke-width:1}.hy .gg{fill:none;stroke:rgba(255,226,190,.05);stroke-width:1}
.hy .gh{fill:none;stroke:rgba(255,255,255,.05);stroke-width:1}.hy .gh2{fill:rgba(255,255,255,.08)}.hy .gd{fill:rgba(0,0,0,.42)}
.hy .gs{fill:#4a4741}.hy .gs2{fill:#2a2824;stroke:#2a2824}.hy .gb.concrete~ellipse{opacity:.22}.hy .gb.terrazzo~circle{opacity:.55}.hy .gc{fill:none;stroke:rgba(0,0,0,.4);stroke-width:1}.hy .gw{fill:none;stroke:rgba(160,200,220,.16)}
.hy .hy-fogb{fill:#0d0d0e}.hy .hy-fogl{stroke:#19191a;stroke-width:2.2}
.hy .hy-room rect{stroke:none}
.hy .hy-plan .hy-room:hover rect{filter:brightness(1.18)}
.hy .hy-room.picked rect{stroke:#d8d1c2;stroke-width:1.5}
/* 光：玩家所在的房间点着灯，去过的房间暗下去，黑屋子更暗；窗外的夜色照进一点 */
.hy .hy-shade,.hy .hy-spills{pointer-events:none}
.hy .hy-ao0{stop-color:#000;stop-opacity:.6}.hy .hy-ao1{stop-color:#000;stop-opacity:0}
.hy .hy-tint{fill:var(--hy-tint,transparent);opacity:.2}
.hy .hy-lamp0{stop-color:var(--hy-light,#f3c98a);stop-opacity:.22}.hy .hy-lamp1{stop-color:var(--hy-light,#f3c98a);stop-opacity:.08}.hy .hy-lamp2{stop-color:var(--hy-light,#f3c98a);stop-opacity:0}
.hy .hy-dim{fill:#050506;opacity:.42}.hy .hy-dim.dark{opacity:.56}.hy .hy-dim.here{opacity:.22}.hy .hy-dim.dark.here{opacity:.32}
.hy .hy-sp0{stop-color:#a9c6d6;stop-opacity:.15}.hy .hy-sp1{stop-color:#a9c6d6;stop-opacity:0}
/* 墙、窗、门 */
.hy .hy-wall{fill:var(--hy-wall,#5a5248)}
.hy .hy-rail{stroke:#7d746a;stroke-width:1.6}.hy .hy-rail-p{stroke:#7d746a;stroke-width:4;stroke-dasharray:1.6 7}
.hy .hy-wall-fog{stroke:#2c2a27;stroke-width:1.2;stroke-dasharray:4 4}
.hy .hy-win-m rect{fill:#162025}.hy .hy-win-m line{stroke:#93b6c8;stroke-width:1.4}.hy .hy-win-m .hy-hit{fill:transparent}
.hy .hy-win-m.far{opacity:.75}.hy .hy-win-m:hover line,.hy .hy-win-m.picked line{stroke:#fff}
.hy .hy-leaf{stroke:#a07a52;stroke-width:2.4;stroke-linecap:round}
.hy .hy-leaf.closed{stroke:#8d6c4a;stroke-width:3.2}
.hy .hy-leaf.shut{stroke:var(--hy-red2);stroke-width:3.2}
.hy .hy-swing{fill:none;stroke:rgba(225,205,175,.28);stroke-width:1;stroke-dasharray:2 2}
.hy .hy-door{fill:#8c877d}
.hy .hy-door.shut{fill:var(--hy-red2)}
.hy .hy-door.open{fill:none;stroke:#8c877d}
.hy .hy-dm:hover .hy-leaf,.hy .hy-dm.picked .hy-leaf{stroke:#fff}
.hy .hy-dm:hover .hy-swing,.hy .hy-dm.picked .hy-swing{stroke:#c4bcab}
.hy .hy-dm:hover .hy-door,.hy .hy-dm.picked .hy-door{fill:#e0d9ca}
/* 家具：俯视的形状，零件按材质上色 */
.hy .hy-fn>*{stroke:rgba(0,0,0,.55);stroke-width:.8}
.hy .hy-fn .b{fill:#6e665b}.hy .hy-fn .d{fill:#4a433b}.hy .hy-fn .c{fill:#7d6d5d}.hy .hy-fn .w{fill:#6e523b}.hy .hy-fn .w2{fill:#9c7a52}.hy .hy-fn .w3{fill:#5a2b23}
.hy .hy-fn .m{fill:#7d7d78}.hy .hy-fn .g{fill:#36525e}.hy .hy-fn .p{fill:#d3c7b0}.hy .hy-fn .f{fill:#655245}.hy .hy-fn .k{fill:#171513}
.hy .hy-fn .o{fill:#a27c3b}.hy .hy-fn .o2{fill:#866430}.hy .hy-fn .fw{fill:#e4dfd2}.hy .hy-fn .fy{fill:#d3ae4b}.hy .hy-fn .fr{fill:#d93f2c;stroke:none}
.hy .hy-fn .hl{fill:rgba(255,255,255,.13);stroke:none}.hy .hy-fn .lit{fill:#d8c47a}
.hy .hy-fn .l{fill:none;stroke:rgba(0,0,0,.4);stroke-width:1}
.hy .hy-fn .sc{stroke:#a13a2a;stroke-width:1.4;stroke-linecap:round}
.hy .hy-fn .sw{fill:none;stroke:rgba(225,205,175,.3);stroke-dasharray:2 2}
.hy .hy-fn .hit0{fill:transparent;stroke:none}
.hy .hy-plan .hy-fn:hover{filter:brightness(1.4)}
/* 物品：放在什么上面就画在上面，没看过的亮一些 */
.hy .hy-it circle{fill:#e8c67e;stroke:#2a2013;stroke-width:1}
.hy .hy-it .halo{fill:rgba(232,198,126,.2);stroke:none}
.hy .hy-it.looked circle{fill:#a68c5a}.hy .hy-it.looked .halo{fill:none}
.hy .hy-it.far{opacity:.6}
.hy .hy-it .hy-hit{fill:transparent;stroke:none}
.hy .hy-hold .hy-tray{opacity:0;pointer-events:none;transition:opacity .12s}
.hy .hy-hold.open .hy-tray{opacity:1;pointer-events:auto}
.hy .hy-bridge{fill:transparent;pointer-events:none}
/* a mouse shows the list while it is on the thing; a finger opens the thing's popup, and the list with it */
@media (hover:hover){
  .hy .hy-hold:hover .hy-tray{opacity:1;pointer-events:auto}
  .hy .hy-hold:hover .hy-bridge{pointer-events:all}
  .hy .hy-plan .hy-hold:hover .hy-holdhit{fill:rgba(255,255,255,.07)}
}
.hy .hy-tray .bg{fill:rgba(12,11,10,.92);stroke:rgba(232,198,126,.3);stroke-width:1}
.hy .hy-tray line{stroke:rgba(232,198,126,.4);stroke-width:1;stroke-dasharray:2 2}
.hy .hy-row circle{fill:#e8c67e;stroke:#2a2013;stroke-width:1}
.hy .hy-row.looked circle{fill:#a68c5a}
.hy .hy-plan .hy-row:hover .hy-lb,.hy .hy-row.picked .hy-lb{fill:#fff}
.hy .hy-plan .hy-it:hover circle{fill:#fff}
/* 人 */
.hy .hy-tok circle{fill:#2c2925;stroke:#d9d1c1;stroke-width:1.4}
.hy .hy-tok text{fill:#efe8da;font:600 9.5px var(--hy-serif);text-anchor:middle;dominant-baseline:central;pointer-events:none}
.hy .hy-tok.dead circle{fill:#1a1918;stroke:#5d5a54;stroke-dasharray:2 2}
.hy .hy-tok.dead text{fill:#6a665f}
.hy .hy-plan .hy-tok:hover circle,.hy .hy-tok.picked circle{stroke:var(--hy-red2);stroke-width:2}
.hy .hy-you{fill:var(--hy-red2);stroke:#ffd9d0;stroke-width:1.6}
.hy .hy-you-ring{fill:none;stroke:var(--hy-red2);animation:hyRing 2.4s ease-out infinite;transform-box:fill-box;transform-origin:center}
@keyframes hyRing{0%{opacity:1;transform:scale(1)}100%{opacity:0;transform:scale(2.6)}}
/* 名字 */
.hy .hy-lb{font-family:var(--hy-serif);text-anchor:middle;dominant-baseline:central;paint-order:stroke;stroke:#0b0a09;stroke-width:3px;stroke-linejoin:round;fill:#e9e0cd;letter-spacing:.04em}
.hy .hy-lb.looked{fill:#a69e8f}.hy .hy-lb.far{opacity:.62}
.hy .hy-lb.lft{text-anchor:start}.hy .hy-lb.it{fill:#edca84}.hy .hy-lb.it.looked{fill:#b19864}
.hy .hy-lb.win{fill:#a9c4d1}.hy .hy-lb.door{fill:#d9c7a7}.hy .hy-lb.shop{fill:#e3907f}
.hy .hy-lb.pp{fill:#efe8da}.hy .hy-lb.pp.dead{fill:#7d7870}
.hy .hy-plan .hy-lb:hover{fill:#fff}.hy .hy-lb.picked{fill:#ff8b7a}
.hy .hy-rn{fill:rgba(226,214,194,.5);font-family:var(--hy-serif);letter-spacing:.25em;paint-order:stroke;stroke:#0b0a09;stroke-width:2.5px;pointer-events:none}
.hy .hy-rn.here{fill:#e89c8a}
.hy .hy-rn.known{fill:#4d4943;stroke:none;text-anchor:middle;dominant-baseline:central;letter-spacing:.15em}
.hy .hy-sel{fill:none;stroke:var(--hy-red2);stroke-width:1.5;stroke-dasharray:4 3;pointer-events:none}
.hy .hy-path{stroke:#3a3733;stroke-width:2}
.hy .hy-path.rough{stroke-dasharray:3 4}
.hy .hy-stub,.hy .hy-arealabel{fill:var(--hy-faint);font-size:11px}
.hy .hy-arealabel{letter-spacing:.2em}
.hy .hy-stub{text-anchor:middle}
.hy .hy-plan .hy-stub:hover,.hy .hy-stub.picked{fill:#cfc9bc}
.hy .hy-stair rect{fill:rgba(9,9,10,.7);stroke:#6e685d;stroke-dasharray:3 2}
.hy .hy-stair text{fill:#b5ad9c;font-size:10px;text-anchor:middle;dominant-baseline:central;pointer-events:none}
.hy .hy-stair:hover rect,.hy .hy-stair.picked rect{stroke:#e0d9ca}
/* 室外：俯视的地形、路、地点的小图，没到过的地方在雾里 */
.hy .hy-regionv .hy-plan-bg{fill-opacity:1}
.hy .hy-beach{fill:none;stroke:#544a37;stroke-width:16;stroke-linejoin:round;pointer-events:none}
.hy .hy-sea{stroke:none;pointer-events:none}
.hy .hy-foam{fill:none;stroke:rgba(200,225,232,.14);stroke-width:7;pointer-events:none}
.hy .hy-foam2{fill:none;stroke:rgba(210,232,238,.42);stroke-width:1.2;pointer-events:none}
.hy .sea-b{fill:#0f222b}.hy .sea-w{fill:none;stroke:rgba(150,195,212,.16);stroke-width:1.1}
.hy .hy-ter{pointer-events:none;stroke:rgba(0,0,0,.35);stroke-width:1}
.hy .hill-b{fill:#29251e}.hy .hill-l{stroke:#3a342a;stroke-width:1.6}
.hy .hy-ter.t-深海{fill:#04080c;stroke:none}.hy .hy-deep{fill:none;stroke:rgba(90,130,160,.35);stroke-width:1.4;stroke-dasharray:6 5;pointer-events:none}
.hy .wood-b{fill:#1a2418}.hy .wood-t{fill:#22301f}.hy .wood-t2{fill:#1f2b1c}
.hy .hy-rfog{fill:#060708;opacity:.55;pointer-events:none}
.hy .hy-regionv .gb.grass{fill:#2c3828}.hy .hy-regionv .gb.mud{fill:#3a3327}.hy .hy-regionv .gb.sand{fill:#51483a}
.hy .hy-roads{pointer-events:none}
.hy .hy-road-c{fill:none;stroke:#15130f;stroke-width:6.5;stroke-linecap:round}
.hy .hy-road{fill:none;stroke:#7a6a4e;stroke-width:3.4;stroke-linecap:round}
.hy .hy-road-c.drive{stroke:#141414;stroke-width:8}.hy .hy-road.drive{stroke:#4c4c4a;stroke-width:5}
.hy .hy-road.trail{stroke:#8b7a59;stroke-width:1.5;stroke-dasharray:3 4}
.hy .hy-road.by{stroke:rgba(185,215,228,.55);stroke-width:1.6;stroke-dasharray:1.5 5}
.hy .hy-min{pointer-events:none}
.hy .hy-min rect{fill:rgba(12,11,10,.85);stroke:rgba(200,185,150,.25)}
.hy .hy-min text{fill:#b9ad93;font:9.5px var(--hy-mono);text-anchor:middle;dominant-baseline:central}
.hy .hy-min.by rect{stroke:rgba(150,195,212,.35)}.hy .hy-min.by text{fill:#9cbccb}
.hy .ic-wall{fill:#4d443a}.hy .ic-roof{fill:#7a5a44}.hy .ic-roof2{fill:#5a4233}.hy .ic-ridge{stroke:#9a7558;stroke-width:1}
.hy .ic-tree{fill:#22331f;stroke:rgba(0,0,0,.4)}.hy .ic-leaf{fill:#2f4529}
.hy .ic-rock{fill:#56534d;stroke:#2c2a26;stroke-width:1}
.hy .ic-boat{fill:#6b4e36;stroke:#2a1e14}.hy .ic-deck{stroke:#8c6a4b;stroke-width:1}.hy .ic-cabin{fill:#c9c0ae;stroke:#2a1e14;stroke-width:.6}
.hy .ic-ring{fill:none;stroke:rgba(190,220,232,.45);stroke-width:1.2}.hy .ic-buoy{fill:#b9cdd6;stroke:#1b2a31}
.hy .ic-ground{fill:#4b4334;stroke:#2a251c;stroke-width:1}.hy .ic-dot{fill:#c9bda0}
.hy .hy-mk.known{opacity:.45}
.hy .hy-mk .ring{fill:none;stroke:var(--hy-red2);stroke-width:1.6;opacity:.9}
.hy .hy-mk .glow{pointer-events:none}
.hy .hy-plan .hy-mk:hover{filter:brightness(1.4)}
.hy .hy-mk.picked .ring,.hy .hy-mk.picked .ic-ground{stroke:#e0d9ca}
.hy .hy-lb.pl{font-size:11.5px;letter-spacing:.08em}
.hy .hy-lb.pl.here{fill:#ff8b7a}.hy .hy-lb.pl.known{fill:#77726a}
.hy .hy-lb.blk{fill:#d9cdb3}
.hy .hy-count rect{fill:#e9e4d8}
.hy .hy-count text{fill:#111;font:bold 9px sans-serif;text-anchor:middle;dominant-baseline:central}
.hy .hy-block .sh{fill:rgba(0,0,0,.5)}.hy .hy-block .wall{fill:#4a4239;stroke:#1d1a16}
.hy .hy-block .roof{fill:#6e6152}.hy .hy-block .roof2{fill:#554a3e}
.hy .hy-block.here .wall{stroke:var(--hy-red2);stroke-width:1.6}
.hy .hy-plan .hy-block:hover{filter:brightness(1.3)}.hy .hy-block.picked .wall{stroke:#e0d9ca;stroke-width:1.6}
/* 地图上的弹出框：一张小卡片，带一个指向点到的东西的尖角；能做的事是一列菜单 */
.hy .hy-pop{position:absolute;z-index:3;width:max-content;min-width:150px;max-width:236px;transform-origin:0 0;transform:scale(calc(1 / var(--k,1))) translate(-50%,14px);background:#151412;border:1px solid #3d3a35;border-radius:5px;box-shadow:0 12px 30px rgba(0,0,0,.75);font-size:13px;cursor:default}
.hy .hy-pop.up{transform:scale(calc(1 / var(--k,1))) translate(-50%,calc(-100% - 14px))}
.hy .hy-pop::before{content:'';position:absolute;left:calc(50% + var(--ax,0px));top:-6px;width:10px;height:10px;background:#151412;border:solid #3d3a35;border-width:1px 0 0 1px;transform:translateX(-50%) rotate(45deg)}
.hy .hy-pop.up::before{top:auto;bottom:-6px;transform:translateX(-50%) rotate(225deg)}
.hy .hy-pop-in{position:relative;max-height:320px;overflow-y:auto;padding:9px 12px 10px;scrollbar-width:thin;scrollbar-color:#333 transparent}
.hy .hy-pop-x{position:absolute;top:6px;right:6px;background:none;border:0;color:var(--hy-faint);font-size:11px;cursor:pointer;padding:2px 4px}
.hy .hy-pop-x:hover{color:var(--hy-text)}
.hy .hy-ph{display:flex;align-items:baseline;gap:8px;margin:0 18px 4px 0}
.hy .hy-ph b{font:400 15px var(--hy-serif);color:#e8e2d4;letter-spacing:.06em}
.hy .hy-ph span{font-size:11.5px;color:var(--hy-dim)}
.hy .hy-pop .hy-look{font-size:12.5px;max-height:132px;overflow-y:auto;color:#bdb6a8}
.hy .hy-pop .hy-sec{margin-top:8px}
.hy .hy-pop .hy-pa{flex-direction:column;align-items:stretch;gap:0;margin:8px -12px 0;padding:4px 0;border-top:1px solid #2a2825}
.hy .hy-pop .hy-pa:last-child{margin-bottom:-10px}
.hy .hy-pop .hy-pm{font-size:11px;color:var(--hy-faint);letter-spacing:.15em;padding:6px 14px 2px}
.hy .hy-pop .hy-pm:empty{padding:0;margin:4px 0;border-top:1px solid #2a2825}
.hy .hy-pop .hy-more::after{content:'›';float:right;color:var(--hy-faint);margin-left:12px}
.hy .hy-pop .hy-pa .hy-a{background:none;border:0;border-radius:0;text-align:left;padding:6px 14px;font-size:13px;color:#d6cfbf;white-space:normal}
.hy .hy-pop .hy-pa .hy-a:hover:not(:disabled){background:#2a1714;color:#fff}
.hy .hy-pop .hy-pa .hy-a.hy-p{color:#ef7366}
.hy .hy-pop .hy-pa .hy-a.on{color:var(--hy-red2);background:#1f1412}
.hy .hy-pop .hy-thing{padding:4px 0;flex-wrap:wrap;gap:4px 10px}
.hy .hy-pop .hy-tn{white-space:nowrap}
.hy .hy-pop .hy-picker{margin-top:8px}
.hy .hy-pa{display:flex;flex-wrap:wrap;gap:6px;margin-top:9px}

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
.hy .hy-new-dot{position:absolute;left:4px;top:3px;width:7px;height:7px;border-radius:50%;background:var(--hy-red2)}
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
.hy .hy-new{display:inline-block;width:7px;height:7px;border-radius:50%;background:var(--hy-red2);font-size:0;vertical-align:3px;margin-left:5px}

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
.hy .hy-dice i{min-width:16px;padding:0 3px;height:16px;border:1px solid #6b665d;border-radius:3px;font:600 10.5px/14px var(--hy-mono);font-style:normal;text-align:center}

/* papers: each kind its own paper, ink and hand */
.hy .hy-paperb{float:right;font-size:11.5px;padding:1px 8px}
.hy .hy-paper{display:flex;flex-direction:column;align-items:center;gap:16px;padding:8px 4px 4px}
.hy .hy-sheet{position:relative;width:100%;max-width:360px;box-sizing:border-box;padding:16px 18px;background:#e8dfca;color:#2a241c;transform:rotate(var(--tilt));box-shadow:0 8px 22px rgba(0,0,0,.6),inset 0 0 40px rgba(120,90,40,.18);font:14px/1.8 'Songti SC','SimSun',serif}
.hy .hy-sheet::after{content:'';position:absolute;inset:0;pointer-events:none;background:radial-gradient(ellipse at 20% 15%,rgba(255,255,255,.18),transparent 50%),radial-gradient(ellipse at 85% 90%,rgba(90,60,20,.16),transparent 55%)}
.hy .hy-dh{font:700 18px/1.35 'Heiti SC','SimHei',sans-serif;margin-bottom:8px}
.hy .hy-dl{text-indent:2em}
.hy .hy-dr{display:flex;justify-content:space-between;gap:12px;border-bottom:1px dotted rgba(42,36,28,.35)}
.hy .hy-dg{height:.8em}
.hy .hy-circ{position:relative;display:inline-block;padding:0 7px;margin:0 4px;font-weight:700;letter-spacing:.06em;text-indent:0}
.hy .hy-circ::after{content:'';position:absolute;inset:-6px -4px;border:2px solid #b3241c;border-radius:50%;transform:rotate(-5deg);opacity:.85}
.hy .hy-pen{display:inline-block;margin-left:10px;color:#b3241c;font:17px 'KaiTi','STKaiti','Kaiti SC',serif;transform:rotate(-4deg);text-indent:0}
.hy .hy-smudge{filter:blur(2.4px);opacity:.75;user-select:none}
.hy .k-剪报 .hy-sheet{background:#ddd5c1;clip-path:polygon(0 2%,6% 0,15% 1.5%,27% 0,40% 1%,55% 0,68% 1.6%,82% 0,93% 1.2%,100% 0,99% 30%,100% 62%,99% 100%,85% 98.5%,70% 100%,52% 98.8%,36% 100%,20% 98.6%,8% 100%,0 98%,1% 60%)}
.hy .k-剪报 .hy-dh{border-bottom:2px solid #2a241c;padding-bottom:6px}
.hy .k-日记 .hy-sheet{background:repeating-linear-gradient(transparent 0 27px,rgba(110,130,170,.45) 27px 28px),#efe7d4;color:#8b1a12;font:16px/28px 'KaiTi','STKaiti','Kaiti SC',serif;padding:10px 16px 12px}
.hy .k-日记 .hy-sheet::before{content:'';position:absolute;inset:0;pointer-events:none;background:linear-gradient(115deg,transparent 30%,rgba(0,0,0,.07) 31%,transparent 33%),linear-gradient(35deg,transparent 58%,rgba(0,0,0,.06) 59%,transparent 61%)}
.hy .k-日记 .hy-dl{text-indent:0}
.hy .k-账本 .hy-sheet{background:repeating-linear-gradient(transparent 0 27px,rgba(150,60,50,.35) 27px 28px),#ece3cd;color:#1f2a44;font:16px/28px 'KaiTi','STKaiti','Kaiti SC',serif;padding:8px 20px 12px 30px;border-left:3px double rgba(150,60,50,.55)}
.hy .k-账本 .hy-dr{border-bottom:0}
.hy .k-单据 .hy-sheet{background:#d9e2d3;font:13.5px/1.9 var(--hy-mono);clip-path:polygon(0 0,100% 0,100% 48%,96% 52%,100% 57%,100% 100%,0 100%,0 40%,4% 36%,0 31%)}
.hy .k-单据 .hy-dh{font-size:16px;text-align:center;letter-spacing:.3em;border-bottom:1px solid #2a241c}
.hy .k-单据 .hy-dr{border-bottom:1px dashed rgba(42,36,28,.4)}
.hy .k-标签 .hy-sheet{max-width:310px;background:#c8a777;color:#2b1d10;text-align:center;font:600 14px/1.9 'Songti SC','SimSun',serif;border:1px dashed rgba(43,29,16,.4)}
.hy .k-标签 .hy-dl{text-indent:0}

/* the pocket watch, open */
.hy .hy-watch{display:flex;align-items:center;justify-content:center;padding:14px 0 6px}
.hy .hy-wcase{width:158px;height:158px;border-radius:50%;flex:none;position:relative;background:radial-gradient(circle at 35% 30%,#f3dc9a,#b8913f 55%,#6e521d);box-shadow:0 10px 26px rgba(0,0,0,.6),inset 0 0 0 3px rgba(255,240,200,.25)}
.hy .hy-wlid{display:flex;flex-direction:column;align-items:center;justify-content:center;gap:6px}
.hy .hy-wlid::before{content:'';position:absolute;inset:9px;border-radius:50%;background:radial-gradient(circle at 50% 40%,#e6cb84,#a07c33);box-shadow:inset 0 2px 6px rgba(0,0,0,.45)}
.hy .hy-wphoto{position:relative;width:52px;height:62px;border-radius:50%/45%;overflow:hidden;box-shadow:0 0 0 2px #7a5a22,0 2px 6px rgba(0,0,0,.5);filter:sepia(.35) contrast(.95)}
.hy .hy-wphoto svg{width:100%;height:100%;display:block}
.hy .hy-wengr{position:relative;font:600 11px/1.5 'KaiTi','STKaiti',serif;color:#5b4214;text-align:center;letter-spacing:.12em;text-shadow:0 1px 0 rgba(255,240,200,.55)}
.hy .hy-whinge{width:16px;height:22px;flex:none;margin:0 -4px;border-radius:4px;background:linear-gradient(90deg,#7a5a22,#e2c67e,#7a5a22);z-index:1}
.hy .hy-wface svg{position:absolute;inset:9px;width:calc(100% - 18px);height:calc(100% - 18px)}
.hy .hy-wdial{fill:#f2ead8;stroke:#8a6a2b;stroke-width:1.5}
.hy .hy-wticks line{stroke:#2a2117;stroke-width:1.4;stroke-linecap:round}
.hy .hy-whand{stroke:#1d1710;stroke-width:2.6;stroke-linecap:round}
.hy .hy-whand.thin{stroke-width:1.6}
.hy .hy-wpin{fill:#8a6a2b}
.hy .hy-wbow{position:absolute;top:-17px;left:50%;width:26px;height:22px;margin-left:-13px;border:4px solid #b8913f;border-bottom:0;border-radius:14px 14px 0 0}

/* a text message on a phone */
.hy .hy-sms{width:250px;margin:6px auto 0;border-radius:28px;background:#0b0c0f;border:7px solid #1d1f24;box-shadow:0 12px 30px rgba(0,0,0,.6);overflow:hidden;font-family:-apple-system,'PingFang SC','Microsoft YaHei',sans-serif}
.hy .hy-smsbar{display:flex;justify-content:space-between;padding:8px 16px 4px;font-size:11px;color:#cfd3da}
.hy .hy-smshead{display:flex;align-items:center;gap:10px;padding:8px 14px 10px;border-bottom:1px solid #22252c}
.hy .hy-smsav{width:32px;height:32px;border-radius:50%;background:#3a3f49;color:#cfd3da;display:flex;align-items:center;justify-content:center;font-size:15px}
.hy .hy-smshead b{display:block;font-size:14px;color:#eef0f3;font-weight:600}
.hy .hy-smshead small{font-size:11px;color:#8a909b}
.hy .hy-smsbody{min-height:190px;padding:16px 12px;background:#101216}
.hy .hy-bubble{max-width:82%;background:#262a31;color:#eef0f3;border-radius:16px 16px 16px 4px;padding:9px 12px;font-size:13.5px;line-height:1.55;margin-bottom:8px}

/* the carving in the dark: letters cut into the boards, under a cover the hand wears away */
.hy .hy-feel{position:relative;height:220px;border-radius:3px;overflow:hidden;cursor:crosshair;touch-action:none;box-shadow:inset 0 0 0 1px #2a1d14}
.hy .hy-carve{position:absolute;inset:0;display:flex;flex-direction:column;align-items:center;justify-content:center;gap:12px;padding:10px;text-align:center;background:repeating-linear-gradient(2deg,#3a2a1e 0 9px,#33251a 9px 17px,#3d2c1f 17px 23px);color:#8f2417;font:600 25px/1.3 'KaiTi','STKaiti','Kaiti SC',serif;user-select:none}
.hy .hy-carve span{display:inline-block;transform:translateY(var(--y)) rotate(var(--r));text-shadow:0 1px 0 rgba(255,220,180,.14),0 -1px 1px rgba(0,0,0,.9)}
.hy .hy-feelc{position:absolute;inset:0;width:100%;height:100%}

/* the entity card */
.hy .hy-detail{font-size:13px;color:#d9cfb6;border-left:2px solid #6b5a3a;padding-left:8px;margin:6px 0}
.hy .hy-pic{margin:4px 0 10px}
.hy .hy-pic .hy-paper{padding-top:2px}
.hy .hy-plb{font-size:11.5px;color:var(--hy-dim);margin-bottom:5px}

/* what the player hears: ripples where it comes from */
.hy .hy-sound{pointer-events:none}
.hy .hy-sound circle{fill:none;stroke:#c9a86a;stroke-width:1.3;opacity:0;transform-box:fill-box;transform-origin:center;animation:hyRipple 2.4s ease-out infinite}
.hy .hy-sound text{fill:#d8b878;font:10.5px var(--hy-serif);text-anchor:end;dominant-baseline:auto;paint-order:stroke;stroke:#0c0c0e;stroke-width:3px;letter-spacing:.08em}
@keyframes hyRipple{0%{transform:scale(.2);opacity:.95}100%{transform:scale(1.7);opacity:0}}

/* the telephone: an old red set with cream keys */
.hy .hy-phone{background:linear-gradient(180deg,#5c1813,#3a0e0b);border:1px solid #74231b;border-radius:14px;padding:14px 14px 10px;box-shadow:inset 0 1px 0 rgba(255,255,255,.08),inset 0 -3px 8px rgba(0,0,0,.45)}
.hy .hy-lcd{background:#9aa58a;color:#1d2318;border-radius:4px;box-shadow:inset 0 2px 5px rgba(0,0,0,.5);height:40px;display:flex;align-items:center;justify-content:flex-end;padding:0 10px;font:600 22px/1 var(--hy-mono);letter-spacing:.12em;overflow:hidden;white-space:nowrap;margin-bottom:12px}
.hy .hy-lcd i{font:400 12px var(--hy-serif);letter-spacing:.3em;opacity:.55;font-style:normal}
.hy .hy-keys{display:grid;grid-template-columns:repeat(3,1fr);gap:8px}
.hy .hy-key{height:44px;border-radius:8px;background:linear-gradient(180deg,#efe6d2,#cdc0a4);border:1px solid #8f826a;box-shadow:0 2px 0 #6b604c,0 3px 6px rgba(0,0,0,.45);color:#231d16;display:flex;flex-direction:column;align-items:center;justify-content:center;gap:2px;padding:0;transition:transform .05s,box-shadow .05s}
.hy .hy-key b{font:600 18px/1 var(--hy-mono)}
.hy .hy-key small{font-size:8.5px;line-height:1;letter-spacing:.15em;color:#6b604c;min-height:9px}
.hy .hy-key:hover:not(:disabled){background:linear-gradient(180deg,#f6eedd,#d6caaf)}
.hy .hy-key:active:not(:disabled){transform:translateY(2px);box-shadow:0 0 0 #6b604c,0 1px 2px rgba(0,0,0,.45)}
.hy .hy-key:disabled{opacity:.5}
.hy .hy-pcall{display:flex;gap:8px;margin-top:12px}
.hy .hy-pcall .hy-a{flex:1;padding:5px 0}
.hy .hy-phint{font-size:11.5px;color:rgba(239,230,210,.5);text-align:center;margin-top:8px}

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
#hy-actions .hy-wait{background:rgba(8,3,3,.97);border-color:#3a1512}
#hy-actions .hy-wait .hy-qh span:first-child{color:var(--hy-red)}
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

/* —— a finger: bigger things to press */
@media (pointer:coarse){
  .hy .hy-zoom button{width:38px;height:38px;font-size:16px}
  #hy-actions .hy-qc{padding-left:11px}
  #hy-actions .hy-qc button{padding:5px 9px;font-size:13px}
  .hy .hy-a{padding:4px 12px}
  .hy .hy-chip{padding:4px 12px}
}

/* —— a phone (windows.ts has the same query): the HUD folded at the top left, a window over the whole chat */
@media (max-width:760px),(max-height:500px) and (pointer:coarse){
  /* folded: a small minimap, the time and place beside it, a red dot when a panel has something new */
  #hy-hud{z-index:2970;left:8px;top:calc(var(--hy-top,var(--topBarBlockSize,40px)) + 6px);width:auto}
  #hy-hud-main{position:relative;pointer-events:none}
  #hy-hud-main>.hy-mm{pointer-events:auto}
  .hy .hy-mm{width:52px;height:52px;transition:width .22s ease,height .22s ease}
  /* the folded minimap shows the room round the player close up */
  .hy .hy-disc svg{width:100%;height:100%;transform:scale(1.7);transition:transform .22s ease}
  #hy-hud.hy-open .hy-disc svg{transform:none}
  .hy .hy-ring{inset:-4px}
  .hy .hy-band,.hy .hy-area{display:none}
  .hy .hy-rb[data-i]{width:40px;height:40px;font-size:16px;left:6px!important;top:6px!important;opacity:0!important;pointer-events:none!important;transform:scale(.4);
    transition:left .22s ease,top .22s ease,opacity .16s,transform .22s ease,border-color .15s,color .15s}
  .hy .hy-mdot{display:block;position:absolute;top:1px;right:1px;width:10px;height:10px;border-radius:50%;background:var(--hy-red2);box-shadow:0 0 0 2px #09090a}
  .hy .hy-clock{position:absolute;left:60px;top:8px;margin:0;padding:3px 10px 4px;flex-direction:column;align-items:flex-start;gap:0;pointer-events:auto;cursor:pointer;
    background:rgba(9,9,10,.95);border:1px solid #2c2a28;border-radius:4px;text-shadow:none;white-space:nowrap}
  .hy .hy-clock b{font-size:15px}
  .hy .hy-clock span{font-size:11.5px;line-height:1.3;color:var(--hy-dim)}
  .hy .hy-stat{display:none}
  #hy-toasts{display:flex;width:min(260px,calc(100vw - 16px));margin-top:10px}
  /* in a panel's title bar, without the time */
  #hy-hud.hy-paneled .hy-clock{display:none}
  /* unfolded: the minimap full size, every button round it, the time and condition below, the rest dimmed */
  #hy-hud.hy-open .hy-mm{width:128px;height:128px}
  #hy-hud.hy-open .hy-area{display:block}
  #hy-hud.hy-open .hy-rb[data-i]{left:var(--fx)!important;top:var(--fy)!important;opacity:1!important;pointer-events:auto!important;transform:none}
  #hy-hud.hy-open .hy-mdot{display:none}
  #hy-hud.hy-open .hy-clock{display:flex;position:static;margin-top:58px;padding:0 0 0 4px;flex-direction:row;align-items:baseline;gap:10px;background:none;border:0;text-shadow:0 1px 3px #000;cursor:default}
  #hy-hud.hy-open .hy-clock b{font-size:22px}
  #hy-hud.hy-open .hy-clock span{font-size:15px;color:inherit}
  #hy-hud.hy-open .hy-stat{display:flex}
  #hy-hud.hy-open #hy-toasts{display:none}
  #hy-hud.hy-open .hy-back{display:block;position:fixed;inset:0;background:rgba(5,5,6,.8);pointer-events:auto;animation:hyFade .2s ease}
  /* a window: over the chat (windows.ts sets its box), the folded HUD at the left of its title bar */
  .hy-win{max-width:none;max-height:none;border-radius:0;border-width:1px 0 0;box-shadow:0 -8px 30px rgba(0,0,0,.5)}
  .hy-win .hy-wh{cursor:default;min-height:64px;padding:6px 6px 6px 74px}
  .hy-win .hy-wg{display:none}
  .hy-win .hy-wt{font-size:17px}
  .hy-win .hy-wx{width:44px;height:44px;font-size:18px}
  .hy-win .hy-wb{flex:1 1 auto;min-height:0}
  .hy-win[data-win="地图"] .hy-wb{display:flex;flex-direction:column}
  .hy-win .hy-map{flex:1;min-height:0;display:flex;flex-direction:column}
  .hy-win .hy-plan{height:auto;flex:1;min-height:0;border-radius:0}
  /* a page zooms in on a field written smaller than 16px */
  .hy-win input,.hy-win select,.hy-win textarea{font-size:16px!important}
  .hy .hy-chars{grid-template-columns:1fr;min-height:0}
  .hy .hy-clist{margin:0 0 10px;border-right:0;border-bottom:1px solid var(--hy-line);display:flex;overflow-x:auto;padding:0 0 6px}
  .hy .hy-grp{display:none}
  .hy .hy-ci{flex:none;width:auto;border-left:0;border-bottom:2px solid transparent}
  .hy .hy-ci.on{border-bottom-color:var(--hy-red2)}
  .hy .hy-cdetail{padding-left:0}
  .hy .hy-goods{grid-template-columns:1fr}
  .hy .hy-phone{max-width:300px;margin:0 auto}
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
