// A tiny router: the page lives in the URL hash ("#/orders"), so the server
// only ever serves index.html and the back button just works.
import { useEffect, useState } from "react";

export type Route = "chat" | "orders" | "profile" | "connect";
const ROUTES: Route[] = ["chat", "orders", "profile", "connect"];

function readRoute(): Route {
  const name = window.location.hash.replace(/^#\/?/, "");
  return ROUTES.find((route) => route === name) ?? "chat";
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
