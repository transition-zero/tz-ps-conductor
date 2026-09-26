"""Emit the mockup pages and render them to PNG.

Run from this directory: ``python3 build.py``. Needs Google Chrome for the PNGs; the HTML
alone opens in any browser. Colours are the tokens in ``frontend/src/ui/styles.css``; the
stone grounds are Tailwind's stone-50/100 and stone-950/900, as Scenario Builder uses them.
"""

from __future__ import annotations

import pathlib
import shutil
import subprocess

HERE = pathlib.Path(__file__).parent
FONT = "../../../frontend/node_modules/@fontsource-variable/dm-sans/files/dm-sans-latin-wght-normal.woff2"
CHROME = "/Applications/Google Chrome.app/Contents/MacOS/Google Chrome"

CSS = f"""
@font-face {{ font-family: "DM Sans Variable"; src: url("{FONT}") format("woff2"); font-weight: 100 1000; }}
:root {{
  --background: oklch(1 0 0); --foreground: oklch(0.145 0 0);
  --card: oklch(1 0 0); --popover: oklch(1 0 0);
  --primary: oklch(0.339 0.0425 267.66); --primary-foreground: oklch(0.97 0.014 254.604);
  --secondary: oklch(92.3% 0.003 48.717); --muted: oklch(0.97 0 0); --muted-foreground: oklch(0.556 0 0);
  --accent: oklch(0.4877 0.2191 267.97); --success: oklch(0.5234 0.1347 144.17);
  --warning: oklch(0.666 0.179 58.318); --destructive: oklch(0.577 0.245 27.325);
  --border: oklch(0.922 0 0); --input: oklch(0.922 0 0); --ring: oklch(0.708 0 0);
  --radius: 0.45rem; --sidebar-accent: oklch(0% 0 0 / 0.05);
  --page: #fafaf9; --content: #f5f5f4;
}}
.dark {{
  --background: oklch(0.145 0 0); --foreground: oklch(0.985 0 0);
  --card: oklch(0.205 0 0); --popover: oklch(0.205 0 0);
  --primary: oklch(0.424 0.199 265.638); --secondary: oklch(37.4% 0.01 67.558);
  --muted: oklch(0.269 0 0); --muted-foreground: oklch(0.708 0 0);
  --warning: oklch(0.962 0.059 95.617); --destructive: oklch(0.704 0.191 22.216);
  --border: oklch(1 0 0 / 10%); --input: oklch(1 0 0 / 15%); --ring: oklch(0.556 0 0);
  --sidebar-accent: oklch(0.269 0 0); --page: #0c0a09; --content: #1c1917;
}}
* {{ box-sizing: border-box; }}
html, body {{ margin: 0; height: 100%; }}
body {{ background: var(--page); color: var(--foreground); font-family: "DM Sans Variable", "DM Sans", sans-serif;
  font-size: 14px; line-height: 1.4; -webkit-font-smoothing: antialiased; }}
.shell {{ display: flex; height: 100vh; gap: 8px; padding: 8px; }}
.rail {{ width: 240px; flex: none; display: flex; flex-direction: column; }}
.logo {{ height: 36px; display: flex; align-items: center; gap: 8px; padding: 0 12px; font-weight: 500; font-size: 14px; letter-spacing: .01em; }}
.logo .mark {{ width: 18px; height: 18px; border-radius: 4px; background: var(--primary); }}
.tree {{ padding: 8px 4px; font-size: 14px; }}
.node {{ display: flex; align-items: center; gap: 6px; height: 32px; padding: 0 8px; border-radius: calc(var(--radius) * .8); color: var(--foreground); }}
.node.current {{ background: var(--sidebar-accent); font-weight: 500; }}
.node .caret {{ width: 14px; color: var(--muted-foreground); font-size: 11px; text-align: center; }}
.node .count {{ margin-left: auto; font-size: 11px; color: var(--muted-foreground); font-variant-numeric: tabular-nums; }}
.node.reserved .label {{ color: var(--muted-foreground); font-style: italic; }}
.children {{ margin-left: 19px; border-left: 1px solid var(--border); padding-left: 6px; }}
.children .node {{ height: 30px; font-size: 13px; }}
.body {{ flex: 1; min-width: 0; display: flex; flex-direction: column; gap: 8px; }}
.header {{ height: 36px; display: flex; align-items: center; justify-content: space-between; padding: 0 4px; }}
.crumbs {{ display: flex; align-items: center; gap: 4px; font-size: 14px; }}
.crumbs a {{ color: var(--primary); text-decoration: none; padding: 4px 8px; border-radius: calc(var(--radius) * .8); }}
.dark .crumbs a {{ color: var(--foreground); }}
.dark .logo svg {{ color: var(--foreground) !important; }}
.crumbs .sep {{ color: var(--muted-foreground); }}
.crumbs .picker {{ font-size: 11px; color: var(--muted-foreground); margin-left: -4px; }}
.crumbs .current {{ color: var(--foreground); padding: 4px 8px; }}
.icons {{ display: flex; gap: 12px; align-items: center; color: var(--muted-foreground); font-size: 12px; }}
.icon {{ width: 28px; height: 28px; display: grid; place-items: center; border-radius: calc(var(--radius) * .8); }}
.panel {{ flex: 1; min-height: 0; border: 1px solid var(--border); border-radius: calc(var(--radius) * 1.4); background: var(--content); display: flex; flex-direction: column; overflow: hidden; }}
.page {{ padding: 20px; display: flex; flex-direction: column; gap: 20px; min-height: 0; flex: 1; }}
.page-header {{ display: flex; align-items: center; justify-content: space-between; min-height: 36px; gap: 16px; }}
.title {{ font-size: 24px; font-weight: 500; margin: 0; line-height: 1.2; }}
.subtitle {{ color: var(--muted-foreground); font-size: 14px; margin-top: 4px; }}
.subtitle.editable {{ display: inline-flex; align-items: center; gap: 6px; }}
.subtitle.editable:hover {{ text-decoration: underline dotted; }}
.actions {{ display: flex; gap: 8px; align-items: center; }}
.btn {{ height: 36px; padding: 0 14px; border-radius: calc(var(--radius)); border: 1px solid transparent; font: inherit; font-weight: 500; font-size: 14px; display: inline-flex; align-items: center; gap: 6px; background: var(--primary); color: var(--primary-foreground); }}
.btn.outline {{ background: var(--background); color: var(--foreground); border-color: var(--border); }}
.btn.icon-btn {{ width: 36px; padding: 0; justify-content: center; }}
.btn.sm {{ height: 32px; font-size: 13px; }}
.btn.destructive {{ background: color-mix(in oklab, var(--destructive) 12%, transparent); color: var(--destructive); }}
.grid {{ border: 1px solid var(--border); border-radius: calc(var(--radius) * .8); background: var(--background); overflow: hidden; }}
.grid table {{ width: 100%; border-collapse: collapse; font-size: 13px; }}
.grid th {{ height: 40px; text-align: left; font-weight: 400; color: var(--muted-foreground); padding: 0 12px; border-bottom: 1px solid var(--border); background: var(--background); font-size: 12px; }}
.grid th.sorted::after {{ content: " ↓"; }}
.grid td {{ height: 36px; padding: 0 12px; border-bottom: 1px solid var(--border); white-space: nowrap; }}
.grid tr:last-child td {{ border-bottom: 0; }}
.grid td.num, .grid th.num {{ text-align: right; font-variant-numeric: tabular-nums; }}
.grid td.muted {{ color: var(--muted-foreground); }}
.grid td.reserved {{ color: var(--muted-foreground); font-style: italic; }}
.grid a {{ color: var(--foreground); font-weight: 500; text-decoration: none; }}
.grid .filter {{ display: flex; gap: 8px; padding: 8px 12px; border-bottom: 1px solid var(--border); }}
.chip {{ display: inline-flex; align-items: center; height: 24px; padding: 0 8px; border: 1px solid var(--border); border-radius: calc(var(--radius) * .6); font-size: 12px; background: var(--background); }}
.pill {{ display: inline-flex; align-items: center; gap: 6px; height: 24px; padding: 0 8px; border: 1px solid var(--border); border-radius: 999px; font-size: 12px; background: var(--background); }}
.dot {{ width: 10px; height: 10px; border-radius: 999px; background: var(--muted-foreground); }}
.dot.ok {{ background: var(--success); }} .dot.bad {{ background: var(--destructive); }} .dot.run {{ background: #facc15; }}
.empty {{ flex: 1; display: grid; place-items: center; text-align: center; }}
.empty .inner {{ max-width: 24rem; display: flex; flex-direction: column; gap: 8px; align-items: center; }}
.empty h2 {{ margin: 0; font-size: 24px; font-weight: 500; }}
.empty p {{ margin: 0; color: var(--muted-foreground); }}
.overlay {{ position: fixed; inset: 0; background: rgba(0,0,0,.5); display: grid; place-items: center; }}
.dialog {{ width: 448px; background: var(--card); border-radius: calc(var(--radius) * 1.4); box-shadow: 0 0 0 1px color-mix(in oklab, var(--foreground) 10%, transparent); padding: 24px; display: flex; flex-direction: column; gap: 16px; }}
.dialog h3 {{ margin: 0; font-size: 16px; font-weight: 500; }}
.dialog p {{ margin: 0; color: var(--muted-foreground); font-size: 14px; }}
.field {{ display: flex; flex-direction: column; gap: 6px; font-size: 13px; }}
.field label {{ font-weight: 500; }}
.field input, .field textarea {{ height: 32px; border: 1px solid var(--input); border-radius: calc(var(--radius)); padding: 0 10px; font: inherit; background: var(--background); color: var(--foreground); }}
.field textarea {{ height: 64px; padding: 8px 10px; resize: none; }}
.field input.invalid {{ border-color: var(--destructive); box-shadow: 0 0 0 3px color-mix(in oklab, var(--destructive) 20%, transparent); }}
.field .error {{ color: var(--destructive); font-size: 12px; }}
.field .hint {{ color: var(--muted-foreground); font-size: 12px; }}
.dialog .buttons {{ display: flex; justify-content: flex-end; gap: 8px; }}
.menu {{ position: absolute; right: 20px; top: 62px; min-width: 192px; background: var(--popover); border: 1px solid var(--border); border-radius: calc(var(--radius) * .8); box-shadow: 0 4px 12px rgba(0,0,0,.08); padding: 4px; font-size: 14px; }}
.menu .item {{ padding: 6px 8px; border-radius: calc(var(--radius) * .6); }}
.menu .item.disabled {{ color: var(--muted-foreground); }}
.menu .sep {{ height: 1px; background: var(--border); margin: 4px 0; }}
.tooltip {{ position: absolute; right: 20px; top: 128px; background: var(--foreground); color: var(--background); font-size: 12px; padding: 6px 8px; border-radius: calc(var(--radius) * .6); max-width: 260px; }}
.toast {{ position: fixed; bottom: 16px; left: 50%; transform: translateX(-50%); background: var(--popover); border: 1px solid var(--border); border-radius: var(--radius); padding: 10px 14px; font-size: 13px; box-shadow: 0 4px 12px rgba(0,0,0,.08); display: flex; gap: 8px; align-items: center; }}
.skeleton {{ height: 14px; border-radius: 4px; background: var(--muted); }}
.dark .skeleton {{ background: var(--muted); }}
.sr {{ color: var(--muted-foreground); font-size: 12px; }}
"""

