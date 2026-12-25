-- phase: expand
-- A one-way hash of the public words (card title and text) an Inventory definition had when it was first served in
-- GET /api/v1/feed/public. When a tracked definition's words no longer match, the hash is cleared, and a row with no
-- hash (an edited one, or one tracked before this column) is resent in `restored` while it is below the page, so an
-- edit there reaches OpenVibe.Network's card. Only the hash is stored, never the name, description or art.
ALTER TABLE inventory_feed_publications
    ADD COLUMN IF NOT EXISTS served_words text;
