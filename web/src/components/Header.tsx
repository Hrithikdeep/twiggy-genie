// The top bar: name, pages and log out.
import type { Route } from "../lib/route.js";

const LINKS: { route: Route; label: string }[] = [
  { route: "chat", label: "Chat" },
  { route: "group", label: "Group order" },
  { route: "orders", label: "Orders" },
  { route: "profile", label: "Profile" },
  { route: "connect", label: "Connect" },
];

export function Header({ route, onLogout }: { route: Route; onLogout: () => void }) {
  return (
    <header className="header">
      <a className="brand" href="#/chat">
        <img src="/favicon.svg" alt="" width="24" height="24" />
        Twiggy Genie
      </a>
      <nav aria-label="Main">
        <ul className="nav">
          {LINKS.map((link) => (
            <li key={link.route}>
              <a href={`#/${link.route}`} aria-current={route === link.route ? "page" : undefined}>
                {link.label}
              </a>
            </li>
          ))}
        </ul>
      </nav>
      <button type="button" className="link-button logout" onClick={onLogout}>
        Log out
      </button>
    </header>
  );
}
