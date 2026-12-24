-- An order preview is the confirmation id the user approves.
-- It is tied to one user and one exact cart version, and works only once.
CREATE TABLE order_previews (
  id                   uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  user_id              integer NOT NULL REFERENCES users (id) ON DELETE CASCADE,
  cart_id              integer NOT NULL REFERENCES carts (id) ON DELETE CASCADE,
  cart_version         integer NOT NULL, -- must still equal carts.version at order time
  restaurant_id        text NOT NULL REFERENCES restaurants (id),
  total                integer NOT NULL CHECK (total >= 0), -- whole rupees

  -- What the user confirmed. The order copies these exactly.
  delivery_address     text,
  delivery_lat         double precision NOT NULL CHECK (delivery_lat BETWEEN -90 AND 90),
  delivery_lng         double precision NOT NULL CHECK (delivery_lng BETWEEN -180 AND 180),
  prep_minutes         integer NOT NULL CHECK (prep_minutes >= 0),
  travel_minutes       integer NOT NULL CHECK (travel_minutes >= 0),

  -- For totals above Rs 2000: when the server asked the user a second time.
  high_value_asked_at  timestamptz,
  expires_at           timestamptz NOT NULL,
  used_at              timestamptz, -- set once when the order is placed
  created_at           timestamptz NOT NULL DEFAULT now()
);

CREATE TABLE orders (
  id               uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  user_id          integer NOT NULL REFERENCES users (id),
  restaurant_id    text NOT NULL REFERENCES restaurants (id),
  -- UNIQUE: one preview can create at most one order.
  preview_id       uuid NOT NULL UNIQUE REFERENCES order_previews (id),
  status           text NOT NULL DEFAULT 'PLACED' CHECK (status IN
                     ('PLACED', 'ACCEPTED', 'PREPARING', 'OUT_FOR_DELIVERY', 'DELIVERED', 'CANCELLED')),
  total            integer NOT NULL CHECK (total >= 0), -- whole rupees

  -- Copied from the preview, so later profile changes do not change this order.
  delivery_address text,
  delivery_lat     double precision NOT NULL CHECK (delivery_lat BETWEEN -90 AND 90),
  delivery_lng     double precision NOT NULL CHECK (delivery_lng BETWEEN -180 AND 180),
  prep_minutes     integer NOT NULL CHECK (prep_minutes >= 0),
  travel_minutes   integer NOT NULL CHECK (travel_minutes >= 0),
  created_at       timestamptz NOT NULL DEFAULT now()
);

-- "My orders" lists one user's orders, newest first.
CREATE INDEX orders_user_id_created_at_idx ON orders (user_id, created_at DESC);

CREATE TABLE order_items (
  order_id   uuid NOT NULL REFERENCES orders (id) ON DELETE CASCADE,
  dish_id    text NOT NULL REFERENCES dishes (id),
  -- Name and price as they were when the order was placed.
  dish_name  text NOT NULL,
  unit_price integer NOT NULL CHECK (unit_price > 0), -- whole rupees
  quantity   integer NOT NULL CHECK (quantity BETWEEN 1 AND 20),
  PRIMARY KEY (order_id, dish_id)
);

CREATE TABLE order_status_history (
  id         integer GENERATED ALWAYS AS IDENTITY PRIMARY KEY,
  order_id   uuid NOT NULL REFERENCES orders (id) ON DELETE CASCADE,
  status     text NOT NULL CHECK (status IN
               ('PLACED', 'ACCEPTED', 'PREPARING', 'OUT_FOR_DELIVERY', 'DELIVERED', 'CANCELLED')),
  changed_at timestamptz NOT NULL DEFAULT now()
);

-- track_order reads one order's history in time order.
CREATE INDEX order_status_history_order_id_idx ON order_status_history (order_id, changed_at);