CARET_OPEN = '<span class="caret">▾</span>'
CARET_CLOSED = '<span class="caret">▸</span>'


def tree(*, current: str = "", expanded: str = "", empty: bool = False) -> str:
    def node(label: str, *, count: str = "", current_node: bool = False, open_: bool = False,
             reserved: bool = False, children: list[str] | None = None) -> str:
        classes = "node" + (" current" if current_node else "") + (" reserved" if reserved else "")
        caret = CARET_OPEN if open_ else CARET_CLOSED
        out = f'<div class="{classes}">{caret}<span class="label">{label}</span><span class="count">{count}</span></div>'
        if open_ and children:
            out += '<div class="children">' + "".join(
                f'<div class="node{" current" if c == current else ""}"><span class="caret"></span><span class="label">{c}</span></div>'
                for c in children) + "</div>"
        return out

    reserved = node("&lt;No Project&gt;", reserved=True, open_=expanded == "reserved",
                    children=["scratch-2030", "sandbox-import"], count="2" if expanded == "reserved" else "")
    if empty:
        return f'<div class="tree">{reserved}</div><div style="padding:8px 12px;display:flex;flex-direction:column;gap:8px"><span class="sr">No projects yet.</span><button class="btn sm">New project</button></div>'
    iberia_open = expanded == "Iberia 2035"
    items = [
        reserved,
        node("Iberia 2035", current_node=current == "Iberia 2035", open_=iberia_open, count="4",
             children=["iberia-base", "iberia-highvre", "iberia-nostorage", "iberia-2035-import"]),
        node("Java-Bali dispatch", count="3" if expanded else ""),
        node("Sandbox"),
        node("Vietnam PDP8 review"),
    ]
    return '<div class="tree">' + "".join(items) + "</div>"


