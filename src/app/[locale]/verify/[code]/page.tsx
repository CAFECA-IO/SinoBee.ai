import { getTranslations, setRequestLocale } from "next-intl/server";
import { notFound } from "next/navigation";
import { Link } from "@/i18n/navigation";
import { formatCode } from "@/lib/boltchain/certificates";
import { verification } from "@/lib/notary";
import { addressUrl } from "@/lib/notary/chain";
import { NotaryMark } from "@/components/notary-badge";
import { NotaryFileCheck } from "@/components/notary-file-check";
import { LocalDate } from "@/components/date";
import { CopyButton } from "@/components/copy-button";

export const dynamic = "force-dynamic";

export async function generateMetadata({ params }: { params: Promise<{ locale: string; code: string }> }) {
  const { locale, code } = await params;
  const t = await getTranslations({ locale, namespace: "verify" });
  return { title: `${t("title")} ${decodeURIComponent(code).toUpperCase()}`, robots: { index: false } };
}

const size = (n: number) => (n >= 1e6 ? `${(n / 1e6).toFixed(1)} MB` : n >= 1e3 ? `${(n / 1e3).toFixed(1)} KB` : `${n} B`);

function Row({ k, children }: { k: string; children: React.ReactNode }) {
  return (
    <div className="grid gap-1 py-2 sm:grid-cols-[160px_1fr]">
      <dt className="text-muted">{k}</dt>
      <dd className="min-w-0 break-all">{children}</dd>
    </div>
  );
}

