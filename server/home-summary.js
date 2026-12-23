'use strict';
/**
 * The one home summary for OpenVibe.Inventory, shared as a single constant by
 * the layout default, discovery's JSON-LD/llms summaries and the llms-full
 * home text (follow-up to #479: one constant, no duplicated literals), plus
 * the update log's own description so /updates does not fall back to it.
 */
const DESCRIPTION = 'OpenVibe.Inventory — collect items, badges and effects earned across OpenVibe sites and games, and wear them in chat, on streams and profiles.';
const UPDATES_DESCRIPTION = 'What shipped on OpenVibe.Inventory: every change deployed, newest first.';

module.exports = { DESCRIPTION, UPDATES_DESCRIPTION };