def shell(*, crumbs: str, content: str, tree_html: str, dark: bool = False, extra: str = "") -> str:
    return f"""<!DOCTYPE html><html class="{'dark' if dark else ''}"><head><meta charset="utf-8"><style>{CSS}</style></head>
<body><div class="shell">
  <aside class="rail"><div class="logo"><svg viewBox="0 0 64 64" width="18" height="18" style="color:var(--primary)"><g stroke="currentColor" stroke-width="3" stroke-linecap="round" fill="none"><path d="M22 32 V17 M42 32 V17 M32 32 V47"/></g><g fill="currentColor"><circle cx="22" cy="15" r="5.5"/><circle cx="42" cy="15" r="5.5"/></g><rect x="10" y="29" width="44" height="6" rx="3" fill="currentColor"/><circle cx="32" cy="48" r="7" fill="#FFB405"/></svg>Composer</div>{tree_html}</aside>
  <div class="body">
    <div class="header">
      <div class="crumbs"><span class="icon">▤</span>{crumbs}</div>
      <div class="icons"><span class="icon">◐</span><span class="icon">⋯</span></div>
    </div>
    <main class="panel">{content}</main>
  </div>
</div>{extra}</body></html>"""


PROJECT_ROWS = [
    ("&lt;No Project&gt;", "", "18 Aug 2026", "26 Sep 2026", True),
    ("Iberia 2035", "Peninsular ES+PT, hourly, high-VRE sensitivity set", "11 Aug 2026", "26 Sep 2026", False),
    ("Vietnam PDP8 review", "Coal retirement pathways against PDP8 reference", "2 Aug 2026", "25 Sep 2026", False),
    ("Java-Bali dispatch", "Single-year dispatch, 2030 fleet", "30 Jul 2026", "11 Aug 2026", False),
    ("Sandbox", "", "2 Aug 2026", "2 Aug 2026", False),
]


