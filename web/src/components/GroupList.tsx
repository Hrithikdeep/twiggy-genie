// Everyone's items, person by person, and the total. Names are plain text
// (React escapes them), never HTML. What each row can do is decided by the page.
import type { ReactNode } from "react";
import type { GroupItem } from "../api.js";
import { byPerson } from "../lib/group.js";

type Member = { id: number; name: string; is_host: boolean };

type Props<I extends GroupItem> = {
  members: Member[];
  items: I[];
  total: number;
  personNote?: (member: Member) => ReactNode; // the host sees each person's rules here
  personAction?: (member: Member) => ReactNode; // the host's "Remove" button
  itemActions?: (item: I) => ReactNode;
};

export function GroupList<I extends GroupItem>({ members, items, total, personNote, personAction, itemActions }: Props<I>) {
  return (
    <section aria-labelledby="everyone-label" className="card group-list">
      <h2 id="everyone-label" className="card-title">
        Everyone's items
      </h2>
      {byPerson(members, items).map(({ member, items: theirs, subtotal }) => (
        <div key={member.id} className="group-person">
          <div className="group-person-head">
            <strong>{member.name}</strong>
            {member.is_host && <span className="muted small"> (host)</span>}
            {personNote && <span className="muted small"> · {personNote(member)}</span>}
            {personAction?.(member)}
          </div>
          {theirs.length === 0 ? (
            <p className="muted small">Nothing yet</p>
          ) : (
            <ul className="line-items">
              {theirs.map((item) => (
                <li key={item.id}>
                  <span>
                    {item.quantity} x {item.name}
                  </span>
                  <span className="group-item-actions">
                    <span className="price">Rs {item.line_total}</span>
                    {itemActions?.(item)}
                  </span>
                </li>
              ))}
            </ul>
          )}
          {theirs.length > 0 && <p className="muted small group-subtotal">Rs {subtotal}</p>}
        </div>
      ))}
      <p className="group-total">
        <span>Total</span>
        <span className="price">Rs {total}</span>
      </p>
    </section>
  );
}
