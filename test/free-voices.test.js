'use strict';
/**
 * Every voice our own server speaks is free for everybody (12-28, the owner: "i cant equip the original free espeak type
 * voices"): migration 0013, server/data/live-voices.json, store.equip by definition_id, and the voice picker on /me.
 *   - the seed marks the 38 server voices free and gives every voice Chat's name (UwUBot, ComradeBot), aliases kept;
 *   - a person never given Gary wears it: one instance (origin free), also with ten requests at once; taking it off keeps
 *     it; an achievement voice is refused; it is never listed in the store;
 *   - /me without JavaScript: the picker's groups, a plain form that comes back to #k-live-voice, the search, the
 *     JSON answer the picker's script asks for, the hats' form coming back to #k-live-hat;
 *   - the two voices that are one person's never appear for anybody else.
 */
const assert = require('assert');
const contracts = require('openvibe-contracts');
const { boot, check, done } = require('./helpers/boot');
const { CONTRACTS_KNOW_FREE } = require('../server/inventory/store');

const VOICES = require('../server/data/live-voices.json').voices;

(async () => {
    const t = await boot();
    const alice = t.network.addUser('alice');
    const bob = t.network.addUser('bob');
    const carol = t.network.addUser('carol');
    const LIVE = t.network.serviceToken('live', ['inventory.item.read', 'inventory.item.grant', 'inventory.store.list', 'inventory.item.list']);
    const api = (path, o = {}) => t.get(`/api/v1${path}`, o);
    const db = t.ctx.s.db;
    const def = async (alias) => (await t.ctx.inv.byAlias('service:live', alias));
    const wear = (who, body) => api('/me/equipped', { as: who, method: 'PUT', json: { kind: 'live.voice', slot: 'voice', ...body }, headers: { origin: t.base } });
    const instances = (who, defId) => db.many('SELECT * FROM inventory_instances WHERE owner_subject = $1 AND definition_id = $2', [who.subject, defId]);
    const form = (who, fields, headers = {}) => t.get('/me/equip', { as: who, method: 'POST', form: fields, headers: { origin: t.base, ...headers } });

    try {
        await check('the seed marks every voice our server speaks free, with the chat\'s names, and a second seed changes nothing', async () => {
            const free = Object.keys(VOICES).filter((a) => VOICES[a].free);
            assert.strictEqual(free.length, 38, 'the 32 espeak voices but the achievements, and the six voice_*');
            for (const a of ['gary', 'brenda', 'chadbot', 'demon', 'helium', 'scotsman', 'alien', 'russian', 'voice_deep']) assert.ok((await def(a)).free, `${a} is free`);
            for (const a of ['chatterbox', 'warlord', 'degenking', 'fisherman', 'vs_mine_dwarf_lord', 'coinlord', 'voice_vegas', 'voice_twofat', 'gc_wave_daddy', 'pl_ruth_gen']) assert.ok(!(await def(a)).free, `${a} is not free`);
            const names = { uwu: 'UwUBot', russian: 'ComradeBot', slowmo: 'SlowMoDave', coinlord: 'CoinLord', demon: 'DemonLord', helium: 'HeliumHuffer', alien: 'Zorp', voice_twofat: 'Bass Boss' };
            for (const [a, name] of Object.entries(names)) {
                const d = await def(a);
                assert.strictEqual(d.name, name, a);
                assert.deepStrictEqual(d.aliases, [a], `${a} keeps its alias`);
            }
            const again = await require('../server/inventory/seed').seed(t.ctx.inv, { log: { log() {} } });
            assert.strictEqual(again.voices, 0);
        });

        await check('the API speaks the contracts pinned today: free is said only once they know it', async () => {
            const gary = (await api(`/definitions/${(await def('gary')).id}`)).json().definition;
            assert.strictEqual('free' in gary, CONTRACTS_KNOW_FREE);
            assert.ok(contracts.validate('inventory.definition@1', gary).valid);
        });

        let gary;
        await check('a person never given Gary wears it: it becomes theirs (origin free) in the same step, by id or by its alias', async () => {
            gary = await def('gary');
            assert.strictEqual((await instances(alice, gary.id)).length, 0);
            const r = await wear(alice, { definition_id: gary.id });
            assert.strictEqual(r.status, 200, r.text);
            assert.strictEqual(r.json().slots['live.voice:voice'].definition_id, gary.id);
            const mine = await instances(alice, gary.id);
            assert.deepStrictEqual(mine.map((i) => [i.origin, i.state]), [['free', 'owned']]);
            const ledger = await db.many("SELECT action FROM inventory_ledger WHERE owner_subject = $1 AND instance_id = $2 ORDER BY id", [alice.subject, mine[0].id]);
            assert.deepStrictEqual(ledger.map((l) => l.action), ['free', 'equipped']);
            const brenda = await wear(alice, { definition_id: 'brenda' });
            assert.strictEqual(brenda.status, 200, brenda.text);
            assert.strictEqual(brenda.json().slots['live.voice:voice'].definition_id, (await def('brenda')).id);
            const items = (await api('/me/items', { as: alice })).json();
            for (const i of items.instances) assert.ok(contracts.validate('inventory.instance@1', i).valid, JSON.stringify(i));
            assert.ok(items.instances.every((i) => i.origin !== 'earned'), 'never counted as earned');
        });

        await check('ten requests at once make one instance', async () => {
            const all = await Promise.all(Array.from({ length: 10 }, () => wear(bob, { definition_id: gary.id })));
            assert.deepStrictEqual(all.map((r) => r.status), Array(10).fill(200), all.map((r) => r.text).join('\n'));
            assert.strictEqual((await instances(bob, gary.id)).length, 1);
            assert.strictEqual((await def('gary')).supply.issued, 2, 'counted once for each of its two owners');
        });

        await check('taking it off keeps it; wearing it again uses the same one', async () => {
            const off = await wear(bob, { instance_id: null });
            assert.strictEqual(off.status, 200);
            assert.deepStrictEqual(off.json().slots, {});
            assert.strictEqual((await instances(bob, gary.id)).length, 1);
            await wear(bob, { definition_id: gary.id });
            assert.strictEqual((await instances(bob, gary.id)).length, 1);
        });

        await check('an achievement voice, a cloud voice and a wrong body are refused', async () => {
            for (const a of ['chatterbox', 'gc_wave_daddy']) {
                const r = await wear(carol, { definition_id: (await def(a)).id });
                assert.strictEqual(r.status, 409, a);
                assert.strictEqual(r.json().code, 'inventory.not_owned');
                assert.strictEqual((await instances(carol, (await def(a)).id)).length, 0);
            }
            assert.strictEqual((await wear(carol, { definition_id: gary.id, instance_id: null })).status, 422, 'both');
            assert.strictEqual((await wear(carol, {})).status, 422, 'neither');
            assert.strictEqual((await wear(carol, { definition_id: null })).status, 422, 'a null definition_id');
            const hat = await def('hat_basic_cap');
            assert.strictEqual((await wear(carol, { definition_id: hat.id })).status, 422, 'a hat is not a voice');
        });

        await check('a free item is never listed in the store', async () => {
            const r = await api(`/store/${gary.id}/list`, { bearer: LIVE, json: { prices: { vibes: 5 } } });
            assert.strictEqual(r.status, 422);
            assert.strictEqual(r.json().code, 'inventory.free_item');
        });

        await check('/me without JavaScript: the picker, its groups and a form for every voice one can wear', async () => {
            const r = await t.get('/me', { as: carol });
            assert.strictEqual(r.status, 200);
            const page = r.text;
            assert.match(page, /id="k-live-voice"/);
            assert.match(page, /Free for everybody/);
            assert.match(page, /To get/);
            assert.match(page, /No voice of my own/);
            for (const name of ['Gary', 'ChadBot', 'DemonLord', 'HeliumHuffer', 'McScreamy', 'Zorp', 'ComradeBot', 'UwUBot']) assert.ok(page.includes(`data-name="${name}"`), name);
            assert.ok(page.includes(`name="definition_id" value="${gary.id}"`), 'Gary has its wear form');
            const chatterbox = await def('chatterbox');
            const tile = page.slice(page.indexOf(`data-def="${chatterbox.id}"`), page.indexOf('</li>', page.indexOf(`data-def="${chatterbox.id}"`)));
            assert.match(tile, /is-locked|Earned with an achievement/);
            assert.ok(!tile.includes('<form'), 'no wear button on a voice to get');
            assert.ok(page.includes('data-sample="gary"'), 'a play button, shown once Chat has the sample');
            assert.match(page, /voice-picker\.js/);
            assert.match(r.headers.get('content-security-policy'), /media-src 'self' https:\/\/openvibe\.chat/);
        });

        await check('the plain form wears a free voice and comes back to the voice part, saying so there', async () => {
            const helium = await def('helium');
            const r = await form(carol, { kind: 'live.voice', slot: 'voice', definition_id: helium.id });
            assert.strictEqual(r.status, 303);
            assert.strictEqual(r.headers.get('location'), '/me?done=equipped&at=k-live-voice#k-live-voice');
            const page = (await t.get('/me?done=equipped&at=k-live-voice', { as: carol })).text;
            const voice = page.slice(page.indexOf('id="k-live-voice"'));
            assert.match(voice.slice(0, voice.indexOf('vg-free')), /Equipped\./, 'the notice is in the voice part');
            assert.match(page, /data-now-name>HeliumHuffer</);
            const off = await form(carol, { kind: 'live.voice', slot: 'voice', instance_id: '' });
            assert.strictEqual(off.headers.get('location'), '/me?done=cleared&at=k-live-voice#k-live-voice');
            assert.match((await t.get('/me', { as: carol })).text, /data-now-name>No voice of my own</);
        });

        await check('the picker\'s script gets JSON and no reload', async () => {
            const zorp = await def('alien');
            const ok = await form(carol, { kind: 'live.voice', slot: 'voice', definition_id: zorp.id }, { accept: 'application/json' });
            assert.strictEqual(ok.status, 200);
            assert.deepStrictEqual(ok.json(), { ok: true, worn: zorp.id });
            const no = await form(carol, { kind: 'live.voice', slot: 'voice', definition_id: (await def('warlord')).id }, { accept: 'application/json' });
            assert.strictEqual(no.status, 409);
            assert.strictEqual(no.json().ok, false);
        });

        await check('the search works without JavaScript', async () => {
            const page = (await t.get('/me?voice=french', { as: carol })).text;
            const at = (name) => { const i = page.indexOf(`data-name="${name}"`); return page.slice(i, page.indexOf('>', i)); };
            assert.ok(!/ hidden/.test(at('LeBaguette')), 'LeBaguette matches French');
            assert.match(at('Gary'), / hidden/);
        });

        await check('the two voices that are one person\'s never appear for anybody else, and do for that person', async () => {
            const vegas = await def('voice_vegas');
            const twofat = await def('voice_twofat');
            for (const who of [alice, bob, carol]) {
                const page = (await t.get('/me', { as: who })).text;
                assert.ok(!page.includes(vegas.id) && !page.includes(twofat.id), 'not listed');
            }
            const g = await api('/grants', { bearer: LIVE, json: { definition_id: vegas.id, subject: alice.subject, idempotency_key: 'vegas-0000-0001' } });
            assert.strictEqual(g.status, 201, g.text);
            const page = (await t.get('/me', { as: alice })).text;
            const yours = page.slice(page.indexOf('id="vg-yours"'));
            assert.ok(yours.includes(`value="${vegas.id}"`), 'in Yours, to wear');
            assert.ok(!(await t.get('/me', { as: bob })).text.includes(vegas.id));
        });

        await check('the other kinds come back to their own part after a press too', async () => {
            const cap = await def('hat_basic_cap');
            const g = await api('/grants', { bearer: LIVE, json: { definition_id: cap.id, subject: bob.subject, idempotency_key: 'cap-00000-0001' } });
            const r = await form(bob, { kind: 'live.hat', slot: 'hat', instance_id: g.json().instance.id });
            assert.strictEqual(r.headers.get('location'), '/me?done=equipped&at=k-live-hat#k-live-hat');
            const page = (await t.get('/me?done=equipped&at=k-live-hat', { as: bob })).text;
            const hats = page.slice(page.indexOf('id="k-live-hat"'));
            assert.match(hats.slice(0, 600), /Equipped\./);
        });

        await check('the item page of a free voice says how to get it', async () => {
            const page = (await t.get(`/items/${gary.id}`)).text;
            assert.match(page, /free for everybody/);
        });
    } finally {
        await t.close();
    }
    done();
})();
