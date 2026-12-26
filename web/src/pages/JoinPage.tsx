// A friend's page for a group order link ("#/join/<token>"). No account:
// join with a name, diet and allergies, then add your own dishes. Works on a
// small phone (one column). The token goes to the server in a request BODY.
import { useCallback, useEffect, useState } from "react";
import {
  ApiError,
  api,
  type Diet,
  DIETS,
  friendlyMessage,
  type GroupLink,
  type GroupMenuData,
  type GuestGroup,
  type Order,
} from "../api.js";
import { GroupList } from "../components/GroupList.js";
import { GroupMenu } from "../components/GroupMenu.js";
import { Notice } from "../components/Notice.js";
import { Loading } from "../components/States.js";
import { groupProblem, isClosed, needsLiveUpdates } from "../lib/group.js";
import { orderProgress, statusWord } from "../lib/order-status.js";
import { useGroupLive } from "../lib/use-group-live.js";

type View =
  | { kind: "loading" }
  | { kind: "problem"; title: string; text: string }
  | { kind: "join"; link: GroupLink }
  | { kind: "guest"; group: GuestGroup };

const codeOf = (error: unknown) => (error instanceof ApiError ? error.code : undefined);

// A known state ("expired", "full", "removed"...) or the plain error message.
function problemView(error: unknown): View {
  const known = groupProblem(codeOf(error));
  return { kind: "problem", ...(known ?? { title: "Something went wrong", text: friendlyMessage(error) }) };
}

export function JoinPage({ token }: { token: string }) {
  const [view, setView] = useState<View>({ kind: "loading" });

  // First the link, then this browser's own group (the guest cookie), if any.
  const load = useCallback(async () => {
    let link: GroupLink | null = null;
    let linkError: unknown = null;
    try {
      link = await api.lookupGroupLink(token);
    } catch (error) {
      linkError = error;
    }
    try {
      const group = await api.guestState();
      // Already in this group (or the link has ended, but you are still in it).
      if (!link || group.group_id === link.group_id) return setView({ kind: "guest", group });
    } catch (error) {
      if (codeOf(error) === "GUEST_REMOVED") return setView(problemView(error));
      // NOT_JOINED: fine, show the join form below.
    }
    if (link) setView(link.full ? problemView(new ApiError(409, "", "GROUP_FULL")) : { kind: "join", link });
    else setView(problemView(linkError));
  }, [token]);

  useEffect(() => {
    void load();
  }, [load]);

  return (
    <main className="page join-page" id="main" tabIndex={-1}>
      <p className="brand join-brand">
        <img src="/favicon.svg" alt="" width="24" height="24" /> Twiggy Genie · group order
      </p>
      {view.kind === "loading" && <Loading label="Opening the group order" />}
      {view.kind === "problem" && (
        <Notice tone="warning" title={view.title}>
          <p>{view.text}</p>
        </Notice>
      )}
      {view.kind === "join" && <JoinForm token={token} link={view.link} onJoined={load} onProblem={(e) => setView(problemView(e))} />}
      {view.kind === "guest" && (
        <GuestGroupView
          group={view.group}
          onGroup={(group) => setView({ kind: "guest", group })}
          onProblem={(e) => setView(problemView(e))}
        />
      )}
    </main>
  );
}

// ---------- Join ----------

function JoinForm(props: { token: string; link: GroupLink; onJoined: () => void; onProblem: (error: unknown) => void }) {
  const { link } = props;
  const [name, setName] = useState("");
  const [diet, setDiet] = useState<Diet | "">("");
  const [allergies, setAllergies] = useState("");
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);

  async function join(event: React.FormEvent) {
    event.preventDefault();
    if (diet === "") return;
    setBusy(true);
    setError(null);
    try {
      await api.joinGroup({
        token: props.token,
        name,
        diet,
        allergens: allergies.split(",").map((part) => part.trim()).filter((part) => part !== ""),
      });
      props.onJoined();
    } catch (failure) {
      if (groupProblem(codeOf(failure))) props.onProblem(failure); // expired, full... meanwhile
      else setError(friendlyMessage(failure));
    } finally {
      setBusy(false);
    }
  }

  return (
    <form className="card form" onSubmit={join}>
      <h1 className="card-title">
        Join {link.host_name}'s order from {link.restaurant.name}
      </h1>
      <p className="muted small">
        {link.people} of {link.max_people} people so far. {link.host_name} places the order.
      </p>
      <label>
        Your name
        <input required maxLength={30} value={name} onChange={(e) => setName(e.target.value)} autoComplete="given-name" />
      </label>
      <label>
        Your diet
        <select required value={diet} onChange={(e) => setDiet(e.target.value as Diet)}>
          <option value="">Choose a diet</option>
          {DIETS.map((option) => (
            <option key={option.value} value={option.value}>
              {option.label}
            </option>
          ))}
        </select>
      </label>
      <label>
        Your allergies (optional)
        <input value={allergies} placeholder="peanut, shellfish" onChange={(e) => setAllergies(e.target.value)} />
      </label>
      <p className="muted small">Only the host sees your diet and allergies. Others see your name and items.</p>
      {error && (
        <p className="error-text" role="alert">
          {error}
        </p>
      )}
      <button type="submit" className="button" disabled={busy}>
        {busy ? "Joining..." : "Join"}
      </button>
    </form>
  );
}

