-- Users and their food profile, in one table (one user has one profile).
CREATE TABLE users (
  id             integer GENERATED ALWAYS AS IDENTITY PRIMARY KEY,
  email          text NOT NULL UNIQUE CHECK (email = lower(email) AND position('@' IN email) > 1),
  password_hash  text NOT NULL,

  -- Profile. Everything is optional until the user fills it in.
  address        text,
  city           text,
  lat            double precision CHECK (lat BETWEEN -90 AND 90),
  lng            double precision CHECK (lng BETWEEN -180 AND 180),
  -- NULL diet means "unknown": the agent must ask, never assume.
  diet           text CHECK (diet IN ('veg', 'jain', 'eggetarian', 'nonveg')),
  -- No list CHECK here on purpose: users may name allergens outside the
  -- dataset's 7. Names are normalised in the auth step.
  allergens      text[] NOT NULL DEFAULT '{}',
  default_budget integer CHECK (default_budget > 0),
  created_at     timestamptz NOT NULL DEFAULT now(),

  -- lat and lng are either both set or both empty.
  CHECK ((lat IS NULL) = (lng IS NULL))
);

-- Login tokens. Only the SHA-256 hash is stored, never the token itself.
CREATE TABLE access_tokens (
  id          integer GENERATED ALWAYS AS IDENTITY PRIMARY KEY,
  user_id     integer NOT NULL REFERENCES users (id) ON DELETE CASCADE,
  -- UNIQUE also creates the index used to look a token up on every request.
  token_hash  text NOT NULL UNIQUE,
  expires_at  timestamptz NOT NULL,
  created_at  timestamptz NOT NULL DEFAULT now()
);
