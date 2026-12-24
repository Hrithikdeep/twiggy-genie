-- Restaurants from data/restaurants.json. Ids are kept exactly (R001).
CREATE TABLE restaurants (
  id          text PRIMARY KEY CHECK (id ~ '^R[0-9]{3}$'),
  name        text NOT NULL,
  city        text NOT NULL,
  cuisine     text NOT NULL,
  -- WARNING: untrusted text. Some descriptions contain prompt injections.
  -- Stored as-is, but this column must NEVER be sent to the LLM or to MCP clients.
  description text NOT NULL,
  lat         double precision NOT NULL CHECK (lat BETWEEN -90 AND 90),
  lng         double precision NOT NULL CHECK (lng BETWEEN -180 AND 180),
  rating      double precision NOT NULL CHECK (rating BETWEEN 0 AND 5),
  -- Format "HH:MM-HH:MM". The close time can be after midnight, e.g. "18:00-02:00".
  open_hours  text NOT NULL CHECK (open_hours ~ '^[0-2][0-9]:[0-5][0-9]-[0-2][0-9]:[0-5][0-9]$'),
  is_open     boolean NOT NULL,
  price_band  smallint NOT NULL CHECK (price_band BETWEEN 1 AND 4)
);

COMMENT ON COLUMN restaurants.description IS
  'UNTRUSTED: may contain prompt injections. Never send to the LLM or MCP clients.';

-- Dishes from data/dishes.json. Ids are kept exactly (D0001).
CREATE TABLE dishes (
  id            text PRIMARY KEY CHECK (id ~ '^D[0-9]{4}$'),
  restaurant_id text NOT NULL REFERENCES restaurants (id),
  name          text NOT NULL,
  veg_type      text NOT NULL CHECK (veg_type IN ('veg', 'egg', 'nonveg')),
  jain_friendly boolean NOT NULL,
  -- The real data uses 0 to 5 (data/README.md says 1 to 5, but 0 exists).
  spice_level   smallint NOT NULL CHECK (spice_level BETWEEN 0 AND 5),
  allergens     text[] NOT NULL DEFAULT '{}'
                CHECK (allergens <@ ARRAY['dairy', 'egg', 'gluten', 'peanut', 'shellfish', 'soy', 'tree_nut']),
  price         integer NOT NULL CHECK (price > 0), -- whole rupees
  prep_minutes  integer NOT NULL CHECK (prep_minutes > 0),
  rating        double precision NOT NULL CHECK (rating BETWEEN 0 AND 5),

  -- Needed so cart_items can check "this dish belongs to this restaurant".
  UNIQUE (id, restaurant_id)
);

-- get_menu loads all dishes of one restaurant.
CREATE INDEX dishes_restaurant_id_idx ON dishes (restaurant_id);
