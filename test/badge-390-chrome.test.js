'use strict';
// Badge commit 13366f1: the longest real status wraps inside its slot at 390px, and an ordinary badge is unaffected at desktop width.
const assert = require('assert');
const fs = require('fs');
const os = require('os');
const path = require('path');
const http = require('http');
const h = require('openvibe-shared/browser-harness');
if (process.env.OV_SKIP_BROWSER === '1' || !h.findChrome()) { console.log('badge-390-chrome: skipped (no Chrome)'); process.exit(0); }
const css = fs.readFileSync(path.join(__dirname, '..', 'public', 'css', 'app.css'), 'utf8');
const page = `<!doctype html><html><head><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1"><link rel="stylesheet" href="/a.css"><style>body{margin:0;padding:16px}.slot{width:118px}</style></head><body><div class="slot"><span class="badge">No longer given</span></div><div style="height:1000px"></div></body></html>`;
const server=http.createServer((req,res)=>{if(req.url==='/a.css'){res.writeHead(200,{'content-type':'text/css'});return res.end(css)}res.writeHead(200,{'content-type':'text/html'});res.end(page)});
(async()=>{await new Promise(ok=>server.listen(0,'127.0.0.1',ok));const tmp=fs.mkdtempSync(path.join(os.tmpdir(),'badge-'));const b=await h.launch({tmpDir:tmp});try{for(const width of [390,1280]){const p=await h.openPage(b,await b.newContext(),{width,height:844});await p.goto(`http://127.0.0.1:${server.address().port}/`,{maxMs:8000});const r=await p.evaluate(`(()=>{const el=document.querySelector('.badge'),b=el.getBoundingClientRect();const slot=el.parentElement.getBoundingClientRect(); return {text:el.innerText,sw:el.scrollWidth,cw:el.clientWidth,w:b.width,slot:slot.width,doc:document.documentElement.scrollWidth,client:document.documentElement.clientWidth}})()`);assert.strictEqual(r.text,'No longer given',JSON.stringify(r));
    assert.ok(r.w <= r.slot + 0.5, `${width}: the badge stays inside its ${Math.round(r.slot)}px slot (${Math.round(r.w)}px)`);assert.ok(r.sw<=r.cw+1,`${width}: status not clipped ${JSON.stringify(r)}`);assert.strictEqual(r.doc,r.client,`${width}: no horizontal overflow`);if(width===390)console.log(`badge-390-chrome: 390px badge ${Math.round(r.w)}px, scrollWidth ${r.sw}=clientWidth ${r.cw}`);else console.log(`badge-390-chrome: 1280px badge ${Math.round(r.w)}px, no overflow`);}}finally{await b.close();server.close();fs.rmSync(tmp,{recursive:true,force:true})}})().catch(e=>{console.error(e);process.exit(1)});
