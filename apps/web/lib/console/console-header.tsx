/** The operator console's bar: its three pages. Every console page asks for the admin passcode. */
const LINKS = [
  { href: "/console/approvals", label: "Approvals" },
  { href: "/console/dlq", label: "Dead letters" },
  { href: "/console/corrections", label: "Corrections" },
] as const;

export function ConsoleHeader({ current }: { current?: (typeof LINKS)[number]["href"] }) {
  return (
    <header className="console-header">
      <div className="bar">
        <span className="brand">
          Operator console <small>synthetic data</small>
        </span>
        <nav aria-label="Console pages">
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
