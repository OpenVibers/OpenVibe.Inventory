'use strict';
// What inventory.openvibe.network tells an agent about itself (openvibe-shared/agent-layer): /.well-known/agent.json.
// This site serves the public catalog, item API and OpenAPI. Services renders the public Inventory API guide
// from OpenVibe.Contracts.
module.exports = {
    id: 'inventory',
    name: 'OpenVibe.Inventory',
    purpose: 'One inventory for your whole OpenVibe account: name effects, particles, hats, voices and badges, earned across the network and worn in chat, on stream overlays and on your profile.',
    home: 'https://inventory.openvibe.network',
    site: 'inventory.openvibe.network',
    api: '/api/v1',
    openapi: '/openapi.json',
    docs: 'https://openvibe.services/docs/api/inventory',
    policy: {
        auth: ['none', 'Network OIDC'],
    },
};