// ---------- After joining ----------

function GuestGroupView(props: { group: GuestGroup; onGroup: (group: GuestGroup) => void; onProblem: (error: unknown) => void }) {
  const { group, onGroup, onProblem } = props;
  const [menu, setMenu] = useState<GroupMenuData | null>(null);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const closed = isClosed(group);

  const refresh = useCallback(async () => {
    try {
      onGroup(await api.guestState());
    } catch (failure) {
      if (codeOf(failure) === "GUEST_REMOVED") onProblem(failure);
    }
  }, [onGroup, onProblem]);

  useEffect(() => {
    if (!closed) api.guestMenu().then(setMenu, () => setMenu({ dishes: [] }));
  }, [closed]);

  useGroupLive(needsLiveUpdates(group) ? "/api/guest/events" : null, refresh, () =>
    onProblem(new ApiError(401, "", "GUEST_REMOVED")),
  );

  async function act(action: () => Promise<GuestGroup>) {
    setBusy(true);
    setError(null);
    try {
      onGroup(await action());
    } catch (failure) {
      if (codeOf(failure) === "GUEST_REMOVED") onProblem(failure);
      else setError(friendlyMessage(failure));
    } finally {
      setBusy(false);
    }
  }

  const mine = group.items.filter((item) => item.mine);

  return (
    <div className="group-layout">
      <div className="card">
        <h1 className="card-title">{group.restaurant.name}</h1>
        <p className="muted small">You are {group.me.name}. The host places the order.</p>
      </div>

      {group.order && <GuestOrderStatus order={group.order} />}
      {!group.order && closed && (
        <Notice
          tone="warning"
          title={group.status === "CANCELLED" ? "The host cancelled this group order" : "This group order has expired"}
        />
      )}

      {error && (
        <p className="error-text" role="alert">
          {error}
        </p>
      )}

      <section className="card" aria-labelledby="mine-label">
        <h2 id="mine-label" className="card-title">
          My items
        </h2>
        {mine.length === 0 && <p className="muted small">Nothing yet. Add dishes from the menu below.</p>}
        <ul className="line-items">
          {mine.map((item) => (
            <li key={item.id}>
              <span>
                {item.quantity} x {item.name}
                {item.problems && <span className="error-text small"> {item.problems.join(" ")}</span>}
              </span>
              <span className="group-item-actions">
                <span className="price">Rs {item.line_total}</span>
                {!closed && (
                  <>
                    <button
                      type="button"
                      className="button button-secondary button-small"
                      aria-label={`One less ${item.name}`}
                      disabled={busy}
                      onClick={() => act(() => api.guestSetItem(item.id, item.quantity - 1))}
                    >
                      −
                    </button>
                    <button
                      type="button"
                      className="button button-secondary button-small"
                      aria-label={`One more ${item.name}`}
                      disabled={busy}
                      onClick={() => act(() => api.guestSetItem(item.id, item.quantity + 1))}
                    >
                      +
                    </button>
                  </>
                )}
              </span>
            </li>
          ))}
        </ul>
      </section>

      <GroupList members={group.members} items={group.items} total={group.total} />

      {!closed && (
        <section className="card" aria-labelledby="menu-label">
          <h2 id="menu-label" className="card-title">
            Menu, marked for you
          </h2>
          {menu ? <GroupMenu menu={menu} disabled={busy} onAdd={(dishId) => act(() => api.guestAddItem(dishId))} /> : <Loading label="Loading the menu" />}
        </section>
      )}
    </div>
  );
}

// The order's progress, without the host's address or anything private.
function GuestOrderStatus({ order }: { order: NonNullable<GuestGroup["order"]> }) {
  const steps = orderProgress(order as Order); // only status and history are read
  return (
    <section className="card" aria-labelledby="status-label">
      <h2 id="status-label" className="card-title">
        Ordered · {statusWord(order.status)}
      </h2>
      <ol className={`progress progress-${steps.length}`} aria-label="Order progress">
        {steps.map((step) => (
          <li key={step.status} className={`progress-step progress-${step.state}`}>
            <span className="progress-dot" aria-hidden="true" />
            <span className="progress-label">{step.label}</span>
          </li>
        ))}
      </ol>
      <p className="muted small" role="status">
        {order.status === "DELIVERED" ? "Delivered." : `Expected in about ${order.eta_minutes} minutes from ordering.`}
      </p>
    </section>
  );
}
