'use strict';
/**
 * The voice picker on /me in real Chrome (public/js/voice-picker.js, 12-28): the real app, a signed-in person who was
 * never given a voice, and OpenVibe.Chat answered in the browser (its voice list and one sample, a few seconds of
 * silence). At 390 and 1280 px, dark and light:
 *   - only a voice Chat has a sample for shows a play button, 44 px across; one plays at a time, a second press stops it;
 *   - pressing Gary's row wears it in place: no reload, the page stays where it was, the row, "Your voice now" and the
 *     Voice slot change; "No voice of my own" is a choice the same way;
 *   - the search narrows the rows as you type; nothing scrolls sideways.
 * VOICE_SHOTS=<dir> keeps a screenshot of each width and theme there.
 */
const assert = require('assert');
const fs = require('fs');
const os = require('os');
const path = require('path');
let h;
try { h = require('openvibe-shared/browser-harness'); } catch { h = null; }
if (process.env.OV_SKIP_BROWSER === '1' || !h || !h.findChrome()) { console.log('voice-picker-chrome: skipped (no Chrome)'); process.exit(0); }
const { BUILTIN_THEMES } = require('openvibe-shared/builtin-themes');
const { boot, check, done } = require('./helpers/boot');

/** A WAV of `seconds` of silence, 8 kHz, 8 bit mono. */
function silence(seconds) {
    const n = 8000 * seconds; const b = Buffer.alloc(44 + n, 128);
    b.write('RIFF', 0); b.writeUInt32LE(36 + n, 4); b.write('WAVEfmt ', 8); b.writeUInt32LE(16, 16); b.writeUInt16LE(1, 20); b.writeUInt16LE(1, 22);
    b.writeUInt32LE(8000, 24); b.writeUInt32LE(8000, 28); b.writeUInt16LE(1, 32); b.writeUInt16LE(8, 34); b.write('data', 36); b.writeUInt32LE(n, 40);
    return b;
}
const WAV = silence(4).toString('base64');
// Chat's list (OpenVibe.Chat #1236): a server voice is made on the first ask, a cloud voice only once it exists.
const CHAT_VOICES = JSON.stringify({ voices: [
    { id: 'gary', kind: 'server', free: true, sample: false }, { id: 'brenda', kind: 'server', free: true, sample: true },
    { id: 'french', kind: 'server', free: true, sample: true }, { id: 'gc_wave_daddy', kind: 'google', free: false, sample: false },
] });

