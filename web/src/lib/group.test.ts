// The group pages' small helpers and the group link in the URL hash.
import { createElement } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { describe, expect, it, vi } from "vitest";
import { api, setUnauthorizedHandler } from "../api.js";
import { GroupList } from "../components/GroupList.js";
import { allowedFirst, byPerson, groupProblem, isClosed, needsLiveUpdates, rulesLabel } from "./group.js";
import { joinLink, joinTokenFromHash } from "./route.js";

const item = (id: number, member_id: number, line_total: number) => ({
  id,
  member_id,
  member_name: "",
  dish_id: "D1",
  name: "Idli",
  quantity: 1,
  unit_price: line_total,
  line_total,
});

describe("group link", () => {
  it("puts the token in the hash, which the browser never sends to the server", () => {
    const link = joinLink("https://twiggy.example", "abc_DEF-123");
    expect(link).toBe("https://twiggy.example/#/join/abc_DEF-123");
    expect(joinTokenFromHash(new URL(link).hash)).toBe("abc_DEF-123");
  });
});

describe("clear states", () => {
  it("has words for a wrong or expired link, a full group, a finished order and a removed person", () => {
    expect(groupProblem("LINK_NOT_VALID")?.title).toBe("This link is not valid");
    expect(groupProblem("LINK_EXPIRED")?.title).toBe("This link has expired");
    expect(groupProblem("GROUP_FULL")?.title).toBe("This group is full");
    expect(groupProblem("GROUP_FINISHED")?.title).toBe("This group order is finished");
    expect(groupProblem("GUEST_REMOVED")?.title).toBe("You were removed from this group");
    expect(groupProblem("SOMETHING_ELSE")).toBeNull();
  });
});

describe("live updates", () => {
  it("only while the list can change or the order is on its way", () => {
    expect(needsLiveUpdates({ status: "OPEN", expired: false, order: null })).toBe(true);
    expect(needsLiveUpdates({ status: "OPEN", expired: true, order: null })).toBe(false);
    expect(needsLiveUpdates({ status: "CANCELLED", expired: false, order: null })).toBe(false);
    expect(needsLiveUpdates({ status: "ORDERED", expired: false, order: { status: "PREPARING" } })).toBe(true);
    expect(needsLiveUpdates({ status: "ORDERED", expired: true, order: { status: "DELIVERED" } })).toBe(false);
    expect(isClosed({ status: "ORDERED", expired: false })).toBe(true);
  });
});

describe("byPerson and rulesLabel", () => {
  it("lists every person with their items and subtotal, people with nothing too", () => {
    const members = [
      { id: 1, name: "Asha", is_host: true },
      { id: 2, name: "Ravi", is_host: false },
      { id: 3, name: "Sita", is_host: false },
    ];
    const people = byPerson(members, [item(10, 2, 90), item(11, 1, 272), item(12, 2, 60)]);
    expect(people.map((p) => [p.member.name, p.items.length, p.subtotal])).toEqual([
      ["Asha", 1, 272],
      ["Ravi", 2, 150],
      ["Sita", 0, 0],
    ]);
  });

  it("says each person's rules in plain words (the host's page only)", () => {
    expect(rulesLabel("veg", ["peanut", "tree_nut"])).toBe("Veg · no peanut, tree nut");
    expect(rulesLabel("nonveg", [])).toBe("Non-veg");
    expect(rulesLabel(null, [])).toBe("Diet not set");
  });
});

describe("a friend's page", () => {
  it("a friend's 401 (removed) never logs out a Twiggy account open in the same browser", async () => {
    const loggedOut = vi.fn();
    setUnauthorizedHandler(loggedOut);
    const removed = new Response(JSON.stringify({ error: "You were removed from this group.", code: "GUEST_REMOVED" }), {
      status: 401,
      headers: { "content-type": "application/json" },
    });
    vi.stubGlobal("fetch", vi.fn(async () => removed.clone()));
    try {
      await expect(api.guestState()).rejects.toMatchObject({ code: "GUEST_REMOVED" });
      await expect(api.lookupGroupLink("x")).rejects.toMatchObject({ status: 401 });
      expect(loggedOut).not.toHaveBeenCalled();
      await expect(api.profile()).rejects.toMatchObject({ status: 401 }); // a normal call still does
      expect(loggedOut).toHaveBeenCalledTimes(1);
    } finally {
      vi.unstubAllGlobals();
    }
  });

  it("shows names as plain text, never as HTML", () => {
    const html = renderToStaticMarkup(
      createElement(GroupList, {
        members: [{ id: 1, name: "<img src=x onerror=alert(1)>", is_host: false }],
        items: [item(1, 1, 90)],
        total: 90,
      }),
    );
    expect(html).toContain("&lt;img src=x onerror=alert(1)&gt;");
    expect(html).not.toContain("<img");
  });
});

describe("allowedFirst", () => {
  it("puts the dishes a person can order first, blocked ones below, each in the same order as before", () => {
    const dish = (id: string, allowed: boolean) => ({ id, name: id, veg_type: "veg", spice_level: 1, price: 90, allowed, reasons: [] });
    const sorted = allowedFirst([dish("A", false), dish("B", true), dish("C", false), dish("D", true)]);
    expect(sorted.map((d) => d.id)).toEqual(["B", "D", "A", "C"]);
  });
});
