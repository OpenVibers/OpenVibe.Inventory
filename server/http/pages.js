'use strict';

/**
 * Pages (ADR-054). Every page works without JavaScript and is server-rendered through openvibe-shared/shell.
 *
 *   /                 what the inventory is, its kinds, a few items, how items arrive
 *   /items            every published item, by kind (?kind=), with its rarity
 *   /items/:id        one item: what it is, where it shows, who issues it, how many exist
 *   /me               the signed-in person's items; equip or take off with plain forms (POST /me/equip)
 *   /u/:subject       a person's public inventory and what they wear
 *   /updates          the update log
 *
 * Nothing here sells, buys, trades or converts an item (ADR-054 §5).
 */
const ovServe = require('openvibe-shared/serve');
const frame = require('openvibe-shared/frame');
const showcase = require('openvibe-shared/showcase');
const cache = require('openvibe-shared/cache-policy');
const express = require('express');
const { urls } = require('../urls');
const { asyncRouter } = require('./router');
const { createDiscoveryRoutes, homeJsonLd } = require('./discovery');
const { UPDATES_DESCRIPTION } = require('../home-summary');
const { sameOrigin } = require('./principal');
const { html, raw } = require('../render/html');
const { send } = require('../render/layout');
const { InventoryError, SUBJECT_RE, RARITY } = require('../inventory/store');

const SITE_NAME = 'OpenVibe.Inventory';
const TAGLINE = 'Your items, on every OpenVibe site.';
const RARITY_LABEL = { common: 'Common', uncommon: 'Uncommon', rare: 'Rare', epic: 'Epic', legendary: 'Legendary' };
const SURFACE_LABEL = { chat: 'chat', overlay: 'stream overlays', profile: 'your profile' };
// The ring icon each kind's card shows on the home page (openvibe-shared ov-icons); another kind gets the generic one.
const KIND_ICON = { 'live.name_effect': 'ov:text', 'live.particle': 'ov:theme', 'live.hat': 'ov:account', 'live.voice': 'ov:audio', 'live.chat_tag': 'ov:chat' };
const surfaceLabel = (s) => SURFACE_LABEL[s] || (s.startsWith('game:') ? `the game ${s.slice(5)}` : s);
const plural = (n, one, many) => `${n} ${n === 1 ? one : many}`;

// What earns an item on another service (server/data/live-grantors.json `earn`, by Live's alias): the achievement a
// game names, shown on the item's page.
const EARN = (() => { try { return require('../data/live-grantors.json').earn || {}; } catch { return {}; } })();
function earnEntry(d) {
    for (const a of (d.aliases || [])) { const alias = typeof a === 'string' ? a : a && (a.alias || a.value); if (alias && EARN[alias]) return EARN[alias]; }
    return null;
}
function earnHow(d) { const e = earnEntry(d); return e ? e.how : null; }

/** The item's picture: its emoji, or a Media image, in a square tile tinted by rarity. */
function art(d, { size = 'md' } = {}) {
    const a = d.art || {};
    if (a.media_id) return html`<span class="inv-art inv-art-${size} r-${d.rarity}"><img src="https://openvibe.media/o/${a.media_id}?w=${size === 'xl' ? 512 : size === 'sm' ? 64 : 128}&fmt=webp" alt="" loading="lazy" width="64" height="64"></span>`;
    return html`<span class="inv-art inv-art-${size} r-${d.rarity}" aria-hidden="true">${a.emoji || '◆'}</span>`;
}
const rarityBadge = (r) => html`<span class="inv-rarity r-${r}">${RARITY_LABEL[r] || r}</span>`;

function renderCard(d, { url, href = url(`/items/${d.id}`), extra = '', owned = null, worn = false } = {}) {
    return html`<li class="inv-card r-${d.rarity}${worn ? ' is-worn' : ''}">
  <a class="inv-card-link" href="${href}">${art(d)}<span class="inv-card-body"><span class="inv-card-name">${d.name}</span>${rarityBadge(d.rarity)}</span></a>
  ${d.description ? html`<p class="inv-card-desc">${d.description}</p>` : ''}${owned ? html`<p class="inv-card-meta">${owned}</p>` : ''}${extra}
</li>`;
}

