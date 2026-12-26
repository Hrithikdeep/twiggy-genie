// A group's menu, marked for the person reading it: Add, or blocked and why.
import type { GroupMenu as Menu } from "../api.js";
import { VegMark } from "./DishMeta.js";

type Props = { menu: Menu; disabled: boolean; onAdd: (dishId: string) => void };

export function GroupMenu({ menu, disabled, onAdd }: Props) {
  return (
    <ul className="group-menu">
      {menu.dishes.map((dish) => (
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
            <span className="group-menu-why small">Blocked: {dish.reasons.join(" ")}</span>
          )}
        </li>
      ))}
    </ul>
  );
}
