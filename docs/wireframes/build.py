#!/usr/bin/env python3
"""tome wireframes: every main page in three layout directions (A, B, C), grayscale, no figures.

Each block names the component it would come from in the owner's UI libraries (memory feedback_ui_libraries:
kobra, affectUI, evilcharts, libraries.dev, bencho, boardui, beui, transitions.dev, uiarc). Placeholder bars stand
in for numbers on purpose: a wireframe carries no invented figures.

    python3 docs/wireframes/build.py      -> docs/wireframes/index.html and one file per page and direction
"""
from pathlib import Path
import html

OUT = Path(__file__).parent

# ---------- primitives ----------
def esc(s): return html.escape(s, quote=True)

def lib(name): return f'<span class="lib">{esc(name)}</span>' if name else ""

def lines(n=3, widths=(92, 78, 64, 85, 55)):
    return "".join(f'<i class="ln" style="width:{widths[i % len(widths)]}%"></i>' for i in range(n))

def blk(title, l="", body="", cls="", h=None):
    style = f' style="min-height:{h}px"' if h else ""
    return f'<section class="blk {cls}"{style}><header><b>{esc(title)}</b>{lib(l)}</header><div class="bd">{body or lines()}</div></section>'

def chart(kind="area", h=140):
    if kind == "bars":
        bars = "".join(f'<i style="height:{x}%"></i>' for x in (40, 62, 35, 70, 55, 80, 48, 66, 58, 74, 44, 60))
        return f'<div class="bars" style="height:{h}px">{bars}</div>'
    if kind == "candles":
        c = "".join(f'<i style="height:{a}%;margin-top:{b}%"></i>' for a, b in ((30, 20), (24, 30), (40, 12), (18, 34), (35, 18), (28, 26), (44, 8), (22, 30), (36, 16), (26, 24), (40, 10), (30, 22)))
        return f'<div class="candles" style="height:{h}px">{c}</div>'
    return f'<svg class="area" viewBox="0 0 300 100" preserveAspectRatio="none" style="height:{h}px"><path d="M0 70 L25 60 L50 66 L75 45 L100 52 L125 38 L150 44 L175 30 L200 41 L225 26 L250 34 L275 20 L300 28 L300 100 L0 100Z"/><polyline points="0,70 25,60 50,66 75,45 100,52 125,38 150,44 175,30 200,41 225,26 250,34 275,20 300,28"/></svg>'

def table(rows=5, cols=("Market", "Side", "Size", "Entry", "Result")):
    head = "".join(f"<th>{esc(c)}</th>" for c in cols)
    body = "".join("<tr>" + "".join(f'<td><i class="ln" style="width:{50 + (r * 7 + c * 13) % 40}%"></i></td>' for c in range(len(cols))) + "</tr>" for r in range(rows))
    return f'<table class="tbl"><thead><tr>{head}</tr></thead><tbody>{body}</tbody></table>'

def tiles(names):
    return '<div class="tiles">' + "".join(f'<div class="tile"><span>{esc(n)}</span><i class="ln big"></i></div>' for n in names) + "</div>"

def chips(names): return '<div class="chips">' + "".join(f'<span class="chip">{esc(n)}</span>' for n in names) + "</div>"

def btns(*names, primary=0):
    return '<div class="btns">' + "".join(f'<span class="btn{" pri" if i == primary else ""}">{esc(n)}</span>' for i, n in enumerate(names)) + "</div>"

def bubble(who, n=2): return f'<div class="msg {who}">{lines(n)}</div>'

def composer(l="affectUI Chat Composer", note="Ask tome, or tell it what to do"):
    return f'<div class="composer"><span>{esc(note)}</span>{lib(l)}<span class="send"></span></div>'

def kv(keys): return '<dl class="kv">' + "".join(f'<dt>{esc(k)}</dt><dd><i class="ln" style="width:{40 + (i * 17) % 50}%"></i></dd>' for i, k in enumerate(keys)) + "</dl>"

def graph():
    return ('<div class="graph"><div class="node">Signal</div><span class="edge"></span><div class="node">Trigger</div>'
            '<span class="edge"></span><div class="node">Action</div><span class="edge"></span><div class="node dim">Branch</div></div>')

