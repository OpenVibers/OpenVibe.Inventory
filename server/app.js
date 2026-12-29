'use strict';

/**
 * OpenVibe.Inventory — Express app factory; server/index.js listens, tests build their own instance with a temp database
 * and a mock Network.
 *
 *   /, /updates                                       the pages (http/pages.js)
 *   /api/v1/*                                         the API (http/api.js)
 *   /auth/*                                           Network SSO with PKCE (auth/sso.js)
 *   /api/health, /api/ready, /release.json, /metrics  (loopback only)
 *
 * The product fills this in: its routes in http/api.js, its pages in http/pages.js, its capabilities in
 * http/principal.js and its budgets in http/caller-limits.js. The plumbing here (helmet, SSO, legal pages,
 * static assets, the API mount, the 404 and the error handler) stays.
 */
const path = require('path');
const express = require('express');
const helmet = require('helmet');
const cookieParser = require('cookie-parser');
const rateLimit = require('express-rate-limit');
const contracts = require('openvibe-contracts');
const cache = require('openvibe-shared/cache-policy');

const configLib = require('./config');
const analytics = require('openvibe-sdk/analytics');
const { urls, legacyPage } = require('./urls');
const { openStore } = require('./db');
const { createKeyStore } = require('./auth/keys');
const { createSso } = require('./auth/sso');
const { createPrincipal } = require('./http/principal');
const { createApi } = require('./http/api');
const { createPageRoutes } = require('./http/pages');
const { createWorkshopRoutes } = require('./workshop/pages');
const { createWorkshopMedia } = require('./workshop/media');
const { createPeople } = require('./workshop/people');
const { createServiceReadiness } = require('./observability');
const { createCallerLimits } = require('./http/caller-limits');
const { createServiceOutbox } = require('openvibe-sdk/events');
const { createSearchIndex } = require('./search-index');
const { createIndexNow } = require('openvibe-shared/indexnow');
const { createNetworkSender } = require('openvibe-sdk/account-data');
const { createInventory } = require('./inventory/store');
const { seed } = require('./inventory/seed');
const accountDataLib = require('./inventory/account-data');
const { assetVersion, send } = require('./render/layout');
const { html } = require('./render/html');

const PUBLIC_DIR = path.join(__dirname, '..', 'public');
const VERSION = require('../package.json').version;
const { createHttpTelemetry } = require('openvibe-sdk/service');
const { createPgTelemetrySink } = require('openvibe-sdk/telemetry');

/**
 * opts: config, store, now (clock), fetchImpl (Network), log, limitsNow, callerLimits (false: count nobody,
 * tests only), valkey, eventsFetch (the outbox relay's fetch, tests), accountSend (a stand-in for Network's internal
 * routes, tests)
 */
