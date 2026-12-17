'use strict';
const assert = require('assert');
const { boot, check, done } = require('./helpers/boot');
(async () => {
    const t = await boot();
    try {
        await check('signed-out Workshop buttons name the sign-in gate', async () => {
            const r = await t.get('/workshop');
            assert.strictEqual(r.status, 200, r.text);
            assert.ok(r.text.includes('Sign in to make a badge'));
            assert.ok(r.text.includes('Sign in to see your badges'));
        });
    } finally { await t.close(); }
    done();
})();
