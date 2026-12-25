// Tool steps in plain words ("Searched restaurants: 5 found") with their state.
// One reply's steps sit together in one quiet block. Details open on click, as
// readable lists. Raw data only behind a second click.
import { useState } from "react";
import { type ToolItem, toolLabel } from "../lib/chat-items.js";
import { DishMeta } from "./DishMeta.js";

const STATE_WORDS = { running: "Running", done: "Done", blocked: "Blocked" };

export function ToolSteps({ tools }: { tools: ToolItem[] }) {
  return (
    <ul className="tool-group" aria-label="What Genie did">
      {tools.map((tool) => (
        <li key={tool.id}>
          <ToolStep item={tool} />
        </li>
      ))}
    </ul>
  );
}

function ToolStep({ item }: { item: ToolItem }) {
  const [open, setOpen] = useState(false);
  const detailsId = `tool-details-${item.id}`;

  return (
    <div className={`tool-step tool-${item.status}`}>
      <button
        type="button"
        className="tool-step-head"
        aria-expanded={open}
        aria-controls={detailsId}
        onClick={() => setOpen(!open)}
        disabled={item.status === "running"}
      >
        <span className="tool-dot" aria-hidden="true" />
        <span className="tool-label">{toolLabel(item)}</span>
        <span className="tool-state">{STATE_WORDS[item.status]}</span>
        {item.status !== "running" && <span className="tool-chevron" aria-hidden="true" />}
      </button>
      {open && (
        <div className="tool-details" id={detailsId}>
          <ToolDetails item={item} />
        </div>
      )}
    </div>
  );
}

type Dish = { id: string; name: string; veg_type: string; spice_level: number; price: number; eta_minutes: number | null; allowed?: boolean; reasons?: string[] };
type Restaurant = { id: string; name: string; cuisine: string; rating: number; fastest_eta_minutes: number; dishes: Dish[] };
type Line = { dish_id: string; name: string; quantity: number; line_total: number };

function ToolDetails({ item }: { item: ToolItem }) {
  const [showRaw, setShowRaw] = useState(false);

  if (item.error) {
    return (
      <>
        <p>{item.error.message}</p>
        {Array.isArray(item.error.details?.reasons) && (
          <ul>
            {(item.error.details.reasons as string[]).map((reason) => (
              <li key={reason}>{reason}</li>
            ))}
          </ul>
        )}
      </>
    );
  }

  const result = (item.result ?? {}) as Record<string, any>;
  let body = null;
  if (item.name === "search_restaurants") {
    const restaurants = (result.restaurants ?? []) as Restaurant[];
    // Only when dishes were really hidden. "No matching dishes ... Nothing was hidden." is for the AI.
    const hidden = Number(result.hidden_unsafe_dishes?.total) > 0;
    const hiddenNote = hidden && typeof result.hidden_message === "string" ? <p className="muted">{result.hidden_message}</p> : null;
    body = restaurants.length === 0 ? (
      hiddenNote ?? <p>No matching dishes.</p>
    ) : (
      <>
        <ul className="detail-list">
          {restaurants.slice(0, 5).map((restaurant) => (
            <li key={restaurant.id}>
              <strong>{restaurant.name}</strong> <span className="muted">{restaurant.cuisine}, rating {restaurant.rating}</span>
              <ul>
                {restaurant.dishes.slice(0, 3).map((dish) => (
                  <li key={dish.id}>
                    {dish.name} <DishMeta vegType={dish.veg_type} spice={dish.spice_level} eta={dish.eta_minutes} price={dish.price} />
                  </li>
                ))}
              </ul>
            </li>
          ))}
        </ul>
        {hiddenNote}
      </>
    );
  } else if (item.name === "get_menu") {
    const dishes = (result.dishes ?? []) as Dish[];
    body = (
      <ul className="detail-list">
        {dishes.slice(0, 12).map((dish) => (
          <li key={dish.id}>
            {dish.name} <DishMeta vegType={dish.veg_type} spice={dish.spice_level} eta={dish.eta_minutes} price={dish.price} />
            {dish.allowed === false && <span className="blocked-text"> Not for you: {dish.reasons?.join(" ")}</span>}
          </li>
        ))}
      </ul>
    );
  } else if (Array.isArray(result.items)) {
    const lines = result.items as Line[];
    body = (
      <ul className="detail-list">
        {lines.map((line) => (
          <li key={line.dish_id}>
            {line.quantity} x {line.name} <span className="price">Rs {line.line_total}</span>
          </li>
        ))}
        {lines.length === 0 && <li>The cart is empty.</li>}
      </ul>
    );
  } else {
    body = <p className="muted">Nothing more to show.</p>;
  }

  return (
    <>
      {body}
      <button type="button" className="link-button" onClick={() => setShowRaw(!showRaw)} aria-expanded={showRaw}>
        {showRaw ? "Hide raw data" : "Show raw data"}
      </button>
      {showRaw && <pre className="raw">{JSON.stringify(item.result, null, 2)}</pre>}
    </>
  );
}
