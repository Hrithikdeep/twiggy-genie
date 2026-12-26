// A group's menu, marked for the person reading it. Dishes they can order come
// first; blocked ones are below, with the reason. The price is always in the
// same column, so the list is easy to scan.
import type { GroupMenuData } from "../api.js";
import { allowedFirst } from "../lib/group.js";
import { VegMark } from "./DishMeta.js";

type Props = { menu: GroupMenuData; disabled: boolean; onAdd: (dishId: string) => void };

export function GroupMenu({ menu, disabled, onAdd }: Props) {
  return (
    <ul className="group-menu">
      {allowedFirst(menu.dishes).map((dish) => (
        <li key={dish.id} className={dish.allowed ? undefined : "group-menu-blocked"}>
          <span className="group-menu-name">
            <VegMark type={dish.veg_type} /> {dish.name}
          </span>
          <span className="price">Rs {dish.price}</span>
          {dish.allowed ? (
            <button type="button" className="button button-secondary button-small" onClick={() => onAdd(dish.id)} disabled={disabled}>
              Add<span className="visually-hidden"> {dish.name}</span>
            </button>
          ) : (
            <span className="group-menu-tag small">Blocked</span>
          )}
          {!dish.allowed && <span className="group-menu-why small">{dish.reasons.join(" ")}</span>}
        </li>
      ))}
    </ul>
  );
}