def trade_card(l="affectUI AI Answer + boardui stat tiles"):
    return blk("Trade waiting for you", l, kv(["Market", "Side and leverage", "Margin", "Stop", "Target", "Account"]) + btns("Approve and sign", "Reject"), "card")

# ---------- shells ----------
def sidebar(active):
    items = ["Chat", "Strategies", "Portfolio", "Ideas", "Agents", "Coach", "Keys", "Royalties", "Settings"]
    nav = "".join(f'<span class="{"on" if i == active else ""}">{i}</span>' for i in items)
    return f'<aside class="side"><div class="brand">tome</div><nav>{nav}</nav><div class="recent">{lines(4)}</div>{lib("kobra Sheet nav")}</aside>'

def topbar(active):
    items = ["Chat", "Strategies", "Portfolio", "Ideas", "Agents", "Coach", "Keys"]
    nav = "".join(f'<span class="{"on" if i == active else ""}">{i}</span>' for i in items)
    return f'<header class="top"><div class="brand">tome</div><nav>{nav}</nav><span class="cmdk">Search or run a command {lib("uiarc Command palette")}</span></header>'

def rail(active):
    items = ["Chat", "Strategies", "Portfolio", "Ideas", "Agents", "Coach", "Keys"]
    return '<aside class="rail"><div class="brand">t</div>' + "".join(f'<span class="{"on" if i == active else ""}" title="{i}">{i[0]}</span>' for i in items) + "</aside>"

def frame(shell, active, main):
    if shell == "side": return f'<div class="app side-app">{sidebar(active)}<main>{main}</main></div>'
    if shell == "top": return f'<div class="app top-app">{topbar(active)}<main>{main}</main></div>'
    return f'<div class="app rail-app">{rail(active)}<main>{main}</main></div>'

def grid(cols, *cells, cls=""):
    return f'<div class="g {cls}" style="grid-template-columns:{cols}">' + "".join(cells) + "</div>"

def col(*cells): return '<div class="col">' + "".join(cells) + "</div>"

# ---------- pages: (key, title, [(direction name, idea, html)]) ----------
P = []

P.append(("chat", "Chat", [
    ("Focused chat", "One column, like a writing tool. Widgets sit inside the answers; waiting trades pin above the composer.",
     frame("side", "Chat", col(
         blk("Waiting trades", "bencho Toast stack", chips(["Long ETH 2x", "Close SOL"]), "strip"),
         bubble("me", 1), bubble("ai", 3),
         blk("Live market", "evilcharts area chart + boardui stat tiles", tiles(["Mark", "24h", "Funding"]) + chart()),
         bubble("ai", 2), trade_card(),
         composer()))),
    ("Chat and context", "Chat on the left, a context column on the right that follows the conversation: the market, the plan, your positions.",
     frame("side", "Chat", grid("1.4fr 1fr",
         col(bubble("me", 1), bubble("ai", 4), bubble("me", 1), blk("Thinking", "affectUI Thinking State", lines(2)), composer()),
         col(blk("Market in focus", "evilcharts candles", chart("candles")), blk("Plan so far", "kobra Code Block styled as steps", graph()), blk("Your positions", "boardui data table", table(3, ("Market", "Side", "Result"))))))),
    ("Command first", "A home screen of suggested actions and a big composer; the chat opens as a sheet once you ask.",
     frame("top", "Chat", col(
         blk("What can I watch for you?", "beui Prompt Input", composer("beui Prompt Input + Send Button", "Describe a trade idea, or paste a link"), "hero"),
         grid("1fr 1fr 1fr", blk("Turn an idea into a strategy", "bencho card", lines(2)), blk("Check my last trades", "bencho card", lines(2)), blk("What is moving now", "bencho card", lines(2))),
         grid("1fr 1fr", blk("Recent chats", "kobra Command Menu list", lines(5)), blk("Markets you watch", "bencho Price chart", chart(h=110)))))),
]))

