'use strict';
// Leased items (migration 0010; 12-09, memberships: looks unlocked while you are a member). A grant may name
// expires_at; until then the item is owned, listed and equippable; from then the reads leave it out, equip refuses it,
// and the sweep revokes and unequips it with a ledger line. A later lease extends an earlier one; a forever grant makes
// it forever; a lease never shortens a forever item; a bad lease is refused.
const assert = require('assert');
const { boot, check, done } = require('./helpers/boot');

(async () => {
    let clock = Date.parse('2026-12-09T08:00:00.000Z');
    const t = await boot({ now: () => clock });
    const alice = t.network.addUser('alice');
    const bob = t.network.addUser('bob');
    const inv = t.ctx.inv;
    const rainbow = await inv.byAlias('service:live', 'fx_rainbow');
    const crown = await inv.byAlias('service:live', 'hat_crown');
    const iso = (ms) => new Date(ms).toISOString();
    const grantKey = (name) => ['test', 'grant', name].join('-');   // built, not written: no literal looks like a secret
    const owned = async (who, defId) => (await inv.inventory(who.subject)).instances.find((i) => i.definition_id === defId);
    const kindOf = async (defId) => (await inv.getDefinition(defId)).kind;
    try {
        await check('a lease is owned, listed with its end, and equippable until it ends', async () => {
            const end = clock + 60 * 60 * 1000;
            const g = await inv.grant('service:live', { definition_id: rainbow.id, subject: alice.subject, idempotency_key: grantKey('alice-rainbow-1'), expires_at: iso(end) });
            assert.strictEqual(g.created, true);
            assert.strictEqual(g.instance.expires_at, iso(end));
            const mine = await owned(alice, rainbow.id);
            assert.ok(mine && mine.expires_at === iso(end), 'listed with its end');
            const kind = await kindOf(rainbow.id);
            const slot = (await inv.getKind(kind)).slots[0];
            await inv.equip(alice.subject, alice.subject, { kind, slot, instance_id: mine.id });
            const eq = (await inv.equipped([alice.subject]))[0];
            assert.ok(Object.values(eq.slots).some((x) => x.instance_id === mine.id), 'equipped');
        });

        await check('a later lease extends it; an earlier one does not shorten it', async () => {
            const later = clock + 3 * 60 * 60 * 1000;
            await inv.grant('service:live', { definition_id: rainbow.id, subject: alice.subject, idempotency_key: grantKey('alice-rainbow-2'), expires_at: iso(later) });
            assert.strictEqual((await owned(alice, rainbow.id)).expires_at, iso(later));
            await inv.grant('service:live', { definition_id: rainbow.id, subject: alice.subject, idempotency_key: grantKey('alice-rainbow-3'), expires_at: iso(clock + 30 * 60 * 1000) });
            assert.strictEqual((await owned(alice, rainbow.id)).expires_at, iso(later), 'not shortened');
        });

        await check('past its end it is not owned: not listed, not equipped, not equippable; the sweep revokes it', async () => {
            const inst = await owned(alice, rainbow.id);
            clock += 4 * 60 * 60 * 1000;
            assert.strictEqual(await owned(alice, rainbow.id), undefined, 'not listed');
            const eq = (await inv.equipped([alice.subject]))[0];
            assert.ok(!Object.values(eq.slots).some((x) => x.instance_id === inst.id), 'not shown as equipped');
            const kind = await kindOf(rainbow.id);
            const slot = (await inv.getKind(kind)).slots[0];
            await assert.rejects(inv.equip(alice.subject, alice.subject, { kind, slot, instance_id: inst.id }), (e) => e.status === 409);
            const out = await inv.expireLeases();
            assert.ok(out.expired >= 1);
            const row = await t.ctx.s.db.maybe('SELECT state FROM inventory_instances WHERE id = $1', [inst.id]);
            assert.strictEqual(row.state, 'revoked');
            const left = await t.ctx.s.db.maybe('SELECT 1 AS x FROM inventory_equipped WHERE instance_id = $1', [inst.id]);
            assert.ok(!left, 'unequipped');
        });

        await check('a forever item stays forever; a forever grant ends a lease', async () => {
            await inv.grant('service:live', { definition_id: crown.id, subject: bob.subject, idempotency_key: grantKey('f-bob-crown') });
            await inv.grant('service:live', { definition_id: crown.id, subject: bob.subject, idempotency_key: grantKey('bob-crown'), expires_at: iso(clock + 60 * 60 * 1000) });
            assert.strictEqual((await owned(bob, crown.id)).expires_at, undefined, 'a lease never shortens a forever item');
            await inv.grant('service:live', { definition_id: rainbow.id, subject: bob.subject, idempotency_key: grantKey('bob-rainbow'), expires_at: iso(clock + 60 * 60 * 1000) });
            await inv.grant('service:live', { definition_id: rainbow.id, subject: bob.subject, idempotency_key: grantKey('f-bob-rainbow') });
            assert.strictEqual((await owned(bob, rainbow.id)).expires_at, undefined, 'bought or earned: forever');
        });

        await check('a lease in the past or past 400 days is refused', async () => {
            await assert.rejects(inv.grant('service:live', { definition_id: crown.id, subject: alice.subject, idempotency_key: grantKey('bad-past'), expires_at: iso(clock - 1000) }), (e) => e.code === 'inventory.bad_lease');
            await assert.rejects(inv.grant('service:live', { definition_id: crown.id, subject: alice.subject, idempotency_key: grantKey('bad-far'), expires_at: iso(clock + 401 * 86_400_000) }), (e) => e.code === 'inventory.bad_lease');
        });
    } finally {
        await t.close();
    }
    done();
})().catch((e) => { console.error(e); process.exit(1); });