async function createApp(opts = {}) {
    const config = opts.config || configLib.load();
    const log = opts.log || console;
    const fetchImpl = opts.fetchImpl || globalThis.fetch;
    const s = opts.store || await openStore(config, { now: opts.now, log });

    const keys = createKeyStore({ config, fetchImpl, log });
    const sso = createSso({ config, keys, fetchImpl, now: s.now, log });
    const principal = createPrincipal({ config, keys });
    // The inventory (ADR-054) and its events, written in the same transaction as each change.
    const outbox = createServiceOutbox({
        db: s.db, source: 'inventory', eventsUrl: config.events.url, networkInternalUrl: config.networkInternalUrl,
        clientId: config.oauth.clientId, clientSecret: config.oauth.clientSecret, intervalMs: config.events.intervalMs,
        now: s.now, fetch: opts.eventsFetch || fetchImpl, log,
    });
    const inv = createInventory({ s, outbox, log });
    await seed(inv, { log });
    // Item pages in OpenVibe.Search (./search-index.js) through the same outbox: the definition writes name what they
    // changed (watch), and a sweep runs on its own timer once server/index.js starts it.
    // IndexNow: off without INDEXNOW_KEY; a malformed key warns and stays off rather than stopping the site.
    const indexnow = opts.indexnow || (() => {
        const warn = (...a) => (log.warn || console.warn)(...a);
        try { return createIndexNow({ host: config.baseUrl, key: config.indexnow.key, fetch: fetchImpl, log: warn }); } catch (err) {
            warn(`[Inventory] ${err.message} — IndexNow is off until INDEXNOW_KEY is fixed`);
            return createIndexNow({ host: config.baseUrl, key: '', fetch: fetchImpl, log: warn });
        }
    })();
    const searchIndex = opts.searchIndex || createSearchIndex({ config, s, outbox, log, indexnow });
    searchIndex.watch(inv);
    // Account export and deletion (ADR-033): the table map, and the sender to Network's internal routes with this
    // service's own client-credentials token.
    const accountData = accountDataLib.create({ db: s.db, log });
    const accountSend = opts.accountSend || (config.oauth.clientSecret
        ? createNetworkSender({ networkInternalUrl: config.networkInternalUrl, clientId: config.oauth.clientId, clientSecret: config.oauth.clientSecret, fetch: fetchImpl })
        : async () => { throw new Error('OV_OAUTH_CLIENT_SECRET is not set: Inventory cannot answer account events'); });
    const ctx = { config, s, keys, sso, principal, log, outbox, inv, accountData, searchIndex };
    ctx.commerce = require('./inventory/commerce').createCommerce(ctx, { fetchImpl });
    // The Workshop (ADR-054 §6): images in this service's own Media tenant, recipients by @name through the Network.
    ctx.workshopMedia = opts.workshopMedia || createWorkshopMedia({ config, fetchImpl: opts.fetchImpl, log });
    ctx.people = opts.people || createPeople({ config, fetchImpl: opts.fetchImpl });

    const app = express();
    const url = urls(config);
    app.use((req, res, next) => {
        const scoped = url.prefix && (req.path === `${url.prefix}.md` || req.path === url.prefix || req.path.startsWith(`${url.prefix}/`));
        req.inventoryScoped = !!scoped;
        if (!scoped && url.prefix && config.redirectLegacyPages && ['GET', 'HEAD'].includes(req.method) && legacyPage(req.path)) {
            return res.redirect(301, url.absolute(req.url));
        }
        if (scoped) {
            req.url = req.url.slice(url.prefix.length) || '/';
            if (req.url.startsWith('.md')) req.url = '/index' + req.url;
            if (req.url.startsWith('?')) req.url = '/' + req.url;
            // The existing page handlers stay shared with the original, unprefixed deployment.
            req.url = req.url.replace(/^\/all(?=[?\/]|$)/, '/items')
                .replace(/^\/(itd_[0-9A-HJKMNP-TV-Z]{26})(?=[.?]|$)/, '/items/$1');
            if (/^\/(?:internal|metrics)(?:\/|$)/i.test(req.path)) return res.sendStatus(404);
        }
        const sendBody = res.send.bind(res);
        res.send = (body) => sendBody(typeof body === 'string' && String(res.get('Content-Type')).includes('text/html') ? url.html(body) : body);
        const redirect = res.redirect.bind(res);
        res.redirect = (status, target) => typeof status === 'string'
            ? redirect(url.path(status)) : redirect(status, url.path(target));
        next();
    });
    // Request analytics (openvibe-sdk analytics.forService), before every route: null and nothing mounted without
    // ANALYTICS_INGEST_URL or in a drill; null with one log line without the credentials or ANALYTICS_VISITOR_KEY.
    ctx.traffic = analytics.forService({
        service: 'OpenVibe.Inventory', baseUrl: config.baseUrl, networkUrl: config.networkInternalUrl,
        clientId: config.oauth.clientId, clientSecret: config.oauth.clientSecret, mounts: ['/auth', '/api/v1'],
        drill: config.drill, log, fetch: fetchImpl,
    });
    if (ctx.traffic) app.use(ctx.traffic);
    // GET /openapi.json (SEO-3): this service's public API as OpenAPI 3.1, generated from the contracts
    // (openvibe-contracts); the operations they mark internal-only are left out.
    app.get('/openapi.json', (_req, res) => {
        const doc = require('openvibe-contracts').openapi.document('inventory');
        if (!doc) return res.status(404).type('text/plain').send('No API document.');
        const METHODS = new Set(['get', 'put', 'post', 'delete', 'patch', 'head', 'options']);
        const paths = {};
        for (const [p, item] of Object.entries(doc.paths || {})) {
            const kept = {};
            for (const [k, op] of Object.entries(item || {})) {
                if (!METHODS.has(k)) { kept[k] = op; continue; }
                const vis = [].concat((op && op['x-openvibe-visibility']) || []);
                if (vis.length && vis.every((v) => v === 'internal')) continue;
                kept[k] = op;
            }
            if (Object.keys(kept).some((k) => METHODS.has(k))) paths[p] = kept;
        }
        res.set('Cache-Control', 'public, max-age=3600').set('Access-Control-Allow-Origin', '*').json({ ...doc, paths });
    });
    app.disable('x-powered-by');
    app.set('trust proxy', config.trustProxy);
    const release = require('openvibe-shared/release').createRelease({ service: 'inventory', root: path.join(__dirname, '..') });
    require('./render/layout').setRelease(release.release);
    const metrics = require('openvibe-shared/metrics').instrument(app, { service: 'inventory', release: release.release });
    app.locals.metrics = metrics.registry;
    // Request telemetry (openvibe-sdk/service, plan T1): one aggregated sample per route template, method and status
    // class each flush, stored in this service's telemetry_samples table; /shared, health, readiness and /metrics make
    // none. server/index.js flushes it on stop and keeps the table to 14 days.
    ctx.telemetry = createHttpTelemetry({ service: 'inventory', sink: opts.telemetrySink || createPgTelemetrySink({ db: s.db, log }), skipPrefixes: ['/shared'], intervalMs: 60_000 });
    app.use(ctx.telemetry.middleware());
    app.locals.ctx = ctx;
    const valkey = opts.valkey !== undefined ? opts.valkey : (config.valkey.url ? require('openvibe-sdk/valkey').createValkey({ url: config.valkey.url, prefix: config.valkey.prefix, log }) : null);
    ctx.valkey = valkey;
    ctx.limits = createCallerLimits({ config, now: opts.limitsNow || (() => Date.now()), registry: metrics.registry, log, enabled: opts.callerLimits !== false, valkey });

    app.use(contracts.http.middleware());
    app.use(helmet({
        contentSecurityPolicy: {
            directives: {
                defaultSrc: ["'self'"],
                // The OpenVibe Frame (theme-loader, navbar, footer) comes from the Network; the inline init is ours.
                scriptSrc: ["'self'", "'unsafe-inline'", 'https://openvibe.network', 'https://static.cloudflareinsights.com'],
                styleSrc: ["'self'", "'unsafe-inline'", 'https://openvibe.network', 'https://fonts.googleapis.com', 'https://cdnjs.cloudflare.com'],
                fontSrc: ["'self'", 'data:', 'https://fonts.gstatic.com', 'https://cdnjs.cloudflare.com'],
                imgSrc: ["'self'", 'data:', 'blob:', 'https:'],
                // The navbar's Messages count asks Chat (openvibe-shared 4.130.0).
                connectSrc: ["'self'", 'https://billing.openvibe.network', 'https://inventory.openvibe.network', 'https://openvibe.chat', 'https://openvibe.network', 'https://cloudflareinsights.com', 'https://openvibe.events'],
                frameSrc: ["'self'", 'https://openvibe.network', 'https://openvibe.chat'],
                // A voice's sample (the voice picker on /me): Chat answers it, or sends it on to its copy in Media.
                mediaSrc: ["'self'", 'https://openvibe.chat', 'https://openvibe.media'],
                frameAncestors: ["'none'"],
                objectSrc: ["'none'"],
                baseUri: ["'self'"],
                formAction: ["'self'", 'https://openvibe.network'],
            },
        },
        frameguard: { action: 'deny' },
        crossOriginEmbedderPolicy: false,
        crossOriginResourcePolicy: { policy: 'same-site' },
        referrerPolicy: { policy: 'strict-origin-when-cross-origin' },
    }));
    app.use(cookieParser());
    app.use(require('./auth/scoped-session').scopedSession(config));

    // ── OpenVibe.Events → Inventory (loopback only: nginx answers 404 for /internal/) ──
    // network.account.export_requested and network.account.deleted, answered by openvibe-sdk/account-data's consumer,
    // which reads the raw body itself (the v2 signature covers it) and refuses a request that came through a proxy.
    app.post('/internal/events', accountData.consumer({ secrets: config.events.secrets, send: accountSend, log }));

    // ── Machine endpoints ───────────────────────────────────
    app.get('/api/health', (_req, res, next) => outbox.status().then((events) => res.json({ status: 'ok', service: 'openvibe-inventory', version: VERSION, events }), next));
    release.mount(app, { registry: metrics.registry });
    const readiness = createServiceReadiness({ s, config, release: release.release, valkey, sso });
    app.get('/api/ready', readiness.handler);

    // ── Who is asking (verified offline; refreshed when expired) ──
    app.use(sso.middleware());
    // ── Sign-in (OAuth2 + PKCE client of OpenVibe.Network) ──
    // /auth/me is the navbar's who-is-signed-in read on every page, so it is not counted with sign-ins: 60 page views in 15 minutes made a signed-in visitor look signed out.
    app.use('/auth/', rateLimit({ windowMs: 15 * 60_000, limit: 60, skip: (req) => req.path === '/me' || req.path === '/navbar-token', standardHeaders: true, legacyHeaders: false }));
    app.use('/auth', sso.routes());
    {
        const legal = require('openvibe-shared/legal');
        const site = { id: 'inventory', service: 'inventory', host: new URL(config.baseUrl).host, name: 'OpenVibe.Inventory', profile: 'ugc' };
        // /tos is the footer's Terms link on every site (31 pages linked /inventory/tos, a 404: the SEO crawl, 11-21):
        // the terms, with /terms as the canonical.
        app.get([...legal.PATHS, '/tos'], (req, res, next) => {
            if (!url.prefix) return req.path === '/tos' ? res.redirect(301, '/terms') : legal.handler(site)(req, res, next);
            // Shared's standalone legal shell reads root ov_token. Use our scoped
            // navbar and canonical while keeping its legal article unchanged.
            const kind = req.path === '/tos' ? 'terms' : req.path.replace(/^\/+|\/+$/g, '');
            const doc = legal.build(kind, site);
            return send(res, 200, { config, viewer: req.viewer, index: true, path: req.originalUrl.replace(/\/tos(?=[?#]|$)/, '/terms'),
                title: doc.title, description: doc.description, body: require('./render/html').raw(legal.article(kind, site)) });
        });
    }

    // ── Static assets (content-hashed ?v= → immutable) ──────
    app.use('/shared', require('openvibe-shared/serve').handler());
    // GET /<key>.txt — the IndexNow key file, only when a key is configured.
    if (indexnow.enabled) app.use(indexnow.keyFile);
    app.use(express.static(PUBLIC_DIR, {
        index: false, redirect: false,
        setHeaders(res, filePath) {
            const rel = path.relative(PUBLIC_DIR, filePath).split(path.sep).join('/');
            const v = res.req && res.req.query && res.req.query.v;
            res.setHeader('Cache-Control', cache.assetHeaders(rel, { hashed: !!v && v === assetVersion(rel) }));
        },
    }));

    // ── API ─────────────────────────────────────────────────
    // Public reads from any site: the catalog and anyone's items and equipped set answer every origin, without
    // credentials (openvibe-shared/items.js draws what people wear with them, on every OpenVibe site). Everything else
    // keeps the same-site resource policy and no CORS. A preflight is answered here.
    app.use('/api/v1', require('./http/wallet-cors'));
    const PUBLIC_READ = /^\/(?:kinds(?:\/[^/]+)?|definitions(?:\/[^/]+)?|equipped|people\/[^/]+\/(?:items|equipped|holdings(?:\/count)?))$/;
    app.use('/api/v1', (req, res, next) => {
        if (!PUBLIC_READ.test(req.path) || !['GET', 'HEAD', 'OPTIONS'].includes(req.method)) return next();
        res.setHeader('Access-Control-Allow-Origin', '*');
        res.setHeader('Cross-Origin-Resource-Policy', 'cross-origin');
        if (req.method !== 'OPTIONS') return next();
        res.setHeader('Access-Control-Allow-Methods', 'GET, HEAD, OPTIONS');
        res.setHeader('Access-Control-Allow-Headers', 'Accept');
        res.setHeader('Access-Control-Max-Age', '86400');
        return res.status(204).end();
    });
    app.use('/api/v1', rateLimit({ windowMs: 60_000, limit: Number(process.env.INVENTORY_API_RATE_LIMIT_PER_MIN) || 240, standardHeaders: true, legacyHeaders: false, handler: (req, res) => contracts.http.sendProblem(res, 429, 'rate_limited', { detail: 'too many requests from this address; retry shortly', ctx: req.ov }) }));
    app.use('/api/v1', createApi(ctx));
    app.use('/api', (req, res) => contracts.http.sendProblem(res, 404, 'route.not_found', { detail: 'No such API route', ctx: req.ov }));

    // ── Pages ───────────────────────────────────────────────
    app.use(rateLimit({ windowMs: 60_000, limit: Number(process.env.INVENTORY_RATE_LIMIT_PER_MIN) || 300, standardHeaders: true, legacyHeaders: false }));
    const workshopRoutes = createWorkshopRoutes(ctx);
    const pageRoutes = createPageRoutes(ctx);
    // The agent layer (openvibe-shared/agent-layer): /.well-known/agent.json and the Markdown twins of the public
    // pages. The pages keep their own routes — a signed-in person's inventory and forms are theirs — so only the
    // manifest and twin requests reach this mount; the pages advertise the twin themselves.
    const agentLayer = express();
    require('openvibe-shared/agent-layer').mount(agentLayer, {
        descriptor: { ...require('./agent-descriptor'), home: url.absolute('/'), site: new URL(config.baseUrl).hostname,
            api: 'https://inventory.openvibe.network/api/v1', openapi: 'https://inventory.openvibe.network/openapi.json',
            llms: url.absolute('/llms.txt'), llmsFull: url.absolute('/llms-full.txt'), sitemap: url.absolute('/sitemap.xml') },
        render: require('./agent-pages').createAgentPages(ctx, { ...pageRoutes.publicViews, workshop: workshopRoutes.publicViews.workshop }).renderPublicPage,
    });
    app.use((req, res, next) => {
        const twinPath = req.path === '/' || /^\/(?:index|items(?:\/[^/]+)?|updates|workshop)$/.test(req.path);
        if (twinPath && ['GET', 'HEAD'].includes(req.method)) res.vary('Accept');
        const twin = req.path.endsWith('.md') || req.query.format === 'markdown' || String(req.headers.accept || '').includes('text/markdown');
        if (req.path !== '/.well-known/agent.json' && !twin) return next();
        const routedUrl = req.url;
        if (req.inventoryScoped) req.url = req.originalUrl;
        return agentLayer(req, res, (err) => { req.url = routedUrl; next(err); });
    });
    app.use(workshopRoutes);
    app.use(pageRoutes);
    app.use((req, res) => send(res, 404, { viewer: req.viewer, config, path: req.originalUrl, title: 'Not found', body: html`<h1>Not found</h1><p>No page here. Try <a href="${url.path('/')}">the home page</a> or <a href="${url.path('/updates')}">the update log</a>.</p>` }));

    // eslint-disable-next-line no-unused-vars
    app.use((err, req, res, _next) => {
        // Never log request bodies.
        log.error('[OpenVibe.Inventory]', err && err.message ? err.message.slice(0, 300) : err);
        if (res.headersSent) return;
        res.set('Cache-Control', cache.htmlHeaders({ private: true }));
        if (err && err.type === 'entity.parse.failed') return contracts.http.sendProblem(res, 400, 'request.malformed_json', { ctx: req.ov });
        if (err && err.type === 'entity.too.large') return req.path.startsWith('/api/') ? contracts.http.sendProblem(res, 413, 'request.too_large', { ctx: req.ov }) : res.status(413).type('text/plain').send('That request was too large.');
        if (req.path.startsWith('/api/')) return contracts.http.sendProblem(res, 500, 'internal.error', { detail: 'Internal error', ctx: req.ov });
        res.status(500).type('text/plain').send('Something went wrong on our side. Try again in a moment.');
    });

    return { app, ctx };
}

module.exports = { createApp };
