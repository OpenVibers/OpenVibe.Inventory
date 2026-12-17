'use strict';
// The phone app bar lights the page you are on (12-13, Codex's note #712): the shared bar lights the first tab whose
// address starts the page's, so on openvibe.my "Yours" (/inventory) stayed lit on the Workshop and Every item. lightOne
// tells the bar outright: the most specific match, the hub's tab only on its exact address. And each item's About is
// its own 44 px place to tap (note #714).
//   node test/appbar-current.test.js
const assert = require('assert');
const fs = require('fs');
const path = require('path');
const { lightOne } = require('../server/render/layout');

const absolute = (p) => `https://openvibe.my${p}`;
const bar = [
    { label: 'My', href: 'https://openvibe.my/' },
    { label: 'Yours', href: '/inventory' },
    { label: 'Items', href: '/inventory/items' },
    { label: 'Workshop', href: '/inventory/workshop' },
];
const lit = (p) => lightOne(bar, p, absolute).filter((l) => l.active).map((l) => l.label);
assert.deepStrictEqual(lit('/inventory/workshop'), ['Workshop'], 'the Workshop, not Yours');
assert.deepStrictEqual(lit('/inventory/workshop/new?x=1'), ['Workshop'], 'a page inside it too');
assert.deepStrictEqual(lit('/inventory/items'), ['Items']);
assert.deepStrictEqual(lit('/inventory/all'), ['Items'], 'the catalog address /inventory/all lights Items (note #1240)');
assert.deepStrictEqual(lit('/inventory'), ['Yours']);
assert.deepStrictEqual(lit('/inventory/'), ['Yours']);
assert.deepStrictEqual(lit('/inventory/i/crown'), ['Yours'], 'an item page belongs to the section home');
assert.deepStrictEqual(lit('/'), ['My'], 'the hub only on its own address');
assert.deepStrictEqual(lit('/elsewhere'), [], 'nothing lit off the bar');
assert.ok(lightOne(bar, '/inventory', absolute).every((l) => typeof l.active === 'boolean'), 'every tab says, so the bar never guesses');

const css = fs.readFileSync(path.join(__dirname, '..', 'public', 'css', 'app.css'), 'utf8');
assert.ok(/\.inv-tile-info::after \{ content: ''; position: absolute; inset: -12px; border-radius: 50%; \}/.test(css), 'About has a 44 px place to tap (12 px outside the inside of its 1 px border)');
console.log('appbar-current: one tab lit, the most specific; About is a 44 px target');
