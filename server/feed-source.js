'use strict';

/**
 * Inventory's public site feed (plan 10c, feed coverage v2): the newest published item definitions as feed.item@1
 * cards through openvibe-shared/feed-source, served at GET /api/v1/feed/public for OpenVibe.Network's site-feeds
 * reader. Only public definition fields are read: no instances, ownership, equipped sets, ledger, grants, subjects,
 * credit names, issuers or attributes leave this module. The page link is the site's canonical public item URL
 * (server/urls.js, so the openvibe.my/inventory base path survives).
 */
const { DEF_RE } = require('./inventory/store');
const { urls } = require('./urls');

const RARITY_LABEL = { common: 'Common', uncommon: 'Uncommon', rare: 'Rare', epic: 'Epic', legendary: 'Legendary' };
const TITLE_MAX = 200;
const TEXT_MAX = 500;
// Show at most 100 cards; scan a bounded window so malformed published rows cannot crowd out the requested newest items.
const SCAN_CAP = 400;

const SELECT = `SELECT d.id, d.name, d.description, d.rarity, d.published_at, k.name AS kind_name
    FROM inventory_definitions d JOIN inventory_kinds k ON k.id = d.kind
    WHERE d.status = 'published' AND d.published_at IS NOT NULL AND d.published_at <> ''
    ORDER BY d.published_at DESC, d.id DESC LIMIT $1`;

const CONTROL = /[\u0000-\u001f\u007f-\u009f\u200b-\u200f\u202a-\u202e\u2060-\u206f\ufeff]+/g;

/** Plain one-line text: HTML blocks and tags, control and bidi characters out, whitespace collapsed, length bounded. */
function cleanText(value, max) {
    let s = String(value == null ? '' : value);
    s = s.replace(/<!--[\s\S]*?-->/g, ' ');
    s = s.replace(/<(script|style)\b[^>]*>[\s\S]*?<\/\1\s*>/gi, ' ');
    s = s.replace(/<[^>]*>/g, ' ');
    s = s.replace(/[<>]/g, '');
    s = s.replace(CONTROL, ' ').replace(/\s+/g, ' ').trim();
    return s.slice(0, max).trim();
}

/** One published definition row → a public feed card, or null if it is malformed. */
function feedItemOf(row, { url }) {
    if (!row || typeof row !== 'object' || !DEF_RE.test(String(row.id || ''))) return null;
    const at = Date.parse(String(row.published_at || ''));
    if (!Number.isFinite(at)) return null;
    const title = cleanText(row.name, TITLE_MAX);
    if (!title) return null;
    const rarity = RARITY_LABEL[row.rarity] || cleanText(row.rarity, 24);
    const kindName = cleanText(row.kind_name, 60);
    const lead = [rarity, kindName].filter(Boolean).join(' ');
    const description = cleanText(row.description, TEXT_MAX - 80);
    const text = cleanText(description ? `${lead ? `${lead}: ` : ''}${description}` : (lead || 'Item on OpenVibe.Inventory'), TEXT_MAX);
    if (!text) return null;
    return {
        item: {
            id: String(row.id), type: 'item', kind: 'update', title, text,
            url: url.absolute(`/items/${row.id}`), at: new Date(at).toISOString(),
        },
        at,
    };
}

/** openvibe-shared/feed-source options for Inventory: canonical origin and the newest published public definitions. */
function createInventoryFeed({ config, db } = {}) {
    if (!db || typeof db.many !== 'function') throw new TypeError('createInventoryFeed: db.many is required');
    const url = urls(config);
    async function list({ limit } = {}) {
        const asked = Number.parseInt(String(limit == null ? 50 : limit), 10);
        const n = Number.isFinite(asked) ? Math.min(100, Math.max(1, asked)) : 50;
        const rows = await db.many(SELECT, [Math.min(SCAN_CAP, n * 4)]);
        const found = [];
        for (const row of Array.isArray(rows) ? rows : []) {
            const entry = feedItemOf(row, { url });
            if (entry) found.push(entry);
        }
        found.sort((a, b) => b.at - a.at || (a.item.id < b.item.id ? 1 : a.item.id > b.item.id ? -1 : 0));
        return found.slice(0, n).map((entry) => entry.item);
    }
    return { site: 'inventory', siteName: 'Inventory', origin: url.origin, list };
}

module.exports = { createInventoryFeed, feedItemOf, cleanText };
