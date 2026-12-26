// A tiny router: the page lives in the URL hash ("#/orders"), so the server
// only ever serves index.html and the back button just works.
import { useEffect, useState } from "react";

export type Route = "chat" | "orders" | "profile" | "connect" | "group" | "join";
const ROUTES: Route[] = ["chat", "orders", "profile", "connect", "group"];

function readRoute(): Route {
  const name = window.location.hash.replace(/^#\/?/, "");
  if (name.startsWith("join/")) return "join"; // a friend's group link: "#/join/<token>"
  return ROUTES.find((route) => route === name) ?? "chat";
}

// The token of a group link ("#/join/<token>"). It sits in the hash, so the
// browser never sends it to the server in a URL.
export function joinTokenFromHash(hash: string): string {
  return hash.replace(/^#\/?join\//, "");
}

// The link a host shares.
export function joinLink(origin: string, token: string): string {
  return `${origin}/#/join/${token}`;
}

export function useRoute(): Route {
  const [route, setRoute] = useState(readRoute);
  useEffect(() => {
    const onChange = () => setRoute(readRoute());
    window.addEventListener("hashchange", onChange);
    return () => window.removeEventListener("hashchange", onChange);
  }, []);
  return route;
}

export function goTo(route: Route): void {
  window.location.hash = `#/${route}`;
}