P.append(("strategy", "Strategy", [
    ("Graph canvas", "The Signal, Trigger, Action graph fills the page; the selected node edits in a side sheet.",
     frame("side", "Strategies", grid("1fr 320px",
         blk("Strategy graph", "boardui canvas + transitions.dev node pop-in", graph() + graph(), h=420),
         col(blk("Selected: Trigger", "kobra Sheet", kv(["Condition", "Window", "Cooldown"]) + btns("Save draft", "Discard")), blk("Revisions", "uiarc Tabs", lines(4)))))),
    ("Document", "The strategy reads top to bottom like a plan, each step a card you can edit in place.",
     frame("side", "Strategies", col(
         blk("ETH trend follow", "affectUI AI Answer header", chips(["Practice", "Alerts", "Live"]) + btns("Start", "Edit with chat")),
         blk("1. Signal", "bencho card", lines(2)), blk("2. Trigger", "bencho card", lines(2)), blk("3. Action", "bencho card", kv(["Market", "Size", "Stop", "Target"])),
         grid("1fr 1fr", blk("Results", "evilcharts area chart", chart(h=110)), blk("Recent evaluations", "boardui data table", table(3, ("When", "Held", "Detail"))))))),
    ("List and detail", "Every strategy in a table; one opens beside it with its results.",
     frame("top", "Strategies", grid("1fr 1.2fr",
         blk("Your strategies", "boardui data table + kobra Filter Chips", chips(["All", "Running", "Paused", "Drafts"]) + table(7, ("Name", "Mode", "State", "Runs"))),
         col(blk("Selected strategy", "uiarc Tabs", chips(["Overview", "Graph", "Activity", "Revisions"]) + graph()), blk("Result over time", "evilcharts area chart", chart()))))),
]))

P.append(("portfolio", "Portfolio", [
    ("Dashboard", "Totals on top, a chart of the account, then positions and history.",
     frame("side", "Portfolio", col(
         tiles(["Account value", "Open result", "Today", "Exposure"]),
         blk("Account over time", "evilcharts area chart + transitions.dev number pop-in", chart(h=180)),
         blk("Open positions", "boardui data table", table(4)),
         blk("History", "boardui data table", table(4, ("Closed", "Market", "Result", "Held")))))),
    ("Positions first", "Each open position is a card with its own chart and a close button; totals are a thin bar.",
     frame("top", "Portfolio", col(
         blk("Totals", "bencho Rolling counter", tiles(["Value", "Open result", "Today"]), "strip"),
         grid("1fr 1fr 1fr", *[blk("Position", "bencho Price chart card", chart(h=80) + kv(["Entry", "Stop", "Result"]) + btns("Close")) for _ in range(6)])))),
    ("Venues", "Grouped by venue and network, so testnet and real money never mix on one line.",
     frame("rail", "Portfolio", col(
         chips(["Hyperliquid testnet", "Solana devnet", "Sepolia", "Practice"]),
         grid("2fr 1fr", blk("Positions on this venue", "boardui data table", table(6)), col(blk("Venue health", "affectUI Usage Meter", lines(3)), blk("Limits", "affectUI Token Budget meter", kv(["Daily loss", "Max position"]))))))),
]))

P.append(("approve", "Trade approval", [
    ("Inline card", "The request appears in the chat where it was made; approving signs on this device.",
     frame("side", "Chat", col(bubble("me", 1), bubble("ai", 2), trade_card(), blk("Signing", "transitions.dev state change: Approve, Signing, Sending, Filled", chips(["Approve", "Signing", "Sending", "Filled"])), composer()))),
    ("Waiting list", "A queue of everything waiting for you, from chat, strategies and agents, with the detail beside it.",
     frame("top", "Chat", grid("1fr 1.2fr",
         blk("Waiting for you", "bencho Toast stack as a list", "".join(f'<div class="row">{lines(1)}<span class="chip">from {s}</span></div>' for s in ("chat", "strategy", "agent", "urgent close"))),
         col(trade_card(), blk("Why tome asks", "affectUI AI Answer", lines(3)))))),
    ("Focus sheet", "Approval opens as a sheet over whatever you are doing, with the price ticking and a hold-to-sign button.",
     frame("side", "Portfolio", '<div class="dimmed">' + tiles(["Value", "Open result", "Today"]) + table(4) + '</div>'
         + '<div class="sheet">' + blk("Long ETH 2x", "kobra Sheet + transitions.dev sheet", chart(h=90) + kv(["Price now", "Margin", "Stop", "Slippage"]) + btns("Hold to sign", "Reject")) + "</div>")),
]))

