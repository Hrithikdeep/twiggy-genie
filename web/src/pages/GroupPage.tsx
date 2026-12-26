// Group order, the host's page: choose a restaurant, share the link, watch the
// live list, remove items or people, then preview and say yes. It is the host's
// order, to the host's address.
import { useCallback, useEffect, useState } from "react";
import { ApiError, api, friendlyMessage, type GroupMenuData, type GroupPreview, type HostGroup } from "../api.js";
import { GroupList } from "../components/GroupList.js";
import { GroupMenu } from "../components/GroupMenu.js";
import { Notice } from "../components/Notice.js";
import { OrderCard } from "../components/OrderCard.js";
import { ErrorState, Loading } from "../components/States.js";
import { isClosed, needsLiveUpdates, rulesLabel } from "../lib/group.js";
import { joinLink } from "../lib/route.js";
import { useGroupLive } from "../lib/use-group-live.js";

// The link token is shown once by the server, so this browser keeps it for the
// host (it is the same secret the host shares anyway).
const linkKey = (groupId: string) => `tg_group_link_${groupId}`;

function time(iso: string): string {
  return new Date(iso).toLocaleTimeString([], { hour: "2-digit", minute: "2-digit" });
}

export function GroupPage() {
  const [group, setGroup] = useState<HostGroup | null | "loading">("loading");
  const [loadError, setLoadError] = useState<string | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);

  const refresh = useCallback(async () => {
    try {
      setGroup((await api.currentGroup()).group);
      setLoadError(null);
    } catch (failure) {
      setLoadError(friendlyMessage(failure));
    }
  }, []);

  useEffect(() => {
    void refresh();
  }, [refresh]);

  const live = group && group !== "loading" && needsLiveUpdates(group) ? `/api/groups/${group.id}/events` : null;
  useGroupLive(live, refresh);

  // Runs one action; shows its error in plain words.
  async function act(action: () => Promise<HostGroup | void>) {
    setBusy(true);
    setError(null);
    try {
      const fresh = await action();
      if (fresh) setGroup(fresh);
    } catch (failure) {
      setError(friendlyMessage(failure));
    } finally {
      setBusy(false);
    }
  }

  let body;
  if (loadError) body = <ErrorState message={loadError} onRetry={refresh} />;
  else if (group === "loading") body = <Loading label="Loading your group order" />;
  else if (group && !isClosed(group)) body = <OpenGroup group={group} busy={busy} act={act} />;
  else {
    body = (
      <>
        {group && <FinishedGroup group={group} />}
        <StartForm busy={busy} act={act} />
      </>
    );
  }

  return (
    <main className="page" id="main" tabIndex={-1}>
      <div className="page-head">
        <h1>Group order</h1>
        <p className="muted">
          Friends open your link and add their own dishes, each checked against their own diet and allergies. Only you
          can place the order. It goes to your address.
        </p>
      </div>
      {error && (
        <p className="error-text" role="alert">
          {error}
        </p>
      )}
      {body}
    </main>
  );
}

type Act = (action: () => Promise<HostGroup | void>) => Promise<void>;

// ---------- Start ----------

function StartForm({ busy, act }: { busy: boolean; act: Act }) {
  const [choices, setChoices] = useState<{ id: string; name: string; cuisine: string }[] | null>(null);
  const [city, setCity] = useState("");
  const [restaurantId, setRestaurantId] = useState("");
  const [name, setName] = useState("");
  const [error, setError] = useState<string | null>(null);

  useEffect(() => {
    api.groupRestaurants().then(
      (data) => {
        setChoices(data.restaurants);
        setCity(data.city);
      },
      (failure) => setError(friendlyMessage(failure)),
    );
  }, []);

  if (error) return <ErrorState message={error} />;
  if (!choices) return <Loading label="Loading restaurants" />;

  return (
    <form
      className="card form"
      onSubmit={(event) => {
        event.preventDefault();
        void act(async () => {
          const started = await api.startGroup(restaurantId, name);
          localStorage.setItem(linkKey(started.group.id), started.link_token);
          return started.group;
        });
      }}
    >
      <h2 className="card-title">Start a group order</h2>
      <label>
        Restaurant (open now, in {city})
        <select required value={restaurantId} onChange={(e) => setRestaurantId(e.target.value)}>
          <option value="">Choose a restaurant</option>
          {choices.map((choice) => (
            <option key={choice.id} value={choice.id}>
              {choice.name} · {choice.cuisine}
            </option>
          ))}
        </select>
      </label>
      <label>
        Your name, as friends will see it
        <input required maxLength={30} value={name} onChange={(e) => setName(e.target.value)} />
      </label>
      <button type="submit" className="button" disabled={busy}>
        {busy ? "Starting..." : "Start group"}
      </button>
    </form>
  );
}

