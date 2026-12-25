// The veg / egg / non-veg mark, spice, ETA and price of a dish.

const VEG_LABELS: Record<string, string> = { veg: "Veg", egg: "Egg", nonveg: "Non-veg" };

// A square with a dot inside, coloured by type. The text label is for screen readers.
export function VegMark({ type }: { type: string }) {
  const label = VEG_LABELS[type] ?? type;
  return (
    <span className={`veg-mark veg-mark-${type}`} title={label}>
      <span className="visually-hidden">{label}</span>
    </span>
  );
}

export function DishMeta(props: { vegType?: string; spice?: number; eta?: number | null; price?: number }) {
  return (
    <span className="dish-meta">
      {props.vegType && <VegMark type={props.vegType} />}
      {props.spice !== undefined && <span>Spice {props.spice}/5</span>}
      {props.eta != null && <span>{props.eta} min</span>}
      {props.price !== undefined && <span className="price">Rs {props.price}</span>}
    </span>
  );
}