P.append(("ideas", "Ideas and royalties", [
    ("Feed", "Ideas as a feed with their scores; your own ideas and what they earned are a tab away.",
     frame("side", "Ideas", col(chips(["Top", "New", "Mine", "Earning"]), *[blk("Idea", "bencho card + boardui stat", lines(2) + tiles(["Score", "Paper result", "Cited by"])) for _ in range(3)]))),
    ("Table", "Every idea in a sortable table with lineage; royalties in a summary column.",
     frame("top", "Ideas", grid("2fr 1fr", blk("Ideas", "boardui data table + kobra Filter Chips", table(9, ("Idea", "Author", "Score", "Cited", "Paper"))), col(blk("Your royalties", "bencho Rolling counter", tiles(["Earned", "Claimable"]) + btns("Claim")), blk("Payouts", "evilcharts bars", chart("bars", 120)))))),
    ("Board", "Ideas grouped by status, like a board: drafted, scored, cited, paid.",
     frame("rail", "Ideas", grid("1fr 1fr 1fr 1fr", *[col(blk(t, "boardui board column", lines(1)), blk("Idea", "bencho card", lines(2)), blk("Idea", "bencho card", lines(2))) for t in ("Drafted", "Scored", "Cited", "Paid")]))),
]))

P.append(("agents", "Agents", [
    ("Cards", "Each of your agents as a card with its state, budget and last thought.",
     frame("side", "Agents", col(btns("New agent"), grid("1fr 1fr", *[blk("Agent", "bencho card + affectUI Usage Meter", chips(["Running"]) + lines(2) + kv(["Budget used", "Last action"])) for _ in range(4)])))),
    ("Agent detail", "One agent: its thesis, the ideas it cites, its requests and a log of what it thought.",
     frame("side", "Agents", grid("1.3fr 1fr",
         col(blk("Thesis", "affectUI AI Answer", lines(3)), blk("Thinking log", "kobra Streaming Text", lines(6)), blk("Requests", "boardui data table", table(3, ("When", "Trade", "Your answer")))),
         col(blk("Limits", "affectUI Token Budget", kv(["Budget", "Daily loss", "Markets"])), blk("Cited ideas", "bencho list", lines(4)), btns("Pause", "Stop and close"))))),
    ("Builder", "Make an agent by talking to it; the settings fill in beside the chat as you go.",
     frame("top", "Agents", grid("1fr 1fr",
         col(bubble("ai", 2), bubble("me", 1), bubble("ai", 3), composer("affectUI Chat Composer", "What should this agent look for?")),
         blk("Agent so far", "affectUI Model Picker + Segmented Control", kv(["Name", "Markets", "Budget", "Asks before", "Mode"]) + btns("Create agent"))))),
]))

P.append(("coach", "Coach", [
    ("Report", "Your trading habits as a report: what you do well, what costs you, with the trades that show it.",
     frame("side", "Coach", col(tiles(["Win rate", "Avg hold", "Biggest leak"]), blk("What costs you most", "affectUI AI Answer", lines(4)), blk("Trades that show it", "boardui data table", table(4)), blk("Results by hour", "evilcharts bars", chart("bars", 120))))),
    ("Rules", "Your own rules as switches, with how often you broke each one.",
     frame("top", "Coach", grid("1fr 1fr", blk("Your rules", "uiarc Morph select + kobra switches", "".join(f'<div class="row">{lines(1)}<span class="sw"></span></div>' for _ in range(6))), col(blk("Broken this month", "evilcharts bars", chart("bars", 140)), blk("Pre-trade check", "affectUI Message Actions", lines(3)))))),
    ("Timeline", "A timeline of sessions and the coach's notes on each.",
     frame("rail", "Coach", col(*[blk("Session", "transitions.dev list + kobra Message", lines(2) + chips(["Overtrading", "Late stop"])) for _ in range(5)]))),
]))