/**
 * An item as a compact tile (the catalog and your inventory on a phone: three to a row, not one card a screen):
 * its picture on its rarity's glow, its name, its rarity in a word. A link to the item, or (in your inventory) the
 * wear / take-off button itself, with a small link to the item beside it.
 */
function tile(d, { href = `/items/${d.id}`, form = null, worn = false, note = '' } = {}) {
    const label = html`${art(d)}<span class="inv-tile-name">${d.name}</span><span class="inv-tile-sub"><span class="inv-tile-rar">${RARITY_LABEL[d.rarity] || d.rarity}</span></span>${note ? html`<span class="inv-tile-n">${note}</span>` : ''}`;
    if (!form) return html`<li class="inv-tile r-${d.rarity}"><a class="inv-tile-main" href="${href}">${label}</a></li>`;
    return html`<li class="inv-tile r-${d.rarity}${worn ? ' is-worn' : ''}">${form(label)}<a class="inv-tile-info" href="${href}" aria-label="About ${d.name}" title="About ${d.name}">i</a></li>`;
}
/** A long list of tiles: the first `first` shown, the rest behind a counted fold ("More voice items (78)") when more than six would be behind it. */
function tiles(list, render, { first = 12, more = 'More' } = {}) {
    // A fold that would hide only a few is no fold: show them all.
    const cut = list.length - first > 6 ? first : list.length;
    const head = list.slice(0, cut), rest = list.slice(cut);
    return html`<ul class="inv-tiles">${head.map(render)}</ul>${rest.length ? html`<details class="inv-more"><summary>${more} <span class="muted">(${rest.length})</span></summary><ul class="inv-tiles">${rest.map(render)}</ul></details>` : ''}`;
}

/** An item page's meta description (≤ 160 characters): its name, rarity and kind, its own words, how many own it, how it is got. */
function itemDescription(d, k) {
    const what = `${d.name}, a ${RARITY_LABEL[d.rarity].toLowerCase()} ${k.name.toLowerCase()} on OpenVibe`;
    const words = d.description ? ` "${String(d.description).replace(/\s+/g, ' ').trim().replace(/[.!?]+$/, '')}".` : '.';
    const owned = Number(d.supply && d.supply.issued) || 0;
    const supply = d.supply && d.supply.cap != null ? ` ${owned} of ${d.supply.cap} given.` : ` Owned by ${owned} ${owned === 1 ? 'person' : 'people'}.`;
    const grantors = d.grantors || [];
    const how = d.status !== 'published' ? ' No longer given.'
        : grantors.includes('service:quest') ? ' Earned on OpenVibe.Quest.'
        : grantors.includes('service:games') ? ' Earned on OpenVibe.Games.'
        : ' Given by its issuer, never sold.';
    const text = `${what}${words}${supply}${how}`;
    return text.length <= 160 ? text : `${text.slice(0, 159).replace(/\s+\S*$/, '')}…`;
}

