'use strict';
// M6-1: page titles carry the brand suffix only when the whole fits 60 (long
// item titles drop it instead of clipping), and one shared home description —
// with the searched collect/earn/wear words — serves the layout default, the
// JSON-LD, the llms.txt summary and the llms-full home text.
delete process.env.NODE_USE_ENV_PROXY;
process.env.NO_PROXY = '127.0.0.1,localhost';
const assert = require('assert');
const http = require('http');
const express = require('express');
const { renderPage } = require('../server/render/layout');
const { createDiscoveryRoutes, homeJsonLd, publicPages, DESCRIPTION } = require('../server/http/discovery');
const { createPageRoutes } = require('../server/http/pages');

const SHARED = 'OpenVibe.Inventory — collect items, badges and effects earned across OpenVibe sites and games, and wear them in chat, on streams and profiles.';
const decode = (s) => s.replace(/&amp;/g, '&').replace(/&lt;/g, '<').replace(/&gt;/g, '>').replace(/&quot;/g, '"').replace(/&#39;/g, "'");
const titleOf = (html) => decode((html.match(/<title>([^<]*)<\/title>/) || [])[1] || '');
const metaOf = (html, name) => decode((html.match(new RegExp(`<meta (?:name|property)="${name}" content="([^"]*)"`)) || [])[1] || '');
const config = { baseUrl: 'https://inventory.openvibe.network' };
const page = (o) => String(renderPage({ config, index: true, viewer: { kind: 'anonymous' }, path: '/', body: '<p>x</p>', ...o }));

function get(server, path) {
    return new Promise((resolve, reject) => {
        http.get({ host: '127.0.0.1', port: server.address().port, path, agent: false }, (res) => {
            let body = '';
            res.setEncoding('utf8');
            res.on('data', (d) => { body += d; });
            res.on('end', () => resolve({ status: res.statusCode, body }));
        }).on('error', reject);
    });
}

let failed = 0;
const check = async (name, fn) => {
    try { await fn(); console.log(`  ✓ ${name}`); }
    catch (e) { failed++; console.log(`  ✗ ${name}\n      ${e.message}`); }
};

(async () => {
    await check('the default description is the shared searched summary on every variant', () => {
        const html = page({});
        assert.strictEqual(metaOf(html, 'description'), SHARED);
        assert.strictEqual(metaOf(html, 'og:description'), SHARED);
        assert.strictEqual(metaOf(html, 'twitter:description'), SHARED);
        assert.ok(SHARED.length <= 160, `shared description too long (${SHARED.length})`);
        assert.strictEqual(DESCRIPTION, SHARED, 'discovery DESCRIPTION is the shared summary');
        assert.ok(JSON.stringify(homeJsonLd(config)).includes(SHARED), 'JSON-LD carries the shared summary');
        assert.ok(publicPages().some((p) => p.path === '/'), 'home is a public page');
    });

    await check('a short title still carries the site suffix', () => {
        assert.strictEqual(titleOf(page({ title: 'Every item', path: '/items' })), 'Every item · OpenVibe.Inventory');
    });

    await check('a long item title drops the suffix instead of clipping', () => {
        const html = page({ title: 'a'.repeat(50), path: '/items/x' });
        assert.ok(!titleOf(html).includes(' · OpenVibe.Inventory'), 'suffix dropped');
        assert.ok(titleOf(html).length <= 60, 'title fits 60');
    });

    await check('served llms.txt carries the shared summary', async () => {
        const app = express();
        app.use(createDiscoveryRoutes({ config, inv: { listKinds: async () => [], listDefinitions: async () => [] } }));
        const server = app.listen(0, '127.0.0.1');
        await new Promise((r) => server.once('listening', r));
        try {
            const llms = await get(server, '/llms.txt');
            assert.strictEqual(llms.status, 200);
            assert.ok(llms.body.includes(`> ${SHARED}`), 'served llms.txt summary is the shared summary');
            const full = await get(server, '/llms-full.txt');
            assert.strictEqual(full.status, 200);
            assert.ok(full.body.includes(SHARED), 'served llms-full home text is the shared summary');
        } finally { server.close(); }
    });

    await check('one shared constant feeds layout, discovery and the home route; updates has its own copy', () => {
        const summary = require('../server/home-summary');
        assert.strictEqual(summary.DESCRIPTION, SHARED, 'home-summary DESCRIPTION is the shared text');
        assert.strictEqual(DESCRIPTION, summary.DESCRIPTION, 'discovery re-exports the shared constant');
        assert.strictEqual(metaOf(page({}), 'description'), summary.DESCRIPTION, 'layout default reads the shared constant');
        assert.ok(summary.UPDATES_DESCRIPTION && summary.UPDATES_DESCRIPTION.length <= 160, 'updates has dedicated copy within 160');
        const routes = createPageRoutes({ config, inv: {} });
        assert.strictEqual(routes.publicViews.updates().description, summary.UPDATES_DESCRIPTION, 'updates page uses its dedicated description');
        assert.notStrictEqual(routes.publicViews.updates().description, SHARED, 'updates no longer falls back to the home summary');
    });

    await check('served /updates carries its dedicated title and social tags, not the home summary', async () => {
        const { boot } = require('./helpers/boot');
        const { UPDATES_DESCRIPTION } = require('../server/home-summary');
        const t = await boot();
        try {
            const r = await t.get('/updates');
            assert.strictEqual(r.status, 200, 'updates answers');
            const title = titleOf(r.text);
            assert.ok(title.includes('What shipped on OpenVibe.Inventory'), `updates title: ${title}`);
            assert.ok(title.length <= 60, `updates title too long (${title.length})`);
            assert.strictEqual(metaOf(r.text, 'og:title'), title, 'og:title matches the updates title');
            assert.strictEqual(metaOf(r.text, 'twitter:title'), title, 'twitter:title matches the updates title');
            assert.strictEqual(metaOf(r.text, 'description'), UPDATES_DESCRIPTION, 'meta description is the dedicated updates copy');
            assert.strictEqual(metaOf(r.text, 'og:description'), UPDATES_DESCRIPTION, 'og:description is the dedicated updates copy');
            assert.strictEqual(metaOf(r.text, 'twitter:description'), UPDATES_DESCRIPTION, 'twitter:description is the dedicated updates copy');
            assert.notStrictEqual(metaOf(r.text, 'description'), SHARED, 'updates does not serve the home summary');
        } finally { await t.close?.(); }
    });

    if (failed) { console.log(`\n${failed} failed`); process.exit(1); }
    console.log('\nall passed');
})().catch((e) => { console.error(e); process.exit(1); });
