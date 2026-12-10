import { Link } from "@/i18n/navigation";
import { formatCode } from "@/lib/boltchain/certificates";
import { certPath } from "@/lib/notary/paths";

/** Notary mark: a checked seal inside a hexagon (BorgChain witness) */
export function NotaryMark({ className = "h-4 w-4" }: { className?: string }) {
  return (
    <svg viewBox="0 0 24 24" className={className} aria-hidden="true" fill="none" stroke="currentColor" strokeWidth="1.8" strokeLinejoin="round" strokeLinecap="round">
      <path d="M12 2.5 20.2 7.2v9.6L12 21.5 3.8 16.8V7.2z" />
      <path d="m8.4 12.2 2.4 2.4 4.8-5" />
    </svg>
  );
}

/** "BORGCHAIN · XXXX-XXXX-XXXX-XXXX" — opens the receipt's public verify page on this site */
export function NotaryBadge({ code, title, className = "" }: { code: string; title: string; className?: string }) {
  return (
    <Link
      href={certPath(code)}
      title={title}
      data-notary={code}
      className={`inline-flex items-center gap-1.5 rounded-full border border-accent/50 bg-accent-soft py-0.5 pl-1.5 pr-2.5 text-xs font-semibold text-accent transition hover:border-accent hover:bg-accent hover:text-accent-ink ${className}`}
    >
      <NotaryMark />
      <span className="tracking-wider">BORGCHAIN</span>
      <span className="font-mono font-normal opacity-80">{formatCode(code)}</span>
    </Link>
  );
}
