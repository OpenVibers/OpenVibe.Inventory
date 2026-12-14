'use strict';
// About (the "i" on an item tile) answers a touch across 44 px (12-13, Codex's UI note #833 at 390 px: the drawn 22 px
// button and its circle hit 42 x 42, because inset is measured from inside the 1 px border). app.css itself is loaded in
// real Chrome at 390 px and the circle measured along both axes from the button's centre.
const assert = require('assert');
const fs = require('fs');
const os = require('os');
const path = require('path');
const http = require('http');
let h;
try { h = require('openvibe-shared/browser-harness'); } catch { h = null; }
if (process.env.OV_SKIP_BROWSER === '1' || !h || !h.findChrome()) { console.log('info-tap-chrome: skipped (no Chrome)'); process.exit(0); }

const css = fs.readFileSync(path.join(__dirname, '..', 'public', 'css', 'app.css'), 'utf8');
const page = `<!doctype html><html><head><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1">
<link rel="stylesheet" href="/app.css"></head><body style="margin:0;padding:40px">
<div class="inv-tile" style="width:170px;height:220px"><div class="inv-tile-main" style="height:200px"></div>
<a class="inv-tile-info" id="info" href="/inventory/item/rainbow" aria-label="About Rainbow Name">i</a></div></body></html>`;
const server = http.createServer((req, res) => {
    if (req.url === '/app.css') { res.writeHead(200, { 'content-type': 'text/css' }); return res.end(css); }
    res.writeHead(200, { 'content-type': 'text/html; charset=utf-8' }); res.end(page);
});
const reach = `(() => {
    const a = document.getElementById('info'); const r = a.getBoundingClientRect(); const cx = r.left + r.width / 2, cy = r.top + r.height / 2;
    const on = (x, y) => { const e = document.elementFromPoint(x, y); return e === a || a.contains(e); };
    const far = (dx, dy) => { let d = 0; while (d < 40 && on(cx + dx * (d + 1), cy + dy * (d + 1))) d++; return d; };
    return { drawn: Math.round(r.width), across: far(-1, 0) + far(1, 0) + 1, down: far(0, -1) + far(0, 1) + 1 };
})()`;

(async () => {
    await new Promise((ok) => server.listen(0, '127.0.0.1', ok));
    const browser = await h.launch({ tmpDir: fs.mkdtempSync(path.join(os.tmpdir(), 'inv-info-')) });
    try {
        const p = await h.openPage(browser, await browser.newContext(), { width: 390, height: 844 });
        await p.goto(`http://127.0.0.1:${server.address().port}/`, { maxMs: 6000 });
        const m = await p.evaluate(reach);
        assert.ok(m.across >= 44 && m.down >= 44, `About answers across 44 px both ways: ${JSON.stringify(m)}`);
        console.log(`info-tap-chrome: a ${m.drawn} px About answers across ${m.across} x ${m.down} px: passed`);
    } finally {
        await browser.close();
        server.close();
    }
})().catch((e) => { console.error(e); process.exit(1); });