export default async function VerifyPage({ params }: { params: Promise<{ locale: string; code: string }> }) {
  const { locale, code } = await params;
  setRequestLocale(locale);
  const t = await getTranslations("verify");
  const v = await verification(decodeURIComponent(code));
  if (!v) notFound();
  const r = v.receipt;
  const b = v.batch;
  const anchored = b?.status === "anchored";
  const state = !v.signatureOk ? "bad" : anchored ? "anchored" : v.delayHours != null ? "late" : "waiting";
  const tone = { bad: "border-err/40 bg-err-soft text-err", anchored: "border-ok/40 bg-accent-soft text-ok", late: "border-warn/40 bg-warn-soft text-warn", waiting: "border-line bg-panel text-muted" }[state];

  return (
    <div className="container-x max-w-3xl space-y-6 py-12">
      <nav className="text-sm text-muted"><Link href="/verify" className="hover:text-accent">{t("title")}</Link> / <span className="font-mono text-ink">{formatCode(r.code)}</span></nav>

      <header className="space-y-4">
        <div className="flex items-center gap-2 text-accent"><NotaryMark className="h-6 w-6" /><span className="text-sm font-semibold tracking-wider">BORGCHAIN</span></div>
        <h1 className="h1 break-all font-mono !text-2xl sm:!text-3xl">{formatCode(r.code)}</h1>
        <div className={`rounded-2xl border p-4 text-sm ${tone}`} role="status">
          <p className="font-semibold">{t(`state.${state}`, { h: v.delayHours ?? 0, seq: b?.seq ?? 0 })}</p>
          <p className="mt-1 text-ink/80">{t(`stateHelp.${state}`)}</p>
        </div>
      </header>

      <section className="card p-5 text-sm">
        <h2 className="h3 mb-2">{t("receipt")}</h2>
        <dl className="divide-y divide-line">
          <Row k={t("kind")}>{t.has(`type.${v.targetType}`) ? t(`type.${v.targetType}`) : v.targetType}</Row>
          <Row k={t("signedAt")}><LocalDate value={r.issuedAt} /></Row>
          <Row k={t("issuer")}><span className="font-mono">{r.issuer}</span></Row>
          <Row k={t("signature")}>
            <span className={v.signatureOk ? "text-ok" : "text-err"}>{v.signatureOk ? t("sigOk") : t("sigBad")}</span>{" "}
            <span className="font-mono text-xs text-muted">ed25519 · {v.keyId}</span>
          </Row>
          {r.legacy && (
            <Row k={t("legacy")}>
              {t("legacyText", { chain: r.legacy.chainId })}
              {r.legacy.issuedAt && <> · <LocalDate value={r.legacy.issuedAt} /></>}
              {r.legacy.txHash && <div className="font-mono text-xs text-muted">{r.legacy.txHash}</div>}
            </Row>
          )}
          {v.contentUrl && (
            <Row k={t("content")}><a className="text-accent underline" href={v.contentUrl}>{t("contentLink")}</a></Row>
          )}
        </dl>
      </section>

      <section className="card space-y-4 p-5 text-sm">
        <div>
          <h2 className="h3">{t("files", { n: r.files.length })}</h2>
          <p className="text-xs text-muted">{t("filesHelp")}</p>
        </div>
        <ol className="space-y-2">
          {r.files.map((f, i) => (
            <li key={i} className="rounded-xl border border-line px-3 py-2">
              <div className="flex justify-between gap-2 text-xs text-muted"><span>#{i + 1}</span><span>{size(f.size)}</span></div>
              <div className="break-all font-mono text-xs">SHA-256 {f.sha256.slice(2)}</div>
            </li>
          ))}
        </ol>
        <NotaryFileCheck files={r.files.map((f) => ({ sha256: f.sha256, size: f.size }))} />
      </section>

      <section className="card p-5 text-sm">
        <h2 className="h3 mb-2">{t("chain")}</h2>
        {b ? (
          <dl className="divide-y divide-line">
            <Row k={t("batch")}>#{b.seq} · {t("batchCount", { n: b.count })}</Row>
            <Row k={t("batchRoot")}><span className="font-mono text-xs">{b.root}</span></Row>
            <Row k={t("tx")}>
              {b.txHash && b.txUrl ? <a className="font-mono text-xs text-accent" href={b.txUrl} target="_blank" rel="noopener">{b.txHash}</a> : <span className="text-muted">{t("txWaiting")}</span>}
            </Row>
            {b.blockNumber && <Row k={t("block")}><span className="font-mono">{b.blockNumber}</span>{b.anchoredAt && <> · <LocalDate value={b.anchoredAt} /></>}</Row>}
            <Row k={t("network")}>BorgChain · chain {b.chainId}</Row>
            {v.anchorAddress && <Row k={t("from")}><a className="font-mono text-xs text-accent" href={addressUrl(v.anchorAddress)} target="_blank" rel="noopener">{v.anchorAddress}</a></Row>}
          </dl>
        ) : (
          <p className="text-muted">{t("noBatch")}</p>
        )}
      </section>

      <details className="card p-5 text-sm">
        <summary className="h3 cursor-pointer">{t("tech")}</summary>
        <div className="mt-4 space-y-4">
          <p className="text-xs text-muted">{t("techHelp")}</p>
          <div>
            <div className="mb-1 flex items-center justify-between"><span className="font-semibold">{t("receiptText")}</span><CopyButton text={v.text} label={t("copy")} done={t("copied")} /></div>
            <pre className="max-h-64 overflow-auto rounded-xl bg-code p-3 font-mono text-[11px] leading-relaxed whitespace-pre-wrap break-all">{v.text}</pre>
          </div>
          <dl className="divide-y divide-line">
            <Row k={t("sigValue")}><span className="font-mono text-xs">{v.signature}</span></Row>
            <Row k={t("publicKey")}><span className="font-mono text-xs">{v.publicKey ?? "—"}</span></Row>
            {v.leaf && <Row k={t("leaf")}><span className="font-mono text-xs">{v.leaf}</span></Row>}
            {v.proof.length > 0 && (
              <Row k={t("proof")}>
                <ol className="space-y-1 font-mono text-xs">{v.proof.map((p, i) => <li key={i}>{p.left ? "L" : "R"} {p.hash}</li>)}</ol>
              </Row>
            )}
          </dl>
          <p className="text-xs text-muted">
            <a className="text-accent" href={`/api/notary/${r.code}`}>JSON</a> · <a className="text-accent" href="/.well-known/sinobee-notary.json">sinobee-notary.json</a>
          </p>
        </div>
      </details>
    </div>
  );
}
