'use strict';
/**
 * Inventory's public site feed (plan 10c, feed coverage v2): GET /api/v1/feed/public serves only the newest published
 * public item definitions as feed.item@1 cards (openvibe-shared/feed-source), anonymous, with CORS, 60 s cache,
 * ETag/304 and 503 on a database failure. Drafts, items in review, retired items, malformed rows, instances,
 * ownership, equipped sets, ledger rows, subjects, credit names, issuers and attributes never appear.
 */
const assert = require('assert');
const { boot, check, done } = require('./helpers/boot');
const { createInventoryFeed } = require('../server/feed-source');

const id = (n) => `itd_${String(n).padStart(26, '0')}`;
const INST = `inv_${String(1).padStart(26, '0')}`;
const T0 = '2026-12-01T00:00:00.000Z';

async function addDefinition(t, d) {
    await t.ctx.s.db.exec(`INSERT INTO inventory_definitions
        (id, kind, name, description, art, rarity, attributes, issuer, status, created_at, updated_at, published_at, credit_subject, credit_name)
        VALUES ($1, $2, $3, $4, $5, $6, $7, $8, $9, $10, $11, $12, $13, $14)`,
    [d.id, d.kind, d.name, d.description == null ? null : d.description, JSON.stringify(d.art || { emoji: '◆' }),
        d.rarity || 'common', JSON.stringify(d.attributes || {}), d.issuer || 'service:live', d.status || 'published',
        d.created_at || T0, d.updated_at || T0, d.published_at === undefined ? null : d.published_at,
        d.credit_subject || null, d.credit_name || null]);
}


/** Call a createInventoryFeed handler with a minimal req/res so both hub and standalone bases can be checked. */
function callFeed(feed, { limit = 50, inm = null } = {}) {
    const headers = {};
    let status = 200;
    let text = '';
    const res = {
        set(obj) { for (const [k, v] of Object.entries(obj)) headers[k.toLowerCase()] = v; return res; },
        status(code) { status = code; return res; },
        send(body) { text = String(body); return res; },
        end() { return res; },
    };
    const req = {
        query: { limit: String(limit) },
        get(name) { return String(name || '').toLowerCase() === 'if-none-match' ? (inm || undefined) : undefined; },
    };
    return Promise.resolve(feed.handler(req, res)).then(() => ({
        status, headers, text, json() { return JSON.parse(text); },
    }));
}