(async () => {
    const t = await boot();
    const carol = t.network.addUser('carol');
    const [name, value] = t.signIn(carol).split('=');
    const light = BUILTIN_THEMES.find((x) => x.slug === 'daylight').variables;
    const browser = await h.launch({ tmpDir: fs.mkdtempSync(path.join(os.tmpdir(), 'inv-voices-')), args: ['--autoplay-policy=no-user-gesture-required'] });
    const shots = process.env.VOICE_SHOTS || null;
    try {
        for (const width of [390, 1280]) {
            for (const theme of ['dark', 'light']) {
                await check(`${width} px, ${theme}: hear, find and wear a free voice in place`, async () => {
                    const p = await h.openPage(browser, await browser.newContext(), { width, height: 900, block: ['https://openvibe.network/*', 'https://static.cloudflareinsights.com/*', 'https://openvibe.media/*', 'https://fonts.googleapis.com/*'] });
                    await t.ctx.inv.equip(carol.subject, `user:${carol.subject}`, { kind: 'live.voice', slot: 'voice', instance_id: null });
                    const samples = [];
                    await p.send('Fetch.enable', { patterns: [{ urlPattern: 'https://openvibe.chat/*' }] });
                    p.on('Fetch.requestPaused', (e) => {
                        const u = new URL(e.request.url);
                        const cors = [{ name: 'Access-Control-Allow-Origin', value: '*' }];
                        if (u.pathname === '/api/tts/voices') return p.send('Fetch.fulfillRequest', { requestId: e.requestId, responseCode: 200, responseHeaders: [...cors, { name: 'Content-Type', value: 'application/json' }], body: Buffer.from(CHAT_VOICES).toString('base64') }).catch(() => {});
                        const m = /^\/api\/tts\/voices\/([^/]+)\/sample$/.exec(u.pathname);
                        if (m) samples.push(m[1]);
                        return p.send('Fetch.fulfillRequest', { requestId: e.requestId, responseCode: 200, responseHeaders: [...cors, { name: 'Content-Type', value: 'audio/wav' }], body: WAV }).catch(() => {});
                    });
                    await p.send('Network.setCookie', { name, value, url: t.base });
                    await p.goto(`${t.base}/me`, { maxMs: 10000 });
                    await p.evaluate(`new Promise((ok) => { const go = () => document.querySelector('button[data-sample="gary"]:not([hidden])') ? ok() : setTimeout(go, 50); go(); })`, 5000);
                    if (theme === 'light') await p.evaluate(`(() => { for (const [k, v] of Object.entries(${JSON.stringify(light)})) document.documentElement.style.setProperty(k, v); })()`);
                    // Played only when Chat has (or makes) the sample: gary and brenda yes, the cloud voice not yet.
                    const plays = await p.evaluate(`(() => {
                        const vis = (id) => { const b = document.querySelector('li.inv-voice button[data-sample="' + id + '"]'); return b && !b.hidden ? b.getBoundingClientRect() : null; };
                        const g = vis('gary');
                        return { gary: !!g, w: g && g.width, h: g && g.height, brenda: !!vis('brenda'), cloud: !!vis('gc_wave_daddy'), chipmunk: !!vis('voice_chipmunk') };
                    })()`);
                    assert.deepStrictEqual([plays.gary, plays.brenda, plays.cloud, plays.chipmunk], [true, true, false, false], JSON.stringify(plays));
                    assert.ok(plays.w >= 44 && plays.h >= 44, `the play button is 44 px: ${JSON.stringify(plays)}`);

                    // One at a time; a second press stops it.
                    const press = (sel) => p.evaluate(`document.querySelector('${sel}').click()`);
                    await press('li.inv-voice button[data-sample="gary"]');
                    await p.settle({ quietMs: 300, maxMs: 3000 });
                    await press('li.inv-voice button[data-sample="brenda"]');
                    await p.settle({ quietMs: 300, maxMs: 3000 });
                    const one = await p.evaluate(`[...document.querySelectorAll('button[data-sample][aria-pressed="true"]')].map((b) => b.dataset.sample)`);
                    assert.deepStrictEqual(one, ['brenda']);
                    await press('li.inv-voice button[data-sample="brenda"]');
                    assert.deepStrictEqual(await p.evaluate(`document.querySelectorAll('button[data-sample][aria-pressed="true"]').length`), 0);
                    assert.ok(samples.includes('gary') && samples.includes('brenda'), samples.join());

                    // Wear Gary by pressing its row elsewhere than the play button: in place, no reload, no jump.
                    await p.evaluate(`(() => { window.__same = true; document.getElementById('vg-free').scrollIntoView(); })()`);
                    const rowTop = `Math.round(document.querySelector('li.inv-voice[data-name="Gary"]').getBoundingClientRect().top)`;
                    const y0 = await p.evaluate(rowTop);
                    await press('li.inv-voice[data-name="Gary"] button.inv-voice-main');
                    await p.evaluate(`new Promise((ok) => { const go = () => document.querySelector('li.inv-voice[data-name="Gary"].is-worn') ? ok() : setTimeout(go, 50); go(); })`, 5000);
                    const after = await p.evaluate(`({ same: window.__same === true, y: ${rowTop}, now: document.querySelector('[data-now-name]').textContent,
                        slot: document.querySelector('[data-slot-voice] b').textContent, worn: [...document.querySelectorAll('li.inv-voice.is-worn')].map((li) => li.dataset.name),
                        disabled: document.querySelector('li.inv-voice[data-name="Gary"] button.inv-voice-main').disabled, hear: !document.querySelector('[data-now] button[data-sample="gary"]').hidden,
                        status: document.querySelector('.inv-voice-status').textContent })`);
                    assert.ok(after.same, 'no reload');
                    assert.ok(Math.abs(after.y - y0) < 4, `Gary's row stays where it was on the screen (${y0} → ${after.y} px from the top)`);
                    assert.deepStrictEqual([after.now, after.slot, after.worn, after.disabled, after.hear], ['Gary', 'Gary', ['Gary'], true, true], JSON.stringify(after));
                    assert.match(after.status, /You wear Gary now/);
                    if (shots) { fs.mkdirSync(shots, { recursive: true }); await p.evaluate(`document.getElementById('k-live-voice').scrollIntoView()`); const { data } = await p.send('Page.captureScreenshot', { format: 'png', captureBeyondViewport: false }); fs.writeFileSync(path.join(shots, `voices-${width}-${theme}.png`), Buffer.from(data, 'base64')); }

                    // The search narrows as you type.
                    await p.evaluate(`(() => { const i = document.querySelector('input[name="voice"]'); i.value = 'french'; i.dispatchEvent(new Event('input')); })()`);
                    const found = await p.evaluate(`[...document.querySelectorAll('li.inv-voice')].filter((li) => li.offsetParent).map((li) => li.dataset.name)`);
                    assert.deepStrictEqual(found, ['LeBaguette'], found.join());
                    if (shots) { const { data } = await p.send('Page.captureScreenshot', { format: 'png' }); fs.writeFileSync(path.join(shots, `voices-${width}-${theme}-search.png`), Buffer.from(data, 'base64')); }
                    await p.evaluate(`(() => { const i = document.querySelector('input[name="voice"]'); i.value = ''; i.dispatchEvent(new Event('input')); })()`);

                    // No voice of my own is a choice too.
                    await press('li.inv-voice.is-none button.inv-voice-main');
                    await p.evaluate(`new Promise((ok) => { const go = () => document.querySelector('li.inv-voice.is-none.is-worn') ? ok() : setTimeout(go, 50); go(); })`, 5000);
                    assert.strictEqual(await p.evaluate(`document.querySelector('[data-now-name]').textContent`), 'No voice of my own');
                    const sideways = await p.evaluate('document.documentElement.scrollWidth - document.documentElement.clientWidth');
                    assert.ok(sideways <= 0, `no sideways scroll at ${width} px (${sideways})`);
                    await p.close();
                });
            }
        }
    } finally {
        await browser.close();
        await t.close();
    }
    done();
})().catch((e) => { console.error(e); process.exit(1); });
