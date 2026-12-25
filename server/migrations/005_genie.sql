-- Genie, the chat assistant: conversations, their messages, and the order
-- previews Genie made (the confirmation gate checks place_order against them).

CREATE TABLE genie_conversations (
  id              uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  user_id         integer NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  -- Diet and allergies the user said in this chat. They stay active for the
  -- whole conversation, even after old messages are trimmed from the history.
  diet            text CHECK (diet IN ('veg', 'jain', 'eggetarian', 'nonveg')),
  avoid_allergens text[] NOT NULL DEFAULT '{}',
  created_at      timestamptz NOT NULL DEFAULT now(),
  updated_at      timestamptz NOT NULL DEFAULT now()
);
CREATE INDEX genie_conversations_user ON genie_conversations (user_id, updated_at DESC);

CREATE TABLE genie_messages (
  id              bigint GENERATED ALWAYS AS IDENTITY PRIMARY KEY,
  conversation_id uuid NOT NULL REFERENCES genie_conversations(id) ON DELETE CASCADE,
  turn            integer NOT NULL CHECK (turn > 0), -- user message number: 1, 2, 3...
  role            text NOT NULL CHECK (role IN ('user', 'assistant', 'tool')),
  content         jsonb NOT NULL,                    -- the AI SDK ModelMessage, as is
  created_at      timestamptz NOT NULL DEFAULT now()
);
CREATE INDEX genie_messages_conversation ON genie_messages (conversation_id, id);

CREATE TABLE genie_previews (
  id               bigint GENERATED ALWAYS AS IDENTITY PRIMARY KEY, -- the highest id is the latest preview
  conversation_id  uuid NOT NULL REFERENCES genie_conversations(id) ON DELETE CASCADE,
  confirmation_id  text NOT NULL,
  preview_turn     integer NOT NULL, -- turn in which preview_order succeeded
  extra_asked_turn integer,          -- turn in which place_order said EXTRA_CONFIRMATION_REQUIRED
  UNIQUE (conversation_id, confirmation_id)
);
