-- Group orders: a host starts one for one restaurant, friends join with a
-- link and add dishes. Only the host previews and places the order, which is
-- the host's order and goes to the host's address.

CREATE TABLE group_orders (
  id            uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  host_user_id  integer NOT NULL REFERENCES users (id) ON DELETE CASCADE,
  restaurant_id text NOT NULL REFERENCES restaurants (id),
  link_hash     text NOT NULL UNIQUE, -- SHA-256 of the join token; the token itself is never stored
  expires_at    timestamptz NOT NULL, -- 3 hours after the newest link; after that nothing can change
  status        text NOT NULL DEFAULT 'OPEN' CHECK (status IN ('OPEN', 'ORDERED', 'CANCELLED')),
  version       integer NOT NULL DEFAULT 0, -- +1 on every change, so a change cancels a preview
  order_id      uuid, -- set when the host places the order (foreign key added below)
  created_at    timestamptz NOT NULL DEFAULT now()
);

-- A host has at most one OPEN group at a time.
CREATE UNIQUE INDEX group_orders_one_open_per_host ON group_orders (host_user_id) WHERE status = 'OPEN';

CREATE TABLE group_members (
  id           integer GENERATED ALWAYS AS IDENTITY PRIMARY KEY,
  group_id     uuid NOT NULL REFERENCES group_orders (id) ON DELETE CASCADE,
  name         text NOT NULL,
  is_host      boolean NOT NULL DEFAULT false,
  -- A friend's own rules. NULL for the host: the host's rules are read from
  -- the profile at every check, so a profile change counts at once.
  diet         text CHECK (diet IN ('jain', 'veg', 'eggetarian', 'nonveg')),
  allergens    text[] NOT NULL DEFAULT '{}',
  session_hash text UNIQUE, -- SHA-256 of a friend's cookie; NULL for the host
  created_at   timestamptz NOT NULL DEFAULT now(),
  CHECK (is_host OR (diet IS NOT NULL AND session_hash IS NOT NULL))
);

CREATE INDEX group_members_group_id_idx ON group_members (group_id);

CREATE TABLE group_items (
  id            integer GENERATED ALWAYS AS IDENTITY PRIMARY KEY,
  group_id      uuid NOT NULL REFERENCES group_orders (id) ON DELETE CASCADE,
  member_id     integer NOT NULL REFERENCES group_members (id) ON DELETE CASCADE,
  dish_id       text NOT NULL,
  restaurant_id text NOT NULL,
  quantity      integer NOT NULL CHECK (quantity BETWEEN 1 AND 20),
  UNIQUE (member_id, dish_id),
  -- The dish must belong to this restaurant.
  FOREIGN KEY (dish_id, restaurant_id) REFERENCES dishes (id, restaurant_id)
);

CREATE INDEX group_items_group_id_idx ON group_items (group_id);

-- A preview comes from a cart OR from a group, never both.
-- For a group, cart_version holds the group's version.
ALTER TABLE order_previews ALTER COLUMN cart_id DROP NOT NULL;
ALTER TABLE order_previews ADD COLUMN group_id uuid REFERENCES group_orders (id) ON DELETE CASCADE;
ALTER TABLE order_previews ADD CONSTRAINT order_previews_cart_or_group CHECK ((cart_id IS NULL) <> (group_id IS NULL));

-- A group order remembers its group. "Your usual" skips these orders.
ALTER TABLE orders ADD COLUMN group_id uuid REFERENCES group_orders (id);
ALTER TABLE group_orders ADD CONSTRAINT group_orders_order_id_fkey FOREIGN KEY (order_id) REFERENCES orders (id);
