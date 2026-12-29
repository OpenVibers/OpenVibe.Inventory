-- phase: expand
-- Items free for everybody (12-28, the owner: "i cant equip the original free espeak type voices"). A definition marked
-- free may be worn by any person who was never given it: wearing it makes one instance theirs, origin free, in the same
-- transaction (store.equip). The mark is general, not only for voices; the default false keeps every row as it was.
ALTER TABLE inventory_definitions ADD COLUMN IF NOT EXISTS free boolean NOT NULL DEFAULT false;
-- The origin free joins the three there were. NOT VALID: the rows there are already pass, so nothing is rescanned
-- under the lock; new rows are checked from now on.
ALTER TABLE inventory_instances DROP CONSTRAINT IF EXISTS inventory_instances_origin_check;
ALTER TABLE inventory_instances ADD CONSTRAINT inventory_instances_origin_check CHECK (origin IN ('granted', 'earned', 'migrated', 'free')) NOT VALID;
-- At most one free instance a person holds of each item, also when two requests wear it at once.
CREATE UNIQUE INDEX IF NOT EXISTS inventory_instances_one_free ON inventory_instances (definition_id, owner_subject) WHERE origin = 'free' AND state = 'owned';
