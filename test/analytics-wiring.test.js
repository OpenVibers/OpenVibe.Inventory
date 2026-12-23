'use strict';
/**
 * Request analytics wiring (openvibe-sdk analytics.forService, whose own tests cover the collector): with
 * ANALYTICS_INGEST_URL set, an API request reaches the ingest labelled with its mounted template and this site; in a
 * drill (INVENTORY_DRILL) nothing is mounted; the process stop flushes it last, after the store closes.
 */
const assert = require('assert');
const http = require('http');
const { boot, check, done } = require('./helpers/boot');
const { createLifecycle } = require('../server/index');

(async () => {
    const batches = [];
    const ingest = http.createServer(async (req, res) => {
        let raw = '';
        for await (const c of req) raw += c;
        batches.push({ auth: req.headers.authorization, body: JSON.parse(raw) });
        res.writeHead(202).end();
    });
    await new Promise((r) => ingest.listen(0, '127.0.0.1', r));
    process.env.ANALYTICS_INGEST_URL = `http://127.0.0.1:${ingest.address().port}/api/v1/analytics/ingest`;
    process.env.ANALYTICS_VISITOR_KEY = Buffer.alloc(32, 7).toString('base64url');

    await check('an API request reaches the ingest as /api/v1/kinds/:id on this site, with the service token', async () => {
        const t = await boot();
        try {
            assert.ok(t.ctx.traffic, 'the collector is mounted');
            await t.get('/api/v1/kinds/hat');
            await t.ctx.traffic.stop();
            const events = batches.flatMap((b) => b.body.events);
            const kind = events.find((e) => e.route === '/api/v1/kinds/:id');
            assert.ok(kind, JSON.stringify(events));
            assert.strictEqual(kind.site, 'inventory.openvibe.network');
            assert.match(batches[0].auth, /^Bearer \S+$/);
            assert.ok(t.network.tokenRequests.some((r) => r.scope === 'network.analytics.ingest'));
        } finally { await t.close(); }
    });

    await check('a drill mounts nothing and sends nothing', async () => {
        batches.length = 0;
        const t = await boot({ env: { INVENTORY_DRILL: '1' } });
        try {
            assert.strictEqual(t.ctx.traffic, null);
            await t.get('/api/v1/kinds/hat');
            assert.strictEqual(batches.length, 0);
        } finally { await t.close(); }
    });

    await check('the stop flushes analytics last, after the store closes', async () => {
        const steps = [];
        const ctx = { keys: { client: { stop() {} } }, s: { close: async () => { steps.push('store.close'); } }, traffic: { stop: async () => { steps.push('traffic.stop'); } } };
        const server = http.createServer();
        await new Promise((r) => server.listen(0, '127.0.0.1', r));
        await createLifecycle({ server, ctx, exit() {}, signals: false }).stop('SIGTERM');
        assert.deepStrictEqual(steps, ['store.close', 'traffic.stop']);
    });

    await new Promise((r) => ingest.close(r));
    done();
})().catch((err) => { console.error(err); process.exit(1); });