def projects_grid() -> str:
    rows = "".join(
        f'<tr><td class="{"reserved" if r else ""}">{"" if r else "<a>"}{n}{"" if r else "</a>"}</td>'
        f'<td class="muted">{d or "<span class=sr>No description</span>"}</td><td class="num muted">{c}</td><td class="num">{u}</td></tr>'
        for n, d, c, u, r in PROJECT_ROWS)
    return f"""<div class="grid"><div class="filter"><span class="chip">Filter…</span><span class="sr" style="align-self:center">5 projects</span></div>
<table><thead><tr><th style="width:26%">Name</th><th>Description</th><th class="num" style="width:120px">Created</th><th class="num sorted" style="width:120px">Updated</th></tr></thead>
<tbody>{rows}</tbody></table></div>"""


NETWORK_ROWS = [
    ("iberia-base", "PyPSA", "v7", "Battery cost −18%", "succeeded", "ok", "11 Aug 2026"),
    ("iberia-highvre", "PyPSA", "v3", "Solar 2035 build-out", "running", "run", "14 Aug 2026"),
    ("iberia-nostorage", "PyPSA", "v2", "Storage removed", "failed", "bad", "20 Aug 2026"),
    ("iberia-2035-import", "PyPSA", "v1", "Imported from NetCDF", "not run", "", "11 Aug 2026"),
]


def networks_grid() -> str:
    rows = "".join(
        f'<tr><td><a>{n}</a></td><td><span class="chip">{f}</span></td><td><span class="muted">{v}</span> {t}</td>'
        f'<td><span class="pill"><span class="dot {d}"></span>{s}</span></td><td class="num muted">{c}</td></tr>'
        for n, f, v, t, s, d, c in NETWORK_ROWS)
    return f"""<div class="grid"><table><thead><tr><th style="width:24%">Name</th><th style="width:110px">Framework</th><th>Version</th><th style="width:140px">Status</th><th class="num" style="width:120px">Created</th></tr></thead>
<tbody>{rows}</tbody></table></div>"""


def home_content() -> str:
    return f"""<div class="page">
  <div class="page-header"><div><h1 class="title">Projects</h1><div class="subtitle">5 projects</div></div>
  <div class="actions"><button class="btn">+ New project</button></div></div>
  {projects_grid()}
</div>"""


def project_content(*, menu: bool = False) -> str:
    menu_html = ""
    if menu:
        menu_html = """<div class="menu"><div class="item disabled">Delete project</div></div>
<div class="tooltip">Iberia 2035 holds 4 networks. Delete them first.</div>"""
    return f"""<div class="page" style="position:relative">
  <div class="page-header"><div><h1 class="title">Iberia 2035</h1><div class="subtitle editable">Peninsular ES+PT, hourly, high-VRE sensitivity set <span class="sr">✎</span></div></div>
  <div class="actions"><button class="btn">+ New network</button><button class="btn outline icon-btn">⋯</button></div></div>
  {networks_grid()}{menu_html}
</div>"""


