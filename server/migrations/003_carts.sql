-- One cart per user. The cart row is never deleted, only emptied.
CREATE TABLE carts (
  id            integer GENERATED ALWAYS AS IDENTITY PRIMARY KEY,
  user_id       integer NOT NULL UNIQUE REFERENCES users (id) ON DELETE CASCADE,
  -- NULL while the cart is empty. All items must come from this restaurant.
  restaurant_id text REFERENCES restaurants (id),
  -- Goes up by 1 on every change, so an order preview can tell if the cart changed.
  version       integer NOT NULL DEFAULT 0,
  updated_at    timestamptz NOT NULL DEFAULT now(),

  -- Needed so cart_items can check "this item matches the cart's restaurant".
  UNIQUE (id, restaurant_id)
);

CREATE TABLE cart_items (
  cart_id       integer NOT NULL,
  dish_id       text NOT NULL,
  restaurant_id text NOT NULL,
  quantity      integer NOT NULL CHECK (quantity BETWEEN 1 AND 20),
  PRIMARY KEY (cart_id, dish_id),

  -- The two keys below make the database enforce "one cart, one restaurant":
  -- the dish must belong to restaurant_id ...
  FOREIGN KEY (dish_id, restaurant_id) REFERENCES dishes (id, restaurant_id),
  -- ... and the cart must be for that same restaurant_id.
  FOREIGN KEY (cart_id, restaurant_id) REFERENCES carts (id, restaurant_id) ON DELETE CASCADE
);