// ---------- After ordering, cancelling or expiry ----------

function FinishedGroup({ group }: { group: HostGroup }) {
  if (group.order) {
    return (
      <section className="group-finished">
        <Notice tone="info" title={`Your group order from ${group.restaurant.name} was placed`} />
        <OrderCard order={group.order} />
      </section>
    );
  }
  const why = group.status === "CANCELLED" ? "was cancelled" : "has expired";
  return <Notice tone="warning" title={`Your last group order from ${group.restaurant.name} ${why}`} />;
}

// ---------- An open group ----------

function OpenGroup({ group, busy, act }: { group: HostGroup; busy: boolean; act: Act }) {
  const [menu, setMenu] = useState<GroupMenuData | null>(null);
  const [link, setLink] = useState<string | null>(() => localStorage.getItem(linkKey(group.id)));
  const [copied, setCopied] = useState(false);
  const [preview, setPreview] = useState<{ data: GroupPreview; version: number } | null>(null);
  const [askAgain, setAskAgain] = useState(false);
  const [placeError, setPlaceError] = useState<string | null>(null);

  useEffect(() => {
    api.hostMenu(group.id).then(setMenu, () => setMenu({ dishes: [] }));
  }, [group.id]);

  const url = link ? joinLink(window.location.origin, link) : null;
  const hostMember = group.members.find((member) => member.is_host);
  // Any change after the preview makes it useless: the server would refuse it.
  const previewIsCurrent = preview !== null && preview.version === group.version;

  async function copy() {
    if (!url) return;
    await navigator.clipboard.writeText(url);
    setCopied(true);
  }

  async function place(confirmAgain: boolean) {
    if (!preview) return;
    setPlaceError(null);
    await act(async () => {
      try {
        return await api.placeGroup(group.id, preview.data.preview_id, confirmAgain);
      } catch (failure) {
        // Above Rs 2000: the server asks for a second, separate yes.
        if (failure instanceof ApiError && failure.code === "EXTRA_CONFIRMATION_REQUIRED") {
          setAskAgain(true);
          return;
        }
        throw failure;
      }
    });
  }

  return (
    <div className="group-layout">
      <section className="card" aria-labelledby="link-label">
        <h2 id="link-label" className="card-title">
          {group.restaurant.name}: share this link
        </h2>
        {url ? (
          <div className="group-link">
            <input readOnly value={url} aria-label="Group link" onFocus={(e) => e.target.select()} />
            <button type="button" className="button button-secondary button-small" onClick={copy}>
              {copied ? "Copied" : "Copy"}
            </button>
            {"share" in navigator && (
              <button
                type="button"
                className="button button-secondary button-small"
                onClick={() => navigator.share({ title: "Join my group order", url }).catch(() => {})}
              >
                Share
              </button>
            )}
          </div>
        ) : (
          <p className="muted small">This browser does not have the link. Make a new link to copy it.</p>
        )}
        <p className="muted small">
          Expires at {time(group.expires_at)} · {group.members.length} of {group.max_people} people
        </p>
        <button
          type="button"
          className="link-button small"
          disabled={busy}
          onClick={() =>
            act(async () => {
              const fresh = await api.newGroupLink(group.id);
              localStorage.setItem(linkKey(group.id), fresh.link_token);
              setLink(fresh.link_token);
              setCopied(false);
              return fresh.group;
            })
          }
        >
          New link (the old one stops working)
        </button>
      </section>

      <GroupList
        members={group.members}
        items={group.items}
        total={group.total}
        personNote={(member) => {
          const full = group.members.find((m) => m.id === member.id)!;
          return rulesLabel(full.diet, full.allergens);
        }}
        personAction={(member) =>
          member.is_host ? null : (
            <button
              type="button"
              className="link-button small"
              disabled={busy}
              onClick={() => act(() => api.removePerson(group.id, member.id))}
            >
              Remove {member.name}
            </button>
          )
        }
        itemActions={(item) => (
          <>
            {item.problems.length > 0 && <span className="error-text small">{item.problems.join(" ")}</span>}
            {item.member_id === hostMember?.id && (
              <button
                type="button"
                className="button button-secondary button-small"
                aria-label={`One more ${item.name}`}
                disabled={busy}
                onClick={() => act(() => api.hostSetItem(group.id, item.id, item.quantity + 1))}
              >
                +
              </button>
            )}
            <button
              type="button"
              className="button button-secondary button-small"
              aria-label={item.member_id === hostMember?.id ? `One less ${item.name}` : `Remove ${item.name} of ${item.member_name}`}
              disabled={busy}
              onClick={() => act(() => api.hostSetItem(group.id, item.id, item.member_id === hostMember?.id ? item.quantity - 1 : 0))}
            >
              {item.member_id === hostMember?.id ? "−" : "Remove"}
            </button>
          </>
        )}
      />

      <section className="card" aria-labelledby="host-menu-label">
        <h2 id="host-menu-label" className="card-title">
          Add for yourself
        </h2>
        {menu ? (
          <GroupMenu menu={menu} disabled={busy} onAdd={(dishId) => act(() => api.hostAddItem(group.id, dishId))} />
        ) : (
          <Loading label="Loading the menu" />
        )}
      </section>

      <section className="card" aria-labelledby="place-label">
        <h2 id="place-label" className="card-title">
          Order
        </h2>
        {previewIsCurrent ? (
          <GroupPreviewCard preview={preview.data} />
        ) : (
          preview && <p className="muted small">The list changed after your preview. Preview again.</p>
        )}
        {placeError && <p className="error-text">{placeError}</p>}
        <div className="button-row">
          {previewIsCurrent && !askAgain && (
            <button type="button" className="button" disabled={busy} onClick={() => place(false)}>
              Yes, place this order
            </button>
          )}
          {previewIsCurrent && askAgain && (
            <button type="button" className="button button-danger" disabled={busy} onClick={() => place(true)}>
              Yes, I confirm Rs {preview.data.total}
            </button>
          )}
          {!previewIsCurrent && (
            <button
              type="button"
              className="button"
              disabled={busy || group.items.length === 0}
              onClick={() =>
                act(async () => {
                  const data = await api.previewGroup(group.id);
                  setAskAgain(false);
                  setPreview({ data, version: group.version });
                })
              }
            >
              Preview order
            </button>
          )}
          <button
            type="button"
            className="button button-secondary"
            disabled={busy}
            onClick={() => {
              if (window.confirm("Cancel this group order? Nobody can add to it after this.")) {
                void act(() => api.cancelGroup(group.id));
              }
            }}
          >
            Cancel group
          </button>
        </div>
        {askAgain && previewIsCurrent && (
          <Notice tone="warning" title="This order needs a second yes">
            <ul>
              {preview.data.extra_confirmation_reasons.map((reason) => (
                <li key={reason}>{reason}</li>
              ))}
            </ul>
          </Notice>
        )}
      </section>
    </div>
  );
}

function GroupPreviewCard({ preview }: { preview: GroupPreview }) {
  return (
    <div className="group-preview">
      <ul className="line-items">
        {preview.items.map((item) => (
          <li key={`${item.person}-${item.dish_id}`}>
            <span>
              {item.quantity} x {item.name} <span className="muted small">for {item.person}</span>
            </span>
            <span className="price">Rs {item.line_total}</span>
          </li>
        ))}
      </ul>
      <dl className="facts">
        <div>
          <dt>Total</dt>
          <dd className="price">Rs {preview.total}</dd>
        </div>
        <div>
          <dt>Arrives in</dt>
          <dd>about {preview.eta_minutes} min</dd>
        </div>
        <div>
          <dt>To</dt>
          <dd>{preview.delivery_address ?? "Your profile address"}</dd>
        </div>
      </dl>
      <p className="muted small">{preview.budget_note}</p>
    </div>
  );
}
