export type StatusMode = "start" | "quit" | "crash";

// The same mark as frontend/src/features/shell/conductor-icon.svg, one class per shape.
const MARK = `<svg class="tile" role="img" aria-label="Conductor" viewBox="0 0 156 156" width="112" height="112"><rect width="156" height="156" rx="15" fill="#244BE1"/><g transform="translate(30 36)" fill="#FFFFFF"><path class="s1" d="M2.4 0L31.434 0C40.249 0 54.386 9.028 60 24L2.4 24A2.4 2.4 0 0 1 0 21.6L0 2.4A2.4 2.4 0 0 1 2.4 0Z" fill-opacity="0.5"/><path class="s2" d="M36 34A4 4 0 0 1 40 30L60 30L60 50A4 4 0 0 1 56 54L36 54Z"/><path class="s3" d="M93.6 84L64.566 84C55.751 84 41.614 74.972 36 60L93.6 60A2.4 2.4 0 0 1 96 62.4L96 81.6A2.4 2.4 0 0 1 93.6 84Z" fill-opacity="0.75"/></g></svg>`;

const STYLE = `
:root{color-scheme:light dark;--bg:#f5f5f4;--fg:#1c1917;--dot:#d6d3d1;--track:#e7e5e4;--start:#244be1;--quit:#78716c;--crash:#b45309}
@media (prefers-color-scheme:dark){:root{--bg:#121212;--fg:#f7f7f7;--dot:#2e2e2e;--track:#2e2e2e;--start:#5b7bff;--quit:#8a8a8a;--crash:#f59e0b}}
body{margin:0;height:100vh;display:flex;flex-direction:column;align-items:center;justify-content:center;gap:28px;background:var(--bg) radial-gradient(var(--dot) 1px,transparent 1px) 0 0/24px 24px;color:var(--fg);font:600 17px/1.4 system-ui,-apple-system,"Segoe UI",sans-serif;letter-spacing:-.01em;overflow:hidden}
p{margin:0}
.mark{position:relative;width:112px;height:112px}
.tile{position:relative;display:block;border-radius:12px;box-shadow:0 10px 30px -10px rgba(36,75,225,.5)}
.ping{position:absolute;inset:0;border-radius:12px;border:2px solid var(--bar);opacity:0}
.s1,.s2,.s3{transform-box:fill-box;transform-origin:center}
.bar{width:168px;height:3px;border-radius:3px;background:var(--track);overflow:hidden}
.fill{height:100%;border-radius:3px;background:var(--bar)}
.start{--bar:var(--start)}
.crash{--bar:var(--crash)}
.start .tile,.crash .tile{animation:tile-in .6s cubic-bezier(.2,.8,.2,1) both}
.start .ping,.crash .ping{animation:ping 2.4s cubic-bezier(.2,.6,.3,1) 1.1s infinite}
.start .s1,.crash .s1{animation:s1-in .5s cubic-bezier(.2,.8,.2,1) .25s both,flow 2.4s ease-in-out 1.2s infinite}
.start .s2,.crash .s2{animation:s2-in .5s cubic-bezier(.3,1.4,.4,1) .42s both,flow 2.4s ease-in-out 1.35s infinite}
.start .s3,.crash .s3{animation:s3-in .5s cubic-bezier(.2,.8,.2,1) .59s both,flow 2.4s ease-in-out 1.5s infinite}
.start p,.start .bar,.crash p,.crash .bar{animation:rise .5s ease-out .7s both}
.start .fill,.crash .fill{width:40%;animation:sweep 1.5s cubic-bezier(.65,0,.35,1) 1s infinite}
.quit{--bar:var(--quit)}
.quit .tile,.quit p,.quit .bar{animation:fade .4s ease-out both}
.quit .s1{animation:flow 2.4s ease-in-out .6s infinite}
.quit .s2{animation:flow 2.4s ease-in-out .45s infinite}
.quit .s3{animation:flow 2.4s ease-in-out .3s infinite}
.quit .fill{transform-origin:right;animation:drain 2.4s cubic-bezier(.45,0,.55,1) .3s infinite}
@keyframes tile-in{from{opacity:0;transform:scale(.88)}}
@keyframes ping{0%{opacity:.4;transform:none}80%,100%{opacity:0;transform:scale(1.55)}}
@keyframes s1-in{from{opacity:0;transform:translateX(-26px)}}
@keyframes s2-in{from{opacity:0;transform:scale(.3)}}
@keyframes s3-in{from{opacity:0;transform:translateX(26px)}}
@keyframes flow{15%{opacity:.55}30%{opacity:1}}
@keyframes rise{from{opacity:0;transform:translateY(6px)}}
@keyframes fade{from{opacity:0}}
@keyframes sweep{from{transform:translateX(-100%)}to{transform:translateX(250%)}}
@keyframes drain{85%,100%{transform:scaleX(0)}}
@media (prefers-reduced-motion:reduce){*{animation:none!important}.ping,.bar{display:none}}
`;

/** A `data:` URL, as it loads before the backend can serve anything: so no scripts,
 * fonts or images from elsewhere. `message` is markup, never user input. */
export function statusPage(
	message: string,
	mode: StatusMode = "start",
): string {
	const html = `<!doctype html><html lang="en"><head><meta charset="utf-8"><title>Conductor</title><style>${STYLE}</style></head><body class="${mode}"><div class="mark"><div class="ping"></div>${MARK}</div><p role="status">${message}</p><div class="bar"><div class="fill"></div></div></body></html>`;
	return `data:text/html;charset=utf-8,${encodeURIComponent(html)}`;
}