P.append(("keys", "Keys and vault", [
    ("Settings page", "The vault state on top, then your trading keys and access keys as lists.",
     frame("side", "Keys", col(blk("Device vault", "affectUI Stat Card", chips(["Locked"]) + btns("Unlock", "Lock now")), blk("Trading keys", "boardui data table + kobra switches", table(3, ("Label", "Network", "Address", "On"))), blk("Access keys and browsers", "boardui data table", table(3, ("Label", "Kind", "Last used", ""))), btns("Add a key", "Make an access key")))),
    ("Step by step", "Adding a key as a short guided flow: make the vault, import, prove, switch on.",
     frame("top", "Keys", col(chips(["1 Vault", "2 Import", "3 Prove", "4 Switch on"]), blk("Import a key", "beui Prompt Input as a secret field", lines(2) + btns("Continue")), blk("Why the key stays here", "affectUI AI Answer", lines(3))))),
    ("Two columns", "Keys on the left, what each key may do on the right: networks, limits, who asked last.",
     frame("rail", "Keys", grid("1fr 1.3fr", blk("Keys", "uiarc Command palette list", lines(7)), col(blk("Selected key", "kobra Sheet", kv(["Network", "Address", "Proven", "Location"])), blk("Recent signatures", "boardui data table", table(4, ("When", "Trade", "Result"))))))),
]))

P.append(("panel", "Extension side panel", [
    ("Chat panel", "The panel as it is: chat, what tome sees, Explore. Narrow, 400 pixels.",
     '<div class="panel">' + blk("Waiting", "bencho Toast stack", chips(["Long ETH 2x"]), "strip") + bubble("me", 1) + bubble("ai", 3)
     + blk("Live market", "evilcharts mini area", chart(h=80)) + composer() + '<div class="sees">Sees: the page you are on <span class="chip">Explore</span></div></div>'),
    ("Page aware", "The panel leads with the page: what tome read, suggested questions, then the chat.",
     '<div class="panel">' + blk("This page", "affectUI AI Answer", lines(3)) + blk("Ask about it", "bencho chips", chips(["Is there a trade here?", "Summarize", "Who is mentioned?"]))
     + bubble("ai", 2) + composer() + "</div>"),
    ("Trade dock", "A compact panel for trading next to an exchange: market tiles, waiting trades, a one-line composer.",
     '<div class="panel">' + tiles(["Mark", "Funding"]) + blk("Waiting trades", "bencho Toast stack", lines(3)) + trade_card("affectUI compact card")
     + composer("beui Prompt Input", "Tell tome what to do") + "</div>"),
]))