function createPageRoutes(ctx) {
    const { config, inv } = ctx;
    const r = asyncRouter();
    const url = urls(config).path;
    const card = (d, options = {}) => renderCard(d, { ...options, url });
    const PUBLIC_CACHE = cache.htmlHeaders({ maxAge: 300 });
    const page = (req, res, o, status = 200) => send(res, status, { viewer: req.viewer, config, path: req.originalUrl, ssoHint: req.cookies?.ov_sso_hint, ...o });
    const signedIn = (req) => (req.viewer && req.viewer.kind === 'user' && SUBJECT_RE.test(String(req.viewer.subject || '')) ? req.viewer.subject : null);
    const notFound = (req, res, what) => page(req, res, { title: 'Not found', body: html`<h1>Not found</h1><p>${what} <a href="${url(`/items`)}">Browse every item</a>.</p>` }, 404);

    async function catalog() {
        const [kinds, defs] = await Promise.all([inv.listKinds(), inv.listDefinitions({ limit: 500 })]);
        const byKind = new Map(kinds.map((k) => [k.id, []]));
        for (const d of defs) if (byKind.has(d.kind)) byKind.get(d.kind).push(d);
        const order = (a, b) => RARITY.indexOf(b.rarity) - RARITY.indexOf(a.rarity) || a.name.localeCompare(b.name);
        for (const list of byKind.values()) list.sort(order);
        return { kinds, defs, byKind };
    }

    // ── Home ─────────────────────────────────────────────────
    async function homePage({ signed = false } = {}) {
        const { kinds, defs, byKind } = await catalog();
        const featured = [...defs].sort((a, b) => RARITY.indexOf(b.rarity) - RARITY.indexOf(a.rarity) || a.name.localeCompare(b.name)).slice(0, 6);
        const me = signed;
        const hero = showcase.hero({
            eyebrow: `${SITE_NAME} · part of OpenVibe`,
            title: 'Your items,',
            accent: 'on every OpenVibe site.',
            lede: 'One inventory for your whole OpenVibe account: name effects, particles, hats, voices and more. Earn them across the network, wear them in chat, on stream overlays and on your profile.',
            actions: me
                ? [{ label: 'Your inventory', href: url('/me'), primary: true }, { label: 'Browse every item', href: url('/items') }]
                : [{ label: 'Browse every item', href: url('/items'), primary: true }, { label: 'Sign in to see yours', href: url('/auth/login?next=%2Fme') }],
            note: 'Items are earned or given, never sold here. Open source (AGPL-3.0).',
            aside: { html: html`<div class="inv-hero-panel" aria-label="A few of the rarest items"><p class="inv-hero-title">From the collection</p><ul class="inv-hero-grid">${featured.map((d) => html`<li><a href="${url(`/items/${d.id}`)}" title="${d.name} · ${RARITY_LABEL[d.rarity]}">${art(d, { size: 'lg' })}<span class="inv-hero-name">${d.name}</span></a></li>`)}</ul></div>`.toString() },
        });
        return {
            agent: true, index: true, cache: me ? null : PUBLIC_CACHE,
            jsonLd: homeJsonLd(config),
            styles: [showcase.STYLESHEET],
            body: html`${raw(hero)}
${raw(showcase.features({
                title: 'What you can collect',
                // The count is of the kinds shown: an empty kind (no issuer has defined anything in it yet) is neither a card
                // nor counted, so "in 4 kinds" sits over four cards.
                lede: `${plural(kinds.filter((k) => (byKind.get(k.id) || []).length).reduce((n, k) => n + (byKind.get(k.id) || []).length, 0), 'item', 'items')} in ${plural(kinds.filter((k) => (byKind.get(k.id) || []).length).length, 'kind', 'kinds')} today. Each kind knows where it shows, so a new kind is all it takes for a new site or game to join.`,
                // Kinds that have items, the biggest first; an empty kind waits until an issuer defines something in it.
                items: kinds.filter((k) => (byKind.get(k.id) || []).length).sort((a, b) => byKind.get(b.id).length - byKind.get(a.id).length).map((k) => ({ icon: KIND_ICON[k.id] || 'ov:ov', title: `${k.name} · ${(byKind.get(k.id) || []).length}`, text: `${k.description || ''} Shows in ${k.surfaces.map((s) => surfaceLabel(s.surface)).join(', ')}.`, href: url(`/items?kind=${encodeURIComponent(k.id)}`) })),
            }))}
${raw(showcase.steps({
                title: 'How items reach you',
                items: [
                    { title: 'Earn or receive them', text: 'Sites, games and quests across the network give items for what you do. Each one can only give its own items.' },
                    { title: 'Keep them in one place', text: 'Everything you own is here, with where it came from and when.' },
                    { title: 'Wear them everywhere', text: 'Equip one item per slot. Every site that shows that kind shows what you chose.' },
                    { title: 'Never for sale', text: 'Nothing here is bought, sold, traded or turned into money. Rarity is shown as it is.' },
                    { title: 'Or make one', text: 'In the Workshop you make a badge, staff review it, and you give it to the people you choose.', href: url('/workshop') },
                ],
            }))}
${raw(urls(config).html(showcase.network({ service: 'inventory' })))}
${raw(showcase.cta({ title: me ? 'See what you have' : 'Already earned something?', text: me ? 'Your items and what you are wearing, on one page.' : 'Sign in with your OpenVibe account to see your inventory and choose what to wear.', actions: me ? [{ label: 'Your inventory', href: url('/me') }] : [{ label: 'Sign in with OpenVibe', href: url('/auth/login?next=%2Fme') }, { label: 'The API', href: url('/api/v1/kinds') }] }))}`,
        };
    }
    r.get('/', async (req, res, next) => {
        if (urls(config).prefix && signedIn(req)) return ownPage(req, res);
        return page(req, res, await homePage({ signed: !!signedIn(req) }));
    });

    // ── The catalog ──────────────────────────────────────────
    async function itemsPage(only = null, { signed = false } = {}) {
        const { kinds, defs, byKind } = await catalog();
        if (only && !byKind.has(only)) return null;
        // All: the kinds that have items; one kind: that kind, even while it is empty.
        const shown = kinds.filter((k) => (only ? k.id === only : (byKind.get(k.id) || []).length));
        return {
            agent: true, index: !only, cache: signed ? null : PUBLIC_CACHE,
            title: only ? `${shown[0].name} items` : 'Every item',
            description: `${plural(defs.length, 'item', 'items')} you can earn and wear across OpenVibe, with their rarity.`,
            body: html`<h1>${only ? `${shown[0].name} items` : 'Every item'}</h1>
<p class="lede">${only ? shown[0].description : `${plural(shown.reduce((n, k) => n + (byKind.get(k.id) || []).length, 0), 'item', 'items')} in ${plural(shown.length, 'kind', 'kinds')}. Rarity is shown as it is.`}</p>
<nav class="inv-tabs" aria-label="Kinds"><a href="${url(`/items`)}"${only ? '' : raw(' aria-current="page"')}>All <span class="muted">${defs.length}</span></a>${kinds.filter((k) => (byKind.get(k.id) || []).length || only === k.id).map((k) => html`<a href="${url(`/items?kind=${encodeURIComponent(k.id)}`)}"${only === k.id ? raw(' aria-current="page"') : ''}>${k.name} <span class="muted">${(byKind.get(k.id) || []).length}</span></a>`)}</nav>
${shown.map((k) => html`<section class="inv-kind" aria-labelledby="k-${k.id.replace(/\W/g, '-')}">
  <h2 id="k-${k.id.replace(/\W/g, '-')}">${k.name} <span class="muted small">${plural((byKind.get(k.id) || []).length, 'item', 'items')} · shows in ${k.surfaces.map((s) => surfaceLabel(s.surface)).join(', ')}</span></h2>
  ${(byKind.get(k.id) || []).length ? tiles(byKind.get(k.id), (d) => tile(d), { first: only ? Infinity : 12, more: `More ${k.name.toLowerCase()} items` }) : html`<p class="muted">No ${k.name.toLowerCase()} items yet.</p>`}
</section>`)}`,
        };
    }
    r.get('/items', async (req, res) => {
        const only = req.query.kind ? String(req.query.kind) : null;
        const out = await itemsPage(only, { signed: !!signedIn(req) });
        if (!out) return notFound(req, res, 'There is no such kind of item.');
        page(req, res, out);
    });

    async function itemPage(id, { signed = false } = {}) {
        const d = await inv.getDefinition(id);
        if (!d || (d.status !== 'published' && d.status !== 'retired')) return null;
        const k = await inv.getKind(d.kind);
        const issuer = d.issuer.startsWith('service:') ? `OpenVibe.${d.issuer.slice(8).replace(/^./, (c) => c.toUpperCase())}` : d.credit && d.credit.name ? d.credit.name : 'a creator';
        return {
            agent: true, index: d.status === 'published', cache: signed ? null : PUBLIC_CACHE,
            title: `${d.name} · ${RARITY_LABEL[d.rarity]} ${k.name.toLowerCase()}`,
            // What the item is, how many people own it and how it is got; its flavor text alone ("Angelic") said none of that.
            description: itemDescription(d, k),
            body: html`<p class="crumbs"><a href="${url(`/items`)}">Every item</a> <i data-ov-icon="chevron" aria-hidden="true"></i> <a href="${url(`/items?kind=${encodeURIComponent(k.id)}`)}">${k.name}</a></p>
<div class="inv-detail r-${d.rarity}">
  ${art(d, { size: 'xl' })}
  <div>
    <h1>${d.name}</h1>
    <p>${rarityBadge(d.rarity)} <span class="muted">${k.name}</span>${d.status === 'retired' ? html` <span class="badge warn">No longer given</span>` : ''}</p>
    ${d.description ? html`<p class="lede">${d.description}</p>` : ''}
  </div>
</div>
<ul class="stats">
  <li><b>${d.supply.issued}</b> owned across OpenVibe</li>
  <li>${d.supply.cap == null && /\bone of a kind\b/i.test(d.description || '')
      // One of a kind, granted by hand: never "Unlimited supply" beside it (12-16, UI note #1252: 2fat Boombox).
      ? html`<b>Granted</b> by hand, never sold`
      : html`<b>${d.supply.cap == null ? 'Unlimited' : `${d.supply.cap - d.supply.issued} of ${d.supply.cap}`}</b> ${d.supply.cap == null ? 'supply' : 'left'}`}</li>
  <li><b>${k.slots.length ? 'Wearable' : 'Collectible'}</b> ${k.slots.length ? `in the ${k.slots.map((slot) => slot === 'name_effect' ? 'Name effect' : slot.replace(/_/g, ' ')).join(', ')} slot` : 'shown on your profile'}</li>
</ul>
${(d.grantors || []).includes('service:quest') && d.status === 'published' ? (() => {
    const e = earnEntry(d);
    return e && e.quest
        ? html`<h2>How to get it</h2><p>Earn it by completing <a href="https://openvibe.quest/quests/${e.quest}">${e.how}</a> on OpenVibe.Quest, given once to everyone who completes it.</p>`
        : html`<h2>How to get it</h2><p>Earn it on <a href="https://openvibe.quest/">OpenVibe.Quest</a>: it is the reward for one of the quests there, given once to everyone who completes it.</p>`;
})() : ''}
${(d.grantors || []).includes('service:games') && d.status === 'published' ? html`<h2>How to get it</h2>
<p>Earn it on <a href="https://openvibe.games/">OpenVibe.Games</a>${earnHow(d) ? html`: ${earnHow(d)}` : ''}. Every player signed in with their OpenVibe account gets it once, the first time.</p>` : ''}
<h2>Where it shows</h2>
<p>${k.surfaces.map((s) => surfaceLabel(s.surface)).join(', ').replace(/^./, (c) => c.toUpperCase())}.</p>
<h2>Who gives it</h2>
<p>${issuer}${(d.grantors || []).length ? ', and the services it names (see How to get it)' : ''}. ${(d.grantors || []).length ? 'Nobody else' : 'Only its issuer'} can give this item; it is never sold here.</p>
<p class="muted small">Item <code>${d.id}</code>${(d.aliases || []).length ? html` · also known as <code>${d.aliases.join(', ')}</code>` : ''} · <a href="${url(`/api/v1/definitions/${d.id}`)}">JSON</a></p>`,
        };
    }
    r.get('/items/:id', async (req, res) => {
        const out = await itemPage(req.params.id, { signed: !!signedIn(req) });
        if (!out) return notFound(req, res, 'There is no such item.');
        page(req, res, out);
    });

    // ── Your inventory ───────────────────────────────────────
    async function ownedView(subject, { own, cursor = null }) {
        const [list, eq, kinds, total] = await Promise.all([inv.holdings.page(subject, { own, cursor }), inv.equipped([subject]), inv.listKinds(), inv.holdings.count(subject, { own })]);
        const worn = new Set([...Object.values(eq[0] ? eq[0].slots : {}).map((x) => x.instance_id),
            ...list.holdings.filter((h) => h.equipped).map((h) => h.instance.id)]);
        const owned = list.holdings.map((h) => h.instance);
        const byKind = new Map(kinds.map((k) => [k.id, []]));
        for (const h of list.holdings) { const { instance: i, definition: d } = h; if (byKind.has(d.kind)) byKind.get(d.kind).push({ i, d, count: h.count }); }
        return { kinds, byKind, worn, owned, more: !!list.next_cursor, cursor: list.next_cursor, total: total.count };
    }

    async function ownPage(req, res) {
        const me = signedIn(req);
        if (!me) return res.redirect(303, '/auth/login?next=%2Fme');
        const { kinds, byKind, worn, owned, more, cursor, total } = await ownedView(me, { own: true, cursor: req.query.cursor || null });
        const done = req.query.done ? String(req.query.done) : null;
        const error = req.query.error ? String(req.query.error).slice(0, 200) : null;
        page(req, res, {
            title: 'Your inventory',
            body: html`<h1>Your inventory</h1>
<p class="lede">${total ? `${plural(total, 'item', 'items')}. What you wear shows in chat, on stream overlays and on your profile, on every OpenVibe site.` : 'Nothing yet. Items arrive as you take part across OpenVibe: streams, quests, games and events.'}</p>
${done ? html`<p class="notice ok" role="status">${done === 'equipped' ? 'Equipped. It shows everywhere that kind is shown.' : 'Taken off.'}</p>` : ''}
${error ? html`<p class="notice bad" role="alert">${error}</p>` : ''}
${owned.length ? html`<section class="inv-wearing" aria-labelledby="inv-wearing-h"><h2 id="inv-wearing-h" class="sr-only">What you wear</h2>
<ul class="inv-slots">${kinds.filter((k) => k.slots.length && byKind.get(k.id).length).map((k) => {
        const on = byKind.get(k.id).find(({ i }) => worn.has(i.id));
        return html`<li><a class="inv-slot${on ? '' : ' is-empty'}" href="#k-${k.id.replace(/\W/g, '-')}">${on ? art(on.d, { size: 'sm' }) : html`<span class="inv-art inv-art-sm inv-art-none" aria-hidden="true"></span>`}<span class="inv-slot-t"><small>${k.name}</small><b>${on ? on.d.name : 'Nothing worn'}</b></span></a></li>`;
    })}</ul></section>` : ''}
<p class="inv-links"><a href="${url(`/u/${me}`)}">Your public page</a> · <a href="${url(`/items`)}">Every item</a></p>
<div id="inventory-holdings" data-kind-names="${JSON.stringify(Object.fromEntries(kinds.map((k) => [k.id, k.name])))}">${kinds.filter((k) => byKind.get(k.id).length).map((k) => html`<section class="inv-kind" id="k-${k.id.replace(/\W/g, '-')}">
  <h2>${k.name} <span class="muted small">${k.slots.length ? 'tap one to wear it' : ''}</span></h2>
  ${tiles(byKind.get(k.id), ({ i, d, count }) => tile(d, {
        worn: worn.has(i.id),
        note: count > 1 ? `×${count}` : i.serial ? `#${i.serial}` : '',
        form: k.slots.length ? (label) => html`<form method="post" action="${url(`/me/equip`)}" class="inv-tile-form">
      <input type="hidden" name="kind" value="${k.id}"><input type="hidden" name="slot" value="${k.slots[0]}"><input type="hidden" name="instance_id" value="${worn.has(i.id) ? '' : i.id}">
      <button type="submit" class="inv-tile-main" aria-label="${worn.has(i.id) ? `Take off ${d.name}` : `Wear ${d.name}`}">${label}<span class="inv-tile-act">${worn.has(i.id) ? 'Wearing' : 'Wear'}</span></button></form>` : null,
    }), { first: 24, more: `More ${k.name.toLowerCase()} items` })}
</section>`)}</div>
${more ? html`<div id="inventory-next" data-endpoint="${url('/api/v1/me/holdings')}" data-cursor="${cursor}" data-own="true"><a href="${url(`/me?cursor=${encodeURIComponent(cursor)}`)}">Next items</a></div><script src="${url('/holdings.js')}" defer></script>` : ''}`,
        });
    }
    r.get('/me', ownPage);

    r.post('/me/equip', express.urlencoded({ extended: false, limit: '4kb' }), async (req, res) => {
        const me = signedIn(req);
        if (!me) return res.redirect(303, '/auth/login?next=%2Fme');
        if (!sameOrigin(req, config.baseUrl)) return res.status(403).type('text/plain').send('That form must come from this site.');
        const b = req.body || {};
        try {
            await inv.equip(me, `user:${me}`, { kind: String(b.kind || ''), slot: String(b.slot || ''), instance_id: b.instance_id ? String(b.instance_id) : null });
            return res.redirect(303, `/me?done=${b.instance_id ? 'equipped' : 'cleared'}`);
        } catch (err) {
            if (err instanceof InventoryError) return res.redirect(303, `/me?error=${encodeURIComponent(err.detail || err.code)}`);
            throw err;
        }
    });

    // ── A person's public page ───────────────────────────────
    r.get('/u/:subject', async (req, res) => {
        const subject = String(req.params.subject);
        if (!SUBJECT_RE.test(subject)) return notFound(req, res, 'There is no such person.');
        const { kinds, byKind, worn, owned, more, cursor, total } = await ownedView(subject, { own: false, cursor: req.query.cursor || null });
        const mine = signedIn(req) === subject;
        const wornItems = owned.filter((i) => worn.has(i.id));
        page(req, res, {
            index: false, cache: signedIn(req) ? null : PUBLIC_CACHE,
            title: mine ? 'Your public inventory' : 'An OpenVibe inventory',
            body: html`<h1>${mine ? 'Your public inventory' : 'An OpenVibe inventory'}</h1>
<p class="lede">${plural(total, 'item', 'items')}${wornItems.length ? `, ${wornItems.length} worn` : ''}.${mine ? ' This is what anyone sees.' : ''}</p>
<div id="inventory-holdings" data-kind-names="${JSON.stringify(Object.fromEntries(kinds.map((k) => [k.id, k.name])))}">${kinds.filter((k) => byKind.get(k.id).length).map((k) => html`<section class="inv-kind" data-kind="${k.id}"><h2>${k.name}</h2>
  <ul class="inv-grid">${byKind.get(k.id).map(({ i, d, count }) => card(d, { worn: worn.has(i.id), owned: count > 1 ? `×${count}` : null, extra: worn.has(i.id) ? html`<p class="inv-worn">Wearing</p>` : '' }))}</ul></section>`)}</div>
${!total ? html`<p class="muted">Nothing to show yet.</p>` : ''}
${more ? html`<div id="inventory-next" data-endpoint="${url(`/api/v1/people/${subject}/holdings`)}" data-cursor="${cursor}"><a href="${url(`/u/${subject}?cursor=${encodeURIComponent(cursor)}`)}">Next items</a></div><script src="${url('/holdings.js')}" defer></script>` : ''}`,
        });
    });

    // ── The update log ───────────────────────────────────────
    const updatesPage = () => ({
        agent: true, index: true, cache: PUBLIC_CACHE,
        title: `What shipped on ${SITE_NAME}`, description: UPDATES_DESCRIPTION,
        body: raw(urls(config).html(frame.updatesBody({ service: 'inventory', siteName: SITE_NAME })) + `<script src="${url(ovServe.url('shipped.js'))}" defer></script>`),
    });
    r.get('/updates', (req, res) => page(req, res, updatesPage()));

    // The public pages the agent layer's Markdown twins (server/agent-pages.js) render with the same builders.
    // /u/:subject is a person's page (noindex) and /me is their own: neither has a twin.
    r.publicViews = { home: homePage, items: itemsPage, item: itemPage, updates: updatesPage };

    // ── Discovery: robots.txt, sitemap.xml, llms.txt, llms-full.txt ──
    r.use(createDiscoveryRoutes(ctx));
    return r;
}

module.exports = { createPageRoutes };
