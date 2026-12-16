'use strict';
// A one-of-a-kind item is not "Unlimited supply" (12-16, Codex's UI note #1252: 2fat Boombox said "One of a kind" and
// 1 owned beside "Unlimited supply"). An uncapped item whose description says one of a kind (granted by hand, never
// sold or earned) reads "Granted by hand, never sold"; a capped item keeps "N of M left", another uncapped one
// "Unlimited supply".
const assert = require('assert');
const fs = require('fs');
const path = require('path');
const src = fs.readFileSync(path.join(__dirname, '..', 'server', 'http', 'pages.js'), 'utf8');
assert.ok(src.includes("d.supply.cap == null && /\\bone of a kind\\b/i.test(d.description || '')"), 'one of a kind is read from the item');
assert.ok(src.includes('html`<b>Granted</b> by hand, never sold`'));
assert.ok(src.includes("${d.supply.cap == null ? 'Unlimited' : `${d.supply.cap - d.supply.issued} of ${d.supply.cap}`}"), 'other items as before');
const defs = require('../server/data/live-definitions.json').definitions;
assert.ok(defs.filter((d) => /\bone of a kind\b/i.test(d.description || '')).length >= 1, 'Live\'s one-of-a-kind items say so');
console.log('one-of-a-kind-supply: granted by hand, never "Unlimited supply"');