# ---------- render ----------
CSS = """
*{box-sizing:border-box}body{margin:0;font:14px/1.45 -apple-system,BlinkMacSystemFont,"Inter","Helvetica Neue",Arial,sans-serif;color:#1f1f1f;background:#ececec}
a{color:inherit}
.bar{position:sticky;top:0;z-index:5;display:flex;gap:16px;align-items:center;flex-wrap:wrap;padding:10px 16px;background:#fff;border-bottom:1px solid #ddd}
.bar b{font-weight:600}.bar .pages a,.bar .dirs a{padding:4px 10px;border-radius:6px;text-decoration:none;color:#555}
.bar .on{background:#1f1f1f;color:#fff!important}.bar .idea{flex-basis:100%;color:#666;font-size:13px}
.stage{padding:20px;display:flex;justify-content:center}
.app{width:1280px;min-height:800px;background:#fafafa;border:1px solid #d4d4d4;border-radius:10px;overflow:hidden;display:grid}
.side-app{grid-template-columns:240px 1fr}.rail-app{grid-template-columns:64px 1fr}.top-app{grid-template-rows:56px 1fr}
main{padding:20px;display:flex;flex-direction:column;gap:14px;position:relative}
.side{background:#f0f0f0;border-right:1px solid #ddd;padding:16px;display:flex;flex-direction:column;gap:14px}
.brand{font-weight:650;font-size:17px}.side nav{display:flex;flex-direction:column;gap:2px}.side nav span,.top nav span{padding:7px 10px;border-radius:7px;color:#555}
.side nav .on,.top nav .on,.rail .on{background:#e0e0e0;color:#111;font-weight:550}.recent{margin-top:8px}
.top{display:flex;align-items:center;gap:20px;padding:0 20px;border-bottom:1px solid #ddd;background:#f5f5f5}.top nav{display:flex;gap:4px}
.cmdk{margin-left:auto;padding:6px 12px;border:1px solid #d4d4d4;border-radius:8px;color:#777;display:flex;gap:8px;align-items:center}
.rail{background:#f0f0f0;border-right:1px solid #ddd;display:flex;flex-direction:column;align-items:center;gap:8px;padding:14px 0}
.rail span{width:36px;height:36px;border-radius:9px;display:grid;place-items:center;color:#555}
.g{display:grid;gap:14px;align-items:start}.col{display:flex;flex-direction:column;gap:14px;min-width:0}
.blk{background:#fff;border:1.5px solid #cfcfcf;border-radius:10px;min-width:0}
.blk header{display:flex;justify-content:space-between;gap:10px;align-items:center;padding:10px 14px;border-bottom:1px dashed #ddd}
.blk header b{font-weight:600;font-size:14px}.bd{padding:12px 14px;display:flex;flex-direction:column;gap:8px}
.blk.strip .bd{flex-direction:row;gap:10px}.blk.hero{border-width:2px}.blk.card{border-color:#9a9a9a}
.lib{font-size:11.5px;color:#6b6b6b;background:#f1f1f1;border:1px solid #e2e2e2;padding:2px 7px;border-radius:5px;white-space:nowrap}
.ln{display:block;height:9px;border-radius:5px;background:#e3e3e3}.ln.big{height:18px;width:70%}
.tiles{display:grid;grid-template-columns:repeat(auto-fit,minmax(130px,1fr));gap:10px}
.tile{background:#fff;border:1.5px solid #cfcfcf;border-radius:10px;padding:12px;display:flex;flex-direction:column;gap:10px}.tile span{color:#666;font-size:13px}
.chips{display:flex;gap:6px;flex-wrap:wrap}.chip{padding:4px 10px;border-radius:999px;border:1px solid #cfcfcf;background:#f7f7f7;font-size:12.5px;color:#444;white-space:nowrap}
.btns{display:flex;gap:8px;flex-wrap:wrap}.btn{padding:7px 14px;border-radius:8px;border:1.5px solid #bdbdbd;background:#fff;font-size:13px}.btn.pri{background:#2a2a2a;color:#fff;border-color:#2a2a2a}
.msg{max-width:78%;padding:12px 14px;border-radius:12px;display:flex;flex-direction:column;gap:7px}.msg.me{align-self:flex-end;background:#e6e6e6;width:46%}.msg.ai{background:#fff;border:1.5px solid #d8d8d8;width:72%}
.composer{display:flex;align-items:center;gap:10px;padding:14px;border:1.5px solid #bdbdbd;border-radius:12px;background:#fff;color:#888}.composer .send{margin-left:auto;width:30px;height:30px;border-radius:8px;background:#bdbdbd}
.tbl{width:100%;border-collapse:collapse;font-size:12.5px}.tbl th{text-align:left;font-weight:550;color:#666;padding:6px 8px;border-bottom:1px solid #ddd}.tbl td{padding:9px 8px;border-bottom:1px dashed #eee}
.area{width:100%;display:block}.area path{fill:#e6e6e6}.area polyline{fill:none;stroke:#8a8a8a;stroke-width:1.5;vector-effect:non-scaling-stroke}
.bars,.candles{display:flex;align-items:flex-end;gap:6px}.bars i{flex:1;background:#d6d6d6;border-radius:3px 3px 0 0}.candles{align-items:flex-start}.candles i{flex:1;background:#cfcfcf;border-radius:2px}
.kv{display:grid;grid-template-columns:auto 1fr;gap:8px 16px;margin:0}.kv dt{color:#666;font-size:13px}.kv dd{margin:0;align-self:center}
.graph{display:flex;align-items:center;gap:0;padding:10px 0;flex-wrap:wrap;row-gap:12px}.node{padding:14px 18px;border:1.5px solid #9a9a9a;border-radius:10px;background:#fff;font-weight:550}.node.dim{border-style:dashed;color:#777}.edge{width:40px;height:1.5px;background:#9a9a9a}
.row{display:flex;justify-content:space-between;align-items:center;gap:12px;padding:6px 0;border-bottom:1px dashed #eee}.row .ln{flex:1}
.sw{width:34px;height:20px;border-radius:999px;background:#cfcfcf;flex:none}
.dimmed{opacity:.35;display:flex;flex-direction:column;gap:14px}.sheet{position:absolute;top:0;right:0;bottom:0;width:440px;background:#fafafa;border-left:1.5px solid #bdbdbd;padding:20px;box-shadow:-8px 0 24px rgba(0,0,0,.08)}
.panel{width:400px;min-height:800px;background:#fafafa;border:1px solid #d4d4d4;border-radius:10px;padding:16px;display:flex;flex-direction:column;gap:12px}
.panel .msg.me{width:70%}.panel .msg.ai{width:92%}.sees{display:flex;justify-content:space-between;align-items:center;color:#666;font-size:13px}
.index{max-width:1100px;margin:0 auto;padding:32px 20px 80px}.index h1{font-size:28px;margin:0 0 6px}.index p{color:#555;margin:0 0 24px}
.pagecard{background:#fff;border:1px solid #ddd;border-radius:12px;padding:16px 18px;margin-bottom:14px}.pagecard h2{margin:0 0 10px;font-size:18px}
.dirlist{display:grid;grid-template-columns:repeat(3,1fr);gap:10px}.dirlist a{display:block;text-decoration:none;border:1px solid #ddd;border-radius:10px;padding:12px}.dirlist a:hover{border-color:#999}
.dirlist b{display:block;margin-bottom:4px}.dirlist span{color:#666;font-size:13px}
"""