(async () => {
    const t = await boot({ env: { PUBLIC_URL: 'https://openvibe.my/inventory' } });
    const alice = t.network.addUser('alice');
    const HOSTILE_TITLE = '<b>Neon</b> <script>alert(1)</script>Badge\u0007\u202e';
    const HOSTILE_DESC = '<img src=x onerror=alert(1)> A <i>shiny</i>\u0007 badge\u001b with\u200b glow ' + 'x'.repeat(520);
    const EXPECTED = [id(11), id(10), id(20), id(19), id(12), id(30)];
    const PRIVATE = ['PRIVATE_CREDIT_MARKER', 'PRIVATE_OWNERSHIP_MARKER', 'PRIVATE_GRANT_KEY_MARKER', 'PRIVATE_REASON_MARKER',
        'PRIVATE_LEDGER_MARKER', 'DRAFT_MARKER', 'REVIEW_MARKER', 'RETIRED_MARKER', 'MALFORMED_ID_MARKER', 'MALFORMED_DATE_MARKER',
        alice.subject, 'service:live', 'user:', 'issuer', 'credit', 'attributes', 'supply', 'actor', 'grantors', 'aliases'];
    let first;
    try {
        // Start from the test's own definitions (a fresh boot seeds Live's 70 published cosmetics).
        await t.ctx.s.db.exec('DELETE FROM inventory_definitions');

        // Published public items: newest first, a tie broken by id DESC, hostile text, long text, and a Workshop badge.
        await addDefinition(t, { id: id(11), kind: 'live.chat_tag', name: HOSTILE_TITLE, description: HOSTILE_DESC, rarity: 'rare', published_at: '2026-12-11T09:30:00.000Z' });
        await addDefinition(t, { id: id(10), kind: 'live.hat', name: 'Aurora Crown', description: 'A glowing crown for the night sky.', rarity: 'legendary', published_at: '2026-12-10T12:00:00.000Z' });
        await addDefinition(t, { id: id(20), kind: 'live.name_effect', name: 'Twin Glow A', description: 'First tie by id.', rarity: 'epic', published_at: '2026-12-09T08:00:00.000Z' });
        await addDefinition(t, { id: id(19), kind: 'live.name_effect', name: 'Twin Glow B', description: 'Second tie by id.', rarity: 'epic', published_at: '2026-12-09T08:00:00.000Z' });
        await addDefinition(t, { id: id(12), kind: 'live.particle', name: 'Long ' + 'A'.repeat(300), description: 'B'.repeat(700), rarity: 'uncommon', published_at: '2026-12-08T08:00:00.000Z' });
        await addDefinition(t, { id: id(30), kind: 'network.badge', name: 'Workshop Star', description: 'A public workshop badge.', rarity: 'common',
            issuer: `user:${alice.subject}`, credit_subject: alice.subject, credit_name: 'PRIVATE_CREDIT_MARKER', published_at: '2026-12-07T08:00:00.000Z' });

        // Not public: draft, in review, retired, and published rows with no or malformed data.
        await addDefinition(t, { id: id(40), kind: 'live.hat', name: 'DRAFT_MARKER', status: 'draft', published_at: null });
        await addDefinition(t, { id: id(41), kind: 'live.hat', name: 'REVIEW_MARKER', status: 'in_review', published_at: '2026-12-12T00:00:00.000Z' });
        await addDefinition(t, { id: id(42), kind: 'live.hat', name: 'RETIRED_MARKER', status: 'retired', published_at: '2026-12-12T00:00:00.000Z' });
        await addDefinition(t, { id: 'bad-id', kind: 'live.hat', name: 'MALFORMED_ID_MARKER', published_at: '2026-12-13T00:00:00.000Z' });
        await addDefinition(t, { id: id(43), kind: 'live.hat', name: 'MALFORMED_DATE_MARKER', published_at: 'not-a-date' });
        await addDefinition(t, { id: id(44), kind: 'live.hat', name: '   <b> </b>\u0007 ', description: 'no title after cleaning', published_at: '2026-12-13T00:00:00.000Z' });
        await addDefinition(t, { id: id(45), kind: 'live.hat', name: 'No published time', published_at: null });

        // Private inventory state around the published items: none of these markers or rows may leak.
        await t.ctx.s.db.exec(`INSERT INTO inventory_instances (id, definition_id, owner_subject, origin, state, attributes, acquired_at, updated_at)
            VALUES ($1, $2, $3, 'granted', 'owned', $4, $5, $5)`,
        [INST, id(10), alice.subject, JSON.stringify({ secret: 'PRIVATE_OWNERSHIP_MARKER' }), T0]);
        await t.ctx.s.db.exec(`INSERT INTO inventory_grants (issuer, idempotency_key, instance_id, created_at) VALUES ('service:live', 'PRIVATE_GRANT_KEY_MARKER', $1, $2)`, [INST, T0]);
        await t.ctx.s.db.exec(`INSERT INTO inventory_equipped (owner_subject, kind, slot, instance_id, updated_at) VALUES ($1, 'live.hat', 'hat', $2, $3)`, [alice.subject, INST, T0]);
        await t.ctx.s.db.exec(`INSERT INTO inventory_ledger (at, action, owner_subject, instance_id, definition_id, actor, reason, detail)
            VALUES ($1, 'granted', $2, $3, $4, 'service:live', 'PRIVATE_REASON_MARKER', $5)`,
        [T0, alice.subject, INST, id(10), JSON.stringify({ note: 'PRIVATE_LEDGER_MARKER' })]);

        await check('published public definitions only, newest first, cleaned and bounded, with canonical page URLs', async () => {
            first = await t.get('/api/v1/feed/public');
            assert.strictEqual(first.status, 200, first.text);
            assert.strictEqual(first.headers.get('access-control-allow-origin'), '*');
            assert.strictEqual(first.headers.get('cache-control'), 'public, max-age=60');
            assert.match(first.headers.get('etag') || '', /^"[A-Za-z0-9_-]{27}"$/);
            const body = first.json();
            assert.strictEqual(body.site, 'inventory');
            assert.strictEqual(body.site_name, 'Inventory');
            assert.ok(Number.isFinite(Date.parse(body.generated_at)));
            assert.deepStrictEqual(body.items.map((x) => x.id), EXPECTED, 'newest published_at DESC, id DESC');
            for (const item of body.items) {
                assert.deepStrictEqual(Object.keys(item).sort(), ['at', 'id', 'kind', 'text', 'title', 'type', 'url']);
                assert.strictEqual(item.type, 'item');
                assert.strictEqual(item.kind, 'update');
                assert.match(item.at, /^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}\.\d{3}Z$/);
                assert.strictEqual(item.url, `https://openvibe.my/inventory/${item.id}`, 'canonical openvibe.my/inventory page');
                assert.ok(item.title.length > 0 && item.title.length <= 200, 'title bounded');
                assert.ok(item.text.length > 0 && item.text.length <= 500, 'text bounded');
                assert.ok(!/[<>]/.test(item.title + item.text), 'no markup brackets');
                assert.ok(!/[\u0000-\u001f\u007f-\u009f\u200b-\u200f\u202a-\u202e\u2060-\u206f\ufeff]/.test(item.title + item.text), 'no control or bidi chars');
            }
            const byId = Object.fromEntries(body.items.map((x) => [x.id, x]));
            assert.strictEqual(byId[id(11)].title, 'Neon Badge');
            assert.ok(byId[id(11)].text.startsWith('Rare Chat tag: A shiny badge with glow'), byId[id(11)].text);
            assert.ok(!/script|alert|onerror/i.test(byId[id(11)].text + byId[id(11)].title));
            assert.strictEqual(byId[id(10)].title, 'Aurora Crown');
            assert.strictEqual(byId[id(10)].text, 'Legendary Hat: A glowing crown for the night sky.');
            assert.strictEqual(byId[id(12)].title.length, 200);
            assert.ok(byId[id(12)].title.startsWith('Long A'));
            assert.ok(byId[id(12)].text.startsWith('Uncommon Particle effect: B'));
            assert.ok(byId[id(12)].text.length <= 500);
            assert.strictEqual(byId[id(30)].title, 'Workshop Star');
            assert.ok(byId[id(30)].text.includes('Common Badge') && byId[id(30)].text.includes('A public workshop badge.'));
            for (const marker of PRIVATE) assert.ok(!first.text.includes(marker), `${marker} must not leak`);
            // Every item URL is a real canonical page (and anonymous GET of the feed needed no token).
            for (const item of body.items) {
                const path = new URL(item.url).pathname;
                const page = await t.get(path);
                assert.strictEqual(page.status, 200, `${path}: canonical page`);
                assert.ok(page.text.includes(`rel="canonical" href="${item.url}"`), `${path}: canonical link`);
            }
        });

        await check('limit is respected and clamped to 1..100', async () => {
            const two = await t.get('/api/v1/feed/public?limit=2');
            assert.strictEqual(two.status, 200);
            assert.deepStrictEqual(two.json().items.map((x) => x.id), EXPECTED.slice(0, 2));
            const zero = await t.get('/api/v1/feed/public?limit=0');
            assert.strictEqual(zero.status, 200);
            assert.deepStrictEqual(zero.json().items.map((x) => x.id), EXPECTED.slice(0, 1));
            const big = await t.get('/api/v1/feed/public?limit=1000');
            assert.strictEqual(big.status, 200);
            assert.deepStrictEqual(big.json().items.map((x) => x.id), EXPECTED);
            const junk = await t.get('/api/v1/feed/public?limit=abc');
            assert.strictEqual(junk.status, 200);
            assert.deepStrictEqual(junk.json().items.map((x) => x.id), EXPECTED);
        });

        await check('ETag answers 304, and an empty store returns an empty list', async () => {
            const etag = first.headers.get('etag');
            const cached = await t.get('/api/v1/feed/public', { headers: { 'if-none-match': etag } });
            assert.strictEqual(cached.status, 304);
            assert.strictEqual(cached.text, '');
            assert.strictEqual(cached.headers.get('etag'), etag);
            assert.strictEqual(cached.headers.get('cache-control'), 'public, max-age=60');
            assert.strictEqual(cached.headers.get('access-control-allow-origin'), '*');
            for (const table of ['inventory_equipped', 'inventory_grants', 'inventory_instances', 'inventory_definition_aliases', 'inventory_definitions']) {
                await t.ctx.s.db.exec(`DELETE FROM ${table}`);
            }
            const empty = await t.get('/api/v1/feed/public');
            assert.strictEqual(empty.status, 200);
            const body = empty.json();
            assert.strictEqual(body.site, 'inventory');
            assert.strictEqual(body.site_name, 'Inventory');
            assert.deepStrictEqual(body.items, []);
            assert.deepStrictEqual(body.withdrawn.map((x) => x.id).sort(), EXPECTED.slice().sort(), 'deleting the store explicitly withdraws every tracked item');
            assert.deepStrictEqual(body.restored, []);
            assert.notStrictEqual(empty.headers.get('etag'), etag, 'retiring items changes the ETag before any 304');
            assert.ok(empty.headers.get('etag'));
            assert.ok(Number.isFinite(Date.parse(body.generated_at)));
            const empty304 = await t.get('/api/v1/feed/public', { headers: { 'if-none-match': empty.headers.get('etag') } });
            assert.strictEqual(empty304.status, 304, 'the fully reconciled withdrawal response is stable behind 304');
            assert.strictEqual(empty304.headers.get('etag'), empty.headers.get('etag'));
        });

        await check('durable withdrawals cover oldest, last, below-page, empty and aged history; restoration and 304', async () => {
            await t.ctx.s.db.exec('DELETE FROM inventory_feed_publications');
            await t.ctx.s.db.exec('DELETE FROM inventory_definitions');
            const d = id(54), c = id(53), b = id(52), a = id(51);
            const defs = [
                { id: a, kind: 'live.hat', name: 'A oldest', published_at: '2026-12-01T00:00:00.000Z' },
                { id: b, kind: 'live.hat', name: 'B middle', published_at: '2026-12-02T00:00:00.000Z' },
                { id: c, kind: 'live.hat', name: 'C newer', published_at: '2026-12-03T00:00:00.000Z' },
                { id: d, kind: 'live.hat', name: 'D newest', published_at: '2026-12-04T00:00:00.000Z' },
            ];
            for (const def of defs) await addDefinition(t, def);
            let r = await t.get('/api/v1/feed/public');
            assert.strictEqual(r.status, 200, r.text);
            let body = r.json();
            assert.deepStrictEqual(body.items.map((x) => x.id), [d, c, b, a]);
            assert.deepStrictEqual(body.withdrawn, []);
            assert.deepStrictEqual(body.restored, []);
            let tag = r.headers.get('etag');

            // Retire the oldest item while a narrow page does not list it: the ETag changes and the withdrawal is sent.
            await t.ctx.s.db.exec(`UPDATE inventory_definitions SET status = 'retired' WHERE id = '${a}'`);
            r = await t.get('/api/v1/feed/public?limit=2', { headers: { 'if-none-match': tag } });
            assert.strictEqual(r.status, 200, 'retiring a below-page item is not hidden behind 304');
            body = r.json();
            assert.deepStrictEqual(body.items.map((x) => x.id), [d, c]);
            assert.deepStrictEqual(body.withdrawn, [{ id: a, type: 'item' }]);
            assert.deepStrictEqual(body.restored, []);
            assert.notStrictEqual(r.headers.get('etag'), tag);
            tag = r.headers.get('etag');
            const stable = await t.get('/api/v1/feed/public?limit=2', { headers: { 'if-none-match': tag } });
            assert.strictEqual(stable.status, 304, 'durable withdrawal response answers 304 only after tracking');
            assert.ok(!r.text.includes('A oldest'), 'withdrawn rows leak no text');

            // Retire the newest/last and every survivor: the empty response carries all withdrawals.
            for (const gone of [d, b, c]) await t.ctx.s.db.exec(`UPDATE inventory_definitions SET status = 'retired' WHERE id = '${gone}'`);
            r = await t.get('/api/v1/feed/public?limit=2', { headers: { 'if-none-match': tag } });
            assert.strictEqual(r.status, 200, r.text);
            body = r.json();
            assert.deepStrictEqual(body.items, []);
            assert.deepStrictEqual(body.withdrawn.map((x) => x.id).sort(), [a, b, c, d].sort(), 'last/empty retirement withdraws every tracked row');
            assert.deepStrictEqual(body.restored, []);
            for (const name of ['A oldest', 'B middle', 'C newer', 'D newest']) assert.ok(!r.text.includes(name));
            tag = r.headers.get('etag');

            // Restore D and B: with limit=1 D is served in items, B is live history outside the page and restored explicitly.
            await t.ctx.s.db.exec(`UPDATE inventory_definitions SET status = 'published' WHERE id = ANY(ARRAY['${d}', '${b}'])`);
            r = await t.get('/api/v1/feed/public?limit=1', { headers: { 'if-none-match': tag } });
            assert.strictEqual(r.status, 200, r.text);
            body = r.json();
            assert.deepStrictEqual(body.items.map((x) => x.id), [d]);
            assert.deepStrictEqual(body.withdrawn.map((x) => x.id).sort(), [a, c].sort());
            assert.deepStrictEqual(body.restored.map((x) => x.id), [b], 'restored live row outside the page arrives with its original clock');
            assert.strictEqual(body.restored[0].at, '2026-12-02T00:00:00.000Z');
            tag = r.headers.get('etag');
            assert.strictEqual((await t.get('/api/v1/feed/public?limit=1', { headers: { 'if-none-match': tag } })).status, 304);

            // A wider read lists B in items without an acknowledgement; narrowing still reconciles B.
            r = await t.get('/api/v1/feed/public?limit=50');
            body = r.json();
            assert.deepStrictEqual(body.items.map((x) => x.id), [d, b]);
            assert.deepStrictEqual(body.withdrawn.map((x) => x.id).sort(), [a, c].sort());
            assert.deepStrictEqual(body.restored, []);
            r = await t.get('/api/v1/feed/public?limit=1');
            body = r.json();
            assert.deepStrictEqual(body.items.map((x) => x.id), [d]);
            assert.deepStrictEqual(body.withdrawn.map((x) => x.id).sort(), [a, c].sort(), 'still-published history outside the page is never withdrawn');
            assert.deepStrictEqual(body.restored.map((x) => x.id), [b], 'a wide read cannot consume an off-page restoration');
        });

        await check('one authoritative eligibility view covers new and tracked rows and preserves tied and aged history', async () => {
            await t.ctx.s.db.exec('DELETE FROM inventory_feed_publications');
            await t.ctx.s.db.exec('DELETE FROM inventory_definitions');
            const target = id(70), tiedB = id(72), tiedA = id(71), aged = id(73), fresh = id(75);
            const defs = [
                { id: aged, kind: 'live.hat', name: 'Aged history', published_at: '2026-12-01T00:00:00.000Z' },
                { id: tiedA, kind: 'live.hat', name: 'Tied A', published_at: '2026-12-03T00:00:00.000Z' },
                { id: tiedB, kind: 'live.hat', name: 'Tied B', published_at: '2026-12-03T00:00:00.000Z' },
                { id: target, kind: 'live.hat', name: 'Tracked race', published_at: '2026-12-04T00:00:00.000Z' },
            ];
            for (const def of defs) await addDefinition(t, def);
            let r = await t.get('/api/v1/feed/public?limit=50');
            assert.strictEqual(r.status, 200, r.text);
            assert.deepStrictEqual(r.json().items.map((x) => x.id), [target, tiedB, tiedA, aged], 'initial page tracks every row');

            const db = t.ctx.s.db;
            const many = db.many;
            let retireAfterSnapshot = null;
            db.many = async function (sql, params) {
                const rows = await many.call(this, sql, params);
                if (retireAfterSnapshot && typeof sql === 'string' && sql.includes('ORDER BY d.published_at DESC, d.id DESC LIMIT $1')) {
                    const retire = retireAfterSnapshot;
                    retireAfterSnapshot = null;
                    await db.exec("UPDATE inventory_definitions SET status = 'retired' WHERE id = $1", [retire]);
                }
                return rows;
            };
            try {
                // A new untracked row retired after the page snapshot must not be emitted by that earlier snapshot.
                await addDefinition(t, { id: fresh, kind: 'live.hat', name: 'Fresh race', published_at: '2026-12-05T00:00:00.000Z' });
                retireAfterSnapshot = fresh;
                r = await t.get('/api/v1/feed/public?limit=2');
                assert.strictEqual(r.status, 200, r.text);
                let body = r.json();
                assert.deepStrictEqual(body.items.map((x) => x.id), [target, tiedB], 'new row retired during the read is omitted and the next newest row fills the page');
                assert.deepStrictEqual(body.withdrawn, [], 'an untracked row never served needs no withdrawal');
                assert.ok(!r.text.includes('Fresh race'));

                // A tracked row retired after the page snapshot must be withdrawn, not kept by the earlier snapshot.
                retireAfterSnapshot = target;
                r = await t.get('/api/v1/feed/public?limit=2');
                assert.strictEqual(r.status, 200, r.text);
                body = r.json();
                assert.deepStrictEqual(body.items.map((x) => x.id), [tiedB, tiedA], 'retired tracked row leaves and tied eligibility fills the page in order');
                assert.deepStrictEqual(body.withdrawn, [{ id: target, type: 'item' }], 'retired tracked row is explicitly withdrawn');
                assert.deepStrictEqual(body.restored, [], 'aged active history is not re-announced as restored');
                assert.ok(!r.text.includes('Tracked race'));
            } finally {
                db.many = many;
            }
            r = await t.get('/api/v1/feed/public?limit=50');
            const after = r.json();
            assert.deepStrictEqual(after.items.map((x) => x.id), [tiedB, tiedA, aged], 'eligible tied and aged history stays listed');
            assert.deepStrictEqual(after.withdrawn, [{ id: target, type: 'item' }], 'only the ineligible tracked row is withdrawn');
        });

        await check('restorations stay durable across 100/50 reader orders with original clocks on hub and standalone', async () => {
            const bases = [
                ['hub', 'https://openvibe.my/inventory', (itemId) => `https://openvibe.my/inventory/${itemId}`],
                ['standalone', 'https://inventory.openvibe.network', (itemId) => `https://inventory.openvibe.network/items/${itemId}`],
            ];
            for (const [label, baseUrl, cardUrl] of bases) {
                await t.ctx.s.db.exec('DELETE FROM inventory_feed_publications');
                await t.ctx.s.db.exec('DELETE FROM inventory_definitions');
                const defs = [];
                for (let n = 1; n <= 55; n++) {
                    defs.push({ id: id(n), kind: 'live.hat', name: `Item ${n}`, published_at: new Date(Date.parse('2026-11-01T00:00:00.000Z') + n * 3600000).toISOString() });
                }
                for (const def of defs) await addDefinition(t, def);
                const inside = defs[54], outside = defs[0];
                const feed = createInventoryFeed({ config: { baseUrl }, db: t.ctx.s.db, log: { warn() {} }, now: () => Date.parse('2026-12-21T09:00:00.000Z') });

                // Track all 55 rows with a wide first read, then retire one inside the first 50 and one outside it.
                let r = await callFeed(feed, { limit: 100 });
                assert.strictEqual(r.status, 200, r.text);
                assert.strictEqual(r.json().items.length, 55);
                assert.strictEqual(r.json().items[0].url, cardUrl(inside.id));
                await t.ctx.s.db.exec(`UPDATE inventory_definitions SET status = 'retired' WHERE id = ANY(ARRAY['${inside.id}', '${outside.id}'])`);
                r = await callFeed(feed, { limit: 50 });
                assert.strictEqual(r.status, 200, r.text);
                assert.deepStrictEqual(r.json().withdrawn.map((x) => x.id).sort(), [inside.id, outside.id].sort(), `${label}: both tracked retirements are withdrawn`);
                assert.deepStrictEqual(r.json().items.map((x) => x.id), defs.slice(4, 54).reverse().map((x) => x.id), `${label}: top 50 remain`);

                // Both are live again. The 100-item reader serves the outside row in its page but must not consume the
                // restoration receipt that Network's 50-item poll needs. Both in-page and off-page receipts stay durable.
                await t.ctx.s.db.exec(`UPDATE inventory_definitions SET status = 'published' WHERE id = ANY(ARRAY['${inside.id}', '${outside.id}'])`);
                r = await callFeed(feed, { limit: 100 });
                assert.strictEqual(r.status, 200, r.text);
                assert.strictEqual(r.json().items.length, 55);
                assert.strictEqual(r.json().items[0].id, inside.id, `${label}: inside restored row is served by wide reader`);
                assert.strictEqual(r.json().items[54].id, outside.id, `${label}: outside restored row is served in wide page`);
                assert.deepStrictEqual(r.json().restored, [], `${label}: wide reader already lists both`);
                const outsideReceipt = await t.ctx.s.db.maybe('SELECT withdrawn FROM inventory_feed_publications WHERE source_id = $1', [outside.id]);
                const insideReceipt = await t.ctx.s.db.maybe('SELECT withdrawn FROM inventory_feed_publications WHERE source_id = $1', [inside.id]);
                assert.strictEqual(outsideReceipt.withdrawn, true, `${label}: wide reader keeps the outside restoration receipt`);
                assert.strictEqual(insideReceipt.withdrawn, true, `${label}: serving an in-window restoration cannot acknowledge it`);

                // Network's 50-item poll gets the inside row in items and the outside row in restored at its original clock.
                r = await callFeed(feed, { limit: 50 });
                assert.strictEqual(r.status, 200, r.text);
                let body = r.json();
                assert.deepStrictEqual(body.items.map((x) => x.id), defs.slice(5).reverse().map((x) => x.id), `${label}: Network page reflects the restored inside row`);
                assert.strictEqual(body.items[0].id, inside.id, `${label}: inside restoration appears in Network items`);
                assert.deepStrictEqual(body.restored.map((x) => x.id), [outside.id], `${label}: outside restoration reaches Network's 50 poll`);
                assert.strictEqual(body.restored[0].at, outside.published_at, `${label}: restored outside row keeps its original timestamp`);
                assert.strictEqual(body.restored[0].url, cardUrl(outside.id), `${label}: restored link uses the configured canonical base`);
                const tag = r.headers.etag;
                const cached = await callFeed(feed, { limit: 50, inm: tag });
                assert.strictEqual(cached.status, 304, `${label}: the durable restoration response is stable behind 304`);
                r = await callFeed(feed, { limit: 50 });
                body = r.json();
                assert.deepStrictEqual(body.restored.map((x) => x.id), [outside.id], `${label}: another 50 reader without the ETag still receives the restoration`);
                r = await callFeed(feed, { limit: 1 });
                assert.strictEqual(r.status, 200, r.text);
                assert.deepStrictEqual(r.json().restored.map((x) => x.id), [outside.id], `${label}: a narrower reader also sees the outside restoration`);
            }
        });

        await check('independent 50/100 reads cannot consume a restoration later needed below rank 50', async () => {
            const db = t.ctx.s.db;
            const bases = [
                ['hub', 'https://openvibe.my/inventory', '/'],
                ['standalone', 'https://inventory.openvibe.network', '/items/'],
            ];
            const clock = '2026-12-04T10:00:00.000Z';
            const batch = (ids) => db.exec(`INSERT INTO inventory_definitions
                (id, kind, name, art, rarity, attributes, issuer, status, created_at, updated_at, published_at)
                SELECT def_id, 'live.hat', 'Public hat', '{"emoji":"o"}', 'common', '{}', 'service:live',
                    'published', $2, $2, $2 FROM unnest($1::text[]) def_id`, [ids, clock]);
            const active = (r) => r.items.concat(r.restored);
            for (const [label, baseUrl, prefix] of bases) {
                const feed = createInventoryFeed({ config: { baseUrl }, db });
                for (const rank of [49, 50, 51]) for (const limits of [[100, 50], [50, 100]]) {
                    const what = `${label} rank ${rank}, ${limits[0]} reader first`;
                    await db.exec('DELETE FROM inventory_feed_publications');
                    await db.exec('DELETE FROM inventory_definitions');
                    await batch(Array.from({ length: 55 }, (_, i) => id(i + 1)));
                    const key = id(56 - Math.min(rank, 50));
                    const nearby = id(56 - Math.min(rank, 50) - 1);
                    assert.equal((await callFeed(feed, { limit: 100 })).status, 200);
                    await db.exec("UPDATE inventory_definitions SET status = 'retired' WHERE id = $1", [key]);
                    const retired = await callFeed(feed);
                    assert.deepStrictEqual(retired.json().withdrawn, [{ id: key, type: 'item' }], `${what}: retired`);
                    if (rank === 51) await batch([id(56)]);
                    await db.exec("UPDATE inventory_definitions SET status = 'published' WHERE id = $1", [key]);

                    // Neither an independent reader nor a consumer whose write later fails has acknowledged the card.
                    for (const limit of limits) {
                        const r = await callFeed(feed, { limit });
                        assert.equal(r.status, 200);
                        const body = r.json();
                        assert.equal(body.items.findIndex((x) => x.id === key) + 1, rank <= limit ? rank : 0, what);
                        assert.deepStrictEqual(active(body).filter((x) => x.id === key).map((x) => x.at), [clock], what);
                    }
                    if (rank < 51) await batch(Array.from({ length: 51 - rank }, (_, i) => id(56 + i)));

                    const received = await callFeed(feed, { inm: retired.headers.etag });
                    assert.equal(received.status, 200, what);
                    const body = received.json();
                    assert.ok(!body.items.some((x) => x.id === key), `${what}: the restored row has moved beyond the page`);
                    assert.deepStrictEqual(body.restored.map((x) => [x.id, x.at, x.url]),
                        [[key, clock, baseUrl + prefix + key]], `${what}: an off-page restoration survives earlier reads`);
                    assert.ok(!body.withdrawn.some((x) => x.id === nearby), `${what}: ordinary aged history remains public`);
                    const retry = await callFeed(feed);
                    assert.deepStrictEqual(retry.json().restored, body.restored, `${what}: an unconditional failed-write retry can reconcile`);
                    assert.equal((await callFeed(feed, { inm: received.headers.etag })).status, 304, `${what}: unchanged after commit`);

                    await db.exec("UPDATE inventory_definitions SET status = 'retired' WHERE id = $1", [key]);
                    const withdrawnAgain = await callFeed(feed, { inm: received.headers.etag });
                    assert.equal(withdrawnAgain.status, 200, what);
                    assert.deepStrictEqual(withdrawnAgain.json().withdrawn, [{ id: key, type: 'item' }], what);
                    assert.deepStrictEqual(withdrawnAgain.json().restored, [], `${what}: another retirement wins over restoration`);
                }
            }
        });

        await check('an edit below the page is resent in restored until withdrawn, in both reader orders', async () => {
            const db = t.ctx.s.db;
            const feed = createInventoryFeed({ config: { baseUrl: 'https://openvibe.my/inventory' }, db, log: { warn() {} } });
            const at = (n) => new Date(Date.parse('2026-11-01T00:00:00.000Z') + n * 3600000).toISOString();
            const rename = (defId, name) => db.exec('UPDATE inventory_definitions SET name = $2 WHERE id = $1', [defId, name]);
            const restoredOf = (r) => r.json().restored.map((x) => [x.id, x.title, x.text, x.at]);
            for (const wideFirst of [false, true]) {
                const what = wideFirst ? '100 reader first' : '50 reader first';
                await db.exec('DELETE FROM inventory_feed_publications');
                await db.exec('DELETE FROM inventory_definitions');
                for (let n = 1; n <= 50; n++) await addDefinition(t, { id: id(n), kind: 'live.hat', name: `Item ${n}`, description: `Words ${n}.`, published_at: at(n) });
                assert.strictEqual((await callFeed(feed, { limit: wideFirst ? 100 : 50 })).json().items.length, 50, what);
                for (let n = 51; n <= 55; n++) await addDefinition(t, { id: id(n), kind: 'live.hat', name: `Item ${n}`, published_at: at(n) });
                let r = await callFeed(feed);
                assert.deepStrictEqual(r.json().restored, [], `${what}: unchanged history below the page is not resent`);
                let tag = r.headers.etag;

                // Rename the oldest (rank 55) and change the words of rank 54: both are below Network's page.
                await rename(id(1), 'Item 1 renamed');
                await db.exec('UPDATE inventory_definitions SET description = $2 WHERE id = $1', [id(2), 'New words.']);
                if (wideFirst) assert.strictEqual((await callFeed(feed, { limit: 100 })).json().items[54].title, 'Item 1 renamed', what);
                r = await callFeed(feed, { inm: tag });
                assert.strictEqual(r.status, 200, `${what}: an edit below the page is not hidden behind 304`);
                assert.deepStrictEqual(restoredOf(r), [
                    [id(2), 'Item 2', 'Common Hat: New words.', at(2)],
                    [id(1), 'Item 1 renamed', 'Common Hat: Words 1.', at(1)],
                ], `${what}: edited rows below the page arrive with the new words at their first clock`);
                assert.strictEqual(r.json().items.length, 50, what);
                tag = r.headers.etag;
                assert.strictEqual((await callFeed(feed, { inm: tag })).status, 304, `${what}: unchanged after the edit`);

                // No read acknowledges it: a wider read, a repeat read and putting the old name back still resend it.
                await callFeed(feed, { limit: 100 });
                assert.deepStrictEqual(restoredOf(await callFeed(feed)).map((x) => x[0]), [id(2), id(1)], `${what}: a read does not consume the edit`);
                await rename(id(1), 'Item 1');
                r = await callFeed(feed, { inm: tag });
                assert.strictEqual(r.status, 200, what);
                assert.deepStrictEqual(restoredOf(r)[1], [id(1), 'Item 1', 'Common Hat: Words 1.', at(1)], `${what}: an edit put back reaches Network too`);

                // An edit made on the page is resent once the row falls below it.
                await rename(id(10), 'Item 10 renamed');
                assert.strictEqual((await callFeed(feed)).json().items.find((x) => x.id === id(10)).title, 'Item 10 renamed', what);
                for (let n = 56; n <= 60; n++) await addDefinition(t, { id: id(n), kind: 'live.hat', name: `Item ${n}`, published_at: at(n) });
                r = await callFeed(feed);
                assert.ok(!r.json().items.some((x) => x.id === id(10)), what);
                assert.deepStrictEqual(restoredOf(r).map((x) => [x[0], x[1]]), [[id(10), 'Item 10 renamed'], [id(2), 'Item 2'], [id(1), 'Item 1']],
                    `${what}: an edit from the page follows the row below it; unedited rows 3 to 9 stay out`);

                // Retiring an edited row withdraws it instead.
                await db.exec("UPDATE inventory_definitions SET status = 'retired' WHERE id = $1", [id(2)]);
                r = await callFeed(feed);
                assert.deepStrictEqual(r.json().withdrawn, [{ id: id(2), type: 'item' }], what);
                assert.deepStrictEqual(restoredOf(r).map((x) => x[0]), [id(10), id(1)], `${what}: withdrawal wins over the edit`);
            }

            // A row tracked before the hash existed has unknown words on Network, so it is resent below the page.
            await db.exec('UPDATE inventory_feed_publications SET served_words = NULL WHERE source_id = $1', [id(3)]);
            assert.deepStrictEqual(restoredOf(await callFeed(feed)).map((x) => x[0]), [id(10), id(3), id(1)], 'a row from before the hash is resent');

            // A write that fails rolls back: the 503 marks nothing, and the unconditional retry still carries the edit.
            await rename(id(4), 'Item 4 renamed');
            const exec = db.exec;
            db.exec = async function (sql, params) {
                if (typeof sql === 'string' && sql.includes('INSERT INTO inventory_feed_publications')) throw new Error('write failed for test');
                return exec.call(this, sql, params);
            };
            try {
                assert.strictEqual((await callFeed(feed)).status, 503);
            } finally {
                db.exec = exec;
            }
            const kept = await db.maybe('SELECT served_words FROM inventory_feed_publications WHERE source_id = $1', [id(4)]);
            assert.ok(kept.served_words, 'the failed read rolled back its mark');
            assert.deepStrictEqual(restoredOf(await callFeed(feed)).map((x) => x[0]), [id(10), id(4), id(3), id(1)], 'the retry resends the edit');
        });

        await check('a database failure answers 503 feed.unavailable, uncached and CORS-readable', async () => {
            const original = t.ctx.s.db.many;
            t.ctx.s.db.many = async () => { throw new Error('database unavailable for test'); };
            try {
                const r = await t.get('/api/v1/feed/public');
                assert.strictEqual(r.status, 503, r.text);
                assert.strictEqual(r.headers.get('access-control-allow-origin'), '*');
                assert.strictEqual(r.headers.get('cache-control'), 'no-store');
                assert.match(r.headers.get('content-type') || '', /application\/json/);
                assert.deepStrictEqual(r.json().code, 'feed.unavailable');
            } finally {
                t.ctx.s.db.many = original;
            }
            assert.strictEqual((await t.get('/api/v1/feed/public')).status, 200, 'restored after the failure');
        });
    } finally {
        await t.close();
    }
    done();
})();