def new_project_dialog() -> str:
    return """<div class="overlay"><div class="dialog">
  <div><h3>New project</h3><p>A name and, if you like, a description. Networks go in afterwards.</p></div>
  <div class="field"><label>Name</label><input class="invalid" value="Iberia 2035"><span class="error">A project named Iberia 2035 already exists.</span></div>
  <div class="field"><label>Description</label><textarea>Peninsular ES+PT, hourly</textarea><span class="hint">Optional.</span></div>
  <div class="buttons"><button class="btn outline">Cancel</button><button class="btn">Create project</button></div>
</div></div>"""


def delete_dialog() -> str:
    return """<div class="overlay"><div class="dialog">
  <div><h3>Delete Sandbox?</h3><p>This cannot be undone. The project and its description are removed. Sandbox holds no networks.</p></div>
  <div class="buttons"><button class="btn outline">Cancel</button><button class="btn destructive">Delete</button></div>
</div></div>"""


def empty_content() -> str:
    return """<div class="page"><div class="page-header"><div><h1 class="title">Projects</h1><div class="subtitle">No projects yet</div></div>
  <div class="actions"><button class="btn">+ New project</button></div></div>
  <div class="empty"><div class="inner"><h2>No projects yet</h2><p>A project holds the networks you build and run. Create one to start.</p><button class="btn">+ New project</button></div></div></div>"""


def loading_content() -> str:
    sk = "".join(f'<tr><td><div class="skeleton" style="width:{w}px"></div></td><td><div class="skeleton" style="width:{w2}px"></div></td><td class="num"><div class="skeleton" style="width:70px;margin-left:auto"></div></td><td class="num"><div class="skeleton" style="width:70px;margin-left:auto"></div></td></tr>'
                 for w, w2 in [(120, 260), (160, 300), (90, 180), (140, 220)])
    return f"""<div class="page"><div class="page-header"><div><h1 class="title">Projects</h1><div class="subtitle"><div class="skeleton" style="width:80px;margin-top:6px"></div></div></div>
  <div class="actions"><button class="btn">+ New project</button></div></div>
  <div class="grid"><table><thead><tr><th style="width:26%">Name</th><th>Description</th><th class="num" style="width:120px">Created</th><th class="num sorted" style="width:120px">Updated</th></tr></thead><tbody>{sk}</tbody></table></div></div>"""


def loading_tree() -> str:
    return '<div class="tree">' + "".join(f'<div class="node"><span class="caret"></span><div class="skeleton" style="width:{w}px"></div></div>' for w in [110, 140, 120, 90, 150]) + "</div>"


CRUMB_HOME = '<a>Projects</a>'
CRUMB_PROJECT = '<a>Projects</a><span class="sep">/</span><span class="current">Iberia 2035 <span class="picker">⌃⌄</span></span>'

PAGES = {
    "01-projects-home": shell(crumbs=CRUMB_HOME, content=home_content(), tree_html=tree(expanded="Iberia 2035")),
    "02-new-project-dialog": shell(crumbs=CRUMB_HOME, content=home_content(), tree_html=tree(expanded="Iberia 2035"), extra=new_project_dialog()),
    "03-project-page": shell(crumbs=CRUMB_PROJECT, content=project_content(), tree_html=tree(current="Iberia 2035", expanded="Iberia 2035")),
    "04-delete-refused": shell(crumbs=CRUMB_PROJECT, content=project_content(menu=True), tree_html=tree(current="Iberia 2035", expanded="Iberia 2035")),
    "05-delete-confirm": shell(crumbs=CRUMB_HOME, content=home_content(), tree_html=tree(expanded="Iberia 2035"), extra=delete_dialog()),
    "06-empty": shell(crumbs=CRUMB_HOME, content=empty_content(), tree_html=tree(empty=True)),
    "07-loading": shell(crumbs=CRUMB_HOME, content=loading_content(), tree_html=loading_tree()),
    "08-project-page-dark": shell(crumbs=CRUMB_PROJECT, content=project_content(), tree_html=tree(current="Iberia 2035", expanded="Iberia 2035"), dark=True,
                                  extra='<div class="toast">✓ Created iberia-nostorage.</div>'),
}


def main() -> None:
    for name, html in PAGES.items():
        (HERE / f"{name}.html").write_text(html + "\n")
    if not pathlib.Path(CHROME).exists():
        print("Chrome not found; HTML written, PNGs skipped")
        return
    for name in PAGES:
        subprocess.run([CHROME, "--headless=new", "--disable-gpu", "--hide-scrollbars", "--window-size=1440,860",
                        "--virtual-time-budget=3000", f"--screenshot={HERE / name}.png", f"file://{HERE / name}.html"],
                       check=True, capture_output=True)
        print("rendered", name)


if __name__ == "__main__":
    main()
