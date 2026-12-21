'use strict';
/**
 * The public crawl artifacts (plan T11), fetched from the booted app: /robots.txt, /sitemap.xml,
 * /llms.txt, /llms-full.txt and the home page's JSON-LD. Each is served with the right status and
 * content type, carries at least one real entry, lists public pages only, and takes lastmod from the
 * site's own data (STATUS.json) — never from the clock.
 */
const assert = require('assert');
const fs = require('fs');
const path = require('path');
const { execFile } = require('node:child_process');
const { promisify } = require('node:util');
const execFileAsync = promisify(execFile);
const { boot, check, done } = require('./helpers/boot');

const STATUS_UPDATED = JSON.parse(fs.readFileSync(path.join(__dirname, '..', 'STATUS.json'), 'utf8')).updated;
// llms.txt names the public machine endpoints on purpose, so only sign-in and the API are private there.
const PRIVATE = ['/auth/', '/api/'];

function recipesFor(llms, base) {
    const block = /## Command line[\s\S]*?```sh\n([\s\S]*?)```/.exec(llms);
    assert.ok(block, 'llms.txt has a fenced Command line shell block');
    const commands = block[1].split('\n').map((line) => line.trim()).filter((line) => line.startsWith('curl '));
    assert.strictEqual(commands.length, 3, 'three curl recipes');
    return commands.map((command) => command.replaceAll('https://inventory.openvibe.network', base));
}
async function runRecipe(command) {
    const targets = String(command).match(/https?:\/\/[^\s"'<>|;)]+/g) || [];
    assert.ok(targets.length, 'recipe has a URL target');
    for (const target of targets) {
        const u = new URL(target);
        assert.ok(['127.0.0.1', 'localhost', '[::1]'].includes(u.hostname), `recipes run against the loopback test server only: ${target}`);
    }
    const { stdout } = await execFileAsync('sh', ['-c', command], { encoding: 'utf8', timeout: 20_000, killSignal: 'SIGKILL' });
    return stdout;
}

(async () => {
    const t = await boot();
    try {
        await check('agent discovery links the authoritative Inventory guide and the local spec', async () => {
            const r = await t.get('/.well-known/agent.json');
            assert.strictEqual(r.status, 200);
            const manifest = JSON.parse(r.text);
            assert.strictEqual(manifest.id, 'inventory');
            assert.strictEqual(manifest.docs, 'https://openvibe.services/docs/api/inventory');
            assert.strictEqual(manifest.openapi, 'https://inventory.openvibe.network/openapi.json');
            assert.ok(!('mcp' in manifest));
            const spec = await t.get('/openapi.json');
            assert.strictEqual(spec.status, 200);
            assert.match(JSON.parse(spec.text).openapi, /^3\.1/);
        });
        await check('robots.txt: 200 text/plain, sign-in and the API disallowed, the public pages crawlable, sitemap named', async () => {
            const r = await t.get('/robots.txt');
            assert.strictEqual(r.status, 200);
            assert.match(r.headers.get('content-type'), /^text\/plain/);
            assert.match(r.headers.get('cache-control') || '', /public, max-age=\d+/);
            for (const d of ['/auth/', '/api/']) assert.ok(r.text.includes(`Disallow: ${d}`), `missing Disallow: ${d}`);
            for (const d of ['/updates']) assert.ok(!r.text.includes(`Disallow: ${d}`), `${d} must stay crawlable`);
            assert.ok(r.text.includes('Sitemap: https://inventory.openvibe.network/sitemap.xml'), 'sitemap not named');
            assert.ok(/^User-agent: \*$/m.test(r.text), 'no User-agent: * group');
        });

        await check('sitemap.xml: 200 application/xml, real entries, lastmod from the data', async () => {
            const r = await t.get('/sitemap.xml');
            assert.strictEqual(r.status, 200);
            assert.match(r.headers.get('content-type'), /^application\/xml/);
            assert.match(r.headers.get('cache-control') || '', /public, max-age=\d+/);
            for (const p of ['/', '/updates']) assert.ok(r.text.includes(`<loc>https://inventory.openvibe.network${p}</loc>`), `no ${p} entry`);
            // The catalog: /items and every published item. A kind's filter is noindex with /items as canonical: not listed.
            assert.ok(r.text.includes('<loc>https://inventory.openvibe.network/items</loc>'), 'no /items entry');
            assert.ok(!r.text.includes('items?kind='), 'a kind filter is no sitemap entry');
            assert.ok(r.text.includes('<loc>https://inventory.openvibe.network/workshop</loc>'), 'the Workshop is listed');
            const ws = await t.get('/workshop');
            assert.match(ws.text, /<meta name="robots" content="index, follow">/, 'and indexable');
            const items = [...r.text.matchAll(/<loc>https:\/\/inventory\.openvibe\.network\/items\/itd_/g)];
            const expected = require('../server/data/live-definitions.json').definitions.length;
            assert.strictEqual(items.length, expected, `expected ${expected} item entries, got ${items.length}`);
            for (const p of ['/me', '/u/', '/api/']) assert.ok(!r.text.includes(`<loc>https://inventory.openvibe.network${p}`), `private path in sitemap: ${p}`);
            for (const p of ['/auth/login', '/api/v1/ping']) assert.ok(!r.text.includes(`<loc>https://inventory.openvibe.network${p}</loc>`), `${p} is not a public page`);
            const lastmods = [...r.text.matchAll(/<lastmod>([^<]+)<\/lastmod>/g)].map((m) => m[1]);
            assert.ok(lastmods.length > 0, 'no lastmod anywhere');
            assert.ok(lastmods.every((d) => /^\d{4}-\d{2}-\d{2}$/.test(d)), `bad lastmod: ${lastmods.slice(0, 3)}`);
            assert.ok(lastmods.every((d) => d === STATUS_UPDATED), `lastmod must come from STATUS.json (${STATUS_UPDATED}), got ${[...new Set(lastmods)].join(', ')}`);
            for (const p of PRIVATE) assert.ok(!r.text.includes(`https://inventory.openvibe.network${p}`), `private path in sitemap: ${p}`);
        });

        await check('llms.txt: 200 text/plain, real links, nothing private', async () => {
            const r = await t.get('/llms.txt');
            assert.strictEqual(r.status, 200);
            assert.match(r.headers.get('content-type'), /^text\/plain/);
            assert.match(r.headers.get('cache-control') || '', /public, max-age=\d+/);
            assert.ok(r.text.startsWith('# OpenVibe.Inventory'), 'no title');
            // AGT-5: each of Inventory's own pages is linked at its Markdown twin, and the secondary links are Optional.
            assert.ok(r.text.includes('(https://inventory.openvibe.network/index.md)'), 'the home link is not its twin');
            assert.ok(r.text.includes('(https://inventory.openvibe.network/updates.md)'), 'no updates link');
            assert.ok(r.text.includes('\n## Optional\n'), 'no ## Optional section');
            assert.ok(r.text.includes('(https://openvibe.services)'), 'no pointer to the developer platform');
            assert.ok(r.text.includes('https://inventory.openvibe.network/sitemap.xml'), 'sitemap not listed');
            assert.ok(r.text.includes('(https://inventory.openvibe.network/llms-full.txt)'), 'llms-full.txt not listed');
            // The catalog and the public read API are named for language models on purpose.
            assert.ok(r.text.includes('(https://inventory.openvibe.network/items.md)'), 'no /items link');
            assert.ok(r.text.includes('https://inventory.openvibe.network/items.md?kind=live.hat'), 'no kind link');
            assert.ok(r.text.includes('GET /api/v1/kinds'), 'the API section is missing');
            for (const p of ['/auth/']) assert.ok(!r.text.includes(`https://inventory.openvibe.network${p}`), `private path in llms.txt: ${p}`);

            assert.ok(r.text.includes('## Command line'), 'llms.txt has a Command line section');
            assert.ok(r.text.includes(`curl -fsS "https://inventory.openvibe.network/openapi.json" | jq '.paths | keys | length'`));
            assert.ok(r.text.includes(`curl -fsS "https://inventory.openvibe.network/api/v1/feed/public?limit=5" | jq '.items | length'`));
            assert.ok(r.text.includes(`curl -fsS "https://inventory.openvibe.network/items.md" | head -20`));
            assert.ok(r.text.indexOf('## Command line') < r.text.indexOf('## Optional'), 'command line comes before Optional');

            const [openapiCmd, feedCmd, itemsCmd] = recipesFor(r.text, t.base);
            const openapiOut = await runRecipe(openapiCmd);
            assert.match(openapiOut.trim(), /^\d+$/, 'OpenAPI recipe prints a numeric path count');
            assert.ok(Number(openapiOut.trim()) > 0, 'OpenAPI document lists paths');
            const feedOut = await runRecipe(feedCmd);
            assert.match(feedOut.trim(), /^\d+$/, 'feed recipe prints a numeric item count');
            const feed = await t.get('/api/v1/feed/public?limit=5');
            assert.strictEqual(Number(feedOut.trim()), feed.json().items.length, 'feed recipe matches the public feed item count');
            const itemsOut = await runRecipe(itemsCmd);
            assert.ok(itemsOut.replace(/\n$/, '').split('\n').length <= 20, 'items Markdown recipe pipes through head');
            assert.match(itemsOut, /^---\n[\s\S]*title:/, 'items recipe returns the Markdown twin, not HTML');
        });

        await check('llms-full.txt: 200 text/plain, the site title, and every page the sitemap lists', async () => {
            const r = await t.get('/llms-full.txt');
            assert.strictEqual(r.status, 200);
            assert.match(r.headers.get('content-type'), /^text\/plain/);
            assert.match(r.headers.get('cache-control') || '', /public, max-age=\d+/);
            assert.ok(r.text.startsWith('# OpenVibe.Inventory'), 'no title');
            const sitemap = await t.get('/sitemap.xml');
            const locs = [...sitemap.text.matchAll(/<loc>([^<]+)<\/loc>/g)].map((m) => m[1]);
            assert.ok(locs.length >= 2, `sitemap too small: ${locs.length}`);
            for (const loc of locs) assert.ok(r.text.includes(loc), `llms-full.txt is missing ${loc}`);
            assert.ok(r.text.includes('URL: https://inventory.openvibe.network/updates\n'), 'no /updates entry');
            // Every published item: its name, rarity, kind and URL, grouped by kind.
            assert.ok(r.text.includes('Royal Crown'), 'no item names');
            assert.ok(/### Royal Crown\n\nURL: https:\/\/inventory\.openvibe\.network\/items\/itd_[0-9A-HJKMNP-TV-Z]{26}\n/.test(r.text), 'no Royal Crown item line');
            assert.ok(r.text.includes('\n## Hat\n'), 'items are not grouped by kind');
            assert.ok(r.text.includes('Epic Hat'), 'the item line lacks its rarity and kind');
            for (const p of PRIVATE) assert.ok(!r.text.includes(`https://inventory.openvibe.network${p}`), `private path in llms-full.txt: ${p}`);
        });

        await check('home page: WebSite + the site\'s primary type, the same for every crawler', async () => {
            const r = await t.get('/');
            assert.strictEqual(r.status, 200);
            const blocks = [...r.text.matchAll(/<script type="application\/ld\+json">([\s\S]*?)<\/script>/g)].map((m) => JSON.parse(m[1]));
            const types = blocks.map((b) => b['@type']);
            assert.ok(types.includes('WebSite'), `no WebSite node: ${types}`);
            assert.ok(types.includes('WebApplication'), `no primary-type node: ${types}`);
            const site = blocks.find((b) => b['@type'] === 'WebSite');
            assert.strictEqual(site.url, 'https://inventory.openvibe.network');
            assert.strictEqual(site.name, 'OpenVibe.Inventory');
            const page = blocks.find((b) => b['@type'] === 'WebPage');
            assert.strictEqual(page.url, 'https://inventory.openvibe.network/');
        });
    } finally { await t.close(); }

    // IndexNow's key file: served at /<key>.txt only when INDEXNOW_KEY is set (a computed stand-in key here).
    const key = ['in', 'dex', 'now'].join('') + '0123456789';
    const k = await boot({ env: { INDEXNOW_KEY: key } });
    try {
        await check('IndexNow: /<key>.txt answers the key as text/plain when a key is configured', async () => {
            const r = await k.get(`/${key}.txt`);
            assert.strictEqual(r.status, 200);
            assert.match(r.headers.get('content-type'), /^text\/plain/);
            assert.strictEqual(r.text, key);
        });
    } finally { await k.close(); }
    const off = await boot();
    try {
        await check('IndexNow: without a key there is no key file', async () => {
            assert.strictEqual((await off.get(`/${key}.txt`)).status, 404);
        });
    } finally { await off.close(); }
    done();
})();
