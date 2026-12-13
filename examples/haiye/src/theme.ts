/**
 * The look both scripts share: a building in endless night. Near-black paper, aged white text, one
 * red for danger, money and the system's notices. Everything is scoped under .hy so the page's own
 * theme is left alone.
 */
import { $ } from './env';

export const BASE_CSS = `
.hy{--hy-bg:#0c0c0e;--hy-paper:#131315;--hy-raise:#1a1a1d;--hy-line:rgba(255,255,255,.08);--hy-line2:rgba(255,255,255,.14);
  --hy-text:#dcd7cb;--hy-dim:#8c877d;--hy-faint:#5d5a54;--hy-red:#b3241c;--hy-red2:#e2483d;--hy-ok:#7d9a76;--hy-warn:#c8913a;
  --hy-serif:'Noto Serif SC','Source Han Serif SC','Songti SC','STSong',serif;
  --hy-sans:system-ui,-apple-system,'PingFang SC','Microsoft YaHei',sans-serif;
  --hy-mono:ui-monospace,'SF Mono',Consolas,monospace;
  color:var(--hy-text);font-family:var(--hy-sans);font-size:14px;line-height:1.6;}
.hy *,.hy *::before,.hy *::after{box-sizing:border-box}
.hy button{font:inherit;color:inherit;cursor:pointer}
.hy .hy-btn{background:var(--hy-raise);border:1px solid var(--hy-line2);border-radius:3px;padding:6px 14px;transition:border-color .15s,background .15s}
.hy .hy-btn:hover:not(:disabled){border-color:var(--hy-dim)}
.hy .hy-btn:disabled{opacity:.4;cursor:default}
.hy .hy-btn.hy-primary{background:var(--hy-red);border-color:var(--hy-red);color:#fff}
.hy .hy-btn.hy-primary:hover:not(:disabled){background:var(--hy-red2);border-color:var(--hy-red2)}
.hy .hy-btn.hy-ghost{background:none}
.hy input,.hy textarea,.hy select{font:inherit;color:var(--hy-text);background:var(--hy-bg);border:1px solid var(--hy-line2);border-radius:3px;padding:6px 8px;width:100%}
.hy input:focus,.hy textarea:focus,.hy select:focus,.hy button:focus-visible{outline:1px solid var(--hy-red2);outline-offset:1px}
.hy textarea{resize:vertical;min-height:56px}
.hy .hy-label{font-size:12px;color:var(--hy-dim);letter-spacing:.08em}
.hy .hy-title{font-family:var(--hy-serif);letter-spacing:.3em}
.hy .hy-red{color:var(--hy-red2)}
.hy .hy-dim{color:var(--hy-dim)}
.hy .hy-mask{position:fixed;inset:0;z-index:2980;background:rgba(0,0,0,.72);display:flex;align-items:center;justify-content:center;padding:16px;animation:hyFade .2s ease}
@keyframes hyFade{from{opacity:0}to{opacity:1}}
.hy .hy-x{position:absolute;right:10px;top:8px;background:none;border:0;color:var(--hy-dim);font-size:18px;line-height:1;padding:4px}
.hy .hy-x:hover{color:var(--hy-text)}
@media (prefers-reduced-motion:reduce){.hy *{animation:none!important;transition:none!important}}
`;

/** Adds a style element to the page once (scripts run in iframes; the UI lives in the page). */
export function addStyle(id: string, css: string) {
  $(`#${id}`).remove();
  $('head').append(`<style id="${id}">${css}</style>`);
}

export const esc = (t: unknown) => String(t ?? '').replace(/[&<>"']/g, c => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]!));