def page_html(title, body):
    return f'<!DOCTYPE html><html lang="en"><head><meta charset="utf-8"><title>{esc(title)}</title><style>{CSS}</style></head><body>{body}</body></html>\n'

LET = "ABC"
for pi, (key, title, dirs) in enumerate(P):
    for di, (name, idea, body) in enumerate(dirs):
        pages = "".join(f'<a class="{"on" if k == key else ""}" href="{k}-a.html">{esc(t)}</a>' for k, t, _ in P)
        ds = "".join(f'<a class="{"on" if j == di else ""}" href="{key}-{LET[j].lower()}.html">{LET[j]}: {esc(n)}</a>' for j, (n, _, _) in enumerate(dirs))
        bar = f'<div class="bar"><a href="index.html"><b>tome wireframes</b></a><span class="pages">{pages}</span><span class="dirs">{ds}</span><span class="idea">{esc(title)}, direction {LET[di]}: {esc(idea)}</span></div>'
        (OUT / f"{key}-{LET[di].lower()}.html").write_text(page_html(f"{title} {LET[di]} | tome wireframes", bar + f'<div class="stage">{body}</div>'))

cards = "".join(
    f'<div class="pagecard"><h2>{esc(t)}</h2><div class="dirlist">'
    + "".join(f'<a href="{k}-{LET[j].lower()}.html"><b>{LET[j]}: {esc(n)}</b><span>{esc(i)}</span></a>' for j, (n, i, _) in enumerate(d))
    + "</div></div>" for k, t, d in P)
(OUT / "index.html").write_text(page_html("tome wireframes", f'<div class="index"><h1>tome wireframes</h1><p>Every main page in three directions. Gray bars stand in for text and figures. The small tags name the component each block would come from in your UI libraries. Pick a direction per page (or mix them) and the real build starts from those components.</p>{cards}</div>'))
print(f"wrote {sum(len(d) for _, _, d in P)} wireframes for {len(P)} pages + index.html")
