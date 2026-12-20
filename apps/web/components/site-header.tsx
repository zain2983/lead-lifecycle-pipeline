/** The project pages' header: the name and five links. The demo sites and the console have their own. */
const LINKS = [
  { href: "/", label: "Overview" },
  { href: "/case-studies/agent", label: "Agent" },
  { href: "/case-studies/conversions", label: "Conversions" },
  { href: "/status", label: "Status" },
  { href: "/sites/saas", label: "Demo" },
] as const;

export function SiteHeader({ current }: { current?: (typeof LINKS)[number]["href"] }) {
  return (
    <header className="site-header">
      <div className="bar">
        <a href="/" className="brand" aria-label="Lead lifecycle pipeline, home">
          <span className="brand-mark" aria-hidden="true">
            <i />
            <i />
            <i />
          </span>
          Lead lifecycle pipeline
        </a>
        <nav aria-label="Pages">
          {LINKS.map((link) => (
            <a
              key={link.href}
              href={link.href}
              aria-current={link.href === current ? "page" : undefined}
            >
              {link.label}
            </a>
          ))}
        </nav>
      </div>
    </header>
  );
}
