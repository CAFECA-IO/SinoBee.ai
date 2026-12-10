import { getTranslations } from "next-intl/server";
import { db } from "@/lib/db";
import { config } from "@/lib/config";
import { storageStatus } from "@/lib/boltchain/keeper";
import { notaryStatus } from "@/lib/notary";
import { addressUrl, txUrl } from "@/lib/notary/chain";
import { Link } from "@/i18n/navigation";
import { Banner, Empty, KV, PageHead, Tag } from "@/components/admin/kit";

const bytes = (n: number) => (n >= 1e9 ? `${(n / 1e9).toFixed(1)} GB` : n >= 1e6 ? `${(n / 1e6).toFixed(1)} MB` : n >= 1e3 ? `${(n / 1e3).toFixed(1)} KB` : `${n} B`);

export async function StorageStatus() {
  const t = await getTranslations("admin.st");
  const ta = await getTranslations("admin");
  const [s, n] = await Promise.all([storageStatus(), notaryStatus()]);
  const failing = await db.storageObject.findMany({ where: { error: { not: null }, status: { in: ["PENDING", "STORED"] } }, orderBy: { updatedAt: "desc" }, take: 20 });
  const bolt = (wei?: string) => (wei ? (Number(BigInt(wei) / 10n ** 12n) / 1e6).toFixed(4) : "—");
  const waitedH = n.oldestWaiting ? (Date.now() - new Date(n.oldestWaiting).getTime()) / 3600_000 : 0;
  const late = waitedH * 60 > config.notary.batchMinutes + 30;
  return (
    <div className="space-y-4">
      <PageHead title={ta("tab.storage")}>
        <Tag tone={n.anchoring ? "ok" : n.enabled ? "warn" : "muted"}>{n.anchoring ? t("nOn") : n.enabled ? t("nSignOnly") : t("offShort")}</Tag>
      </PageHead>

      {"low" in n && n.low && <Banner tone="warn" title={t("nLow")} action={<Link className="btn-ghost !py-1.5" href="/admin?tab=services&id=notary">{t("setUp")}</Link>} />}
      {n.error && <Banner tone="err" title={t("error")}>{n.error}</Banner>}
      {late && <Banner tone="warn" title={t("nLate", { h: Math.floor(waitedH) })}>{t("nLateHelp")}</Banner>}

      <section className="card p-4 text-sm">
        <h2 className="h3 mb-3">{t("nTitle")}</h2>
        <KV
          rows={[
            [t("nNetwork"), <span key="c" className="font-mono">BorgChain · {n.chainId}</span>],
            ...("wallet" in n && n.wallet ? ([[t("nWallet"), <a key="w" className="break-all font-mono text-accent" href={addressUrl(n.wallet)} target="_blank" rel="noopener">{n.wallet}</a>], [t("balance"), <span key="b" className="font-mono">{bolt("balance" in n ? n.balance : undefined)} nanite</span>]] as [string, React.ReactNode][]) : []),
            [t("nKey"), <span key="k" className="font-mono">{n.keyId ?? "—"}</span>],
            [t("nReceipts"), <span key="r" className="font-mono">{n.anchors.map((g) => `${t.has(`anchor.${g.status}`) ? t(`anchor.${g.status}`) : g.status} ${g.n}`).join(" · ") || "0"}</span>],
            [t("nBatches"), <span key="bt" className="font-mono">{n.batches.map((g) => `${t.has(`batch.${g.status}`) ? t(`batch.${g.status}`) : g.status} ${g.n}`).join(" · ") || "0"}</span>],
            [t("nLast"), n.lastAnchored?.txHash ? <a key="l" className="break-all font-mono text-accent" href={txUrl(n.lastAnchored.txHash)} target="_blank" rel="noopener">#{n.lastAnchored.seq} · {n.lastAnchored.txHash}</a> : <span key="l" className="text-muted">—</span>],
          ]}
        />
        <p className="mt-3 text-xs text-muted">{t("nHelp")}</p>
      </section>

      <section className="card p-4 text-sm">
        <div className="mb-2 flex items-center justify-between gap-2">
          <h2 className="h3">{t("bTitle")}</h2>
          <Tag tone={s.enabled ? "ok" : "muted"}>{s.enabled ? t("on") : t("bPaused")}</Tag>
        </div>
        <p className="text-muted">{s.enabled ? t("bOnHelp") : s.onChainOnly ? t("bHome", { n: s.onChainOnly }) : t("bPausedHelp")}</p>
        {s.enabled && "wallet" in s && (
          <div className="mt-3">
            <KV rows={[[t("wallet"), <span key="w" className="break-all font-mono">{s.wallet}</span>], [t("balance"), <span key="b" className="font-mono">{bolt(s.balance)} BOLT</span>], [t("epoch"), <span key="e" className="font-mono">{s.epoch}</span>]]} />
          </div>
        )}
        {"error" in s && s.error && <p className="mt-2 text-err">{s.error}</p>}
      </section>

      <section className="card overflow-hidden text-sm">
        <h2 className="h3 border-b border-line px-4 py-3">{t("objects")}</h2>
        {s.groups.length === 0 ? (
          <div className="p-4"><Empty>{t("noObjects")}</Empty></div>
        ) : (
          <table className="w-full">
            <tbody>
              {s.groups.map((g) => (
                <tr key={g.status} className="border-b border-line last:border-0"><td className="px-4 py-2">{t.has(`status.${g.status}`) ? t(`status.${g.status}`) : g.status}</td><td className="px-4 py-2 text-right font-mono">{g._count._all}</td><td className="px-4 py-2 text-right font-mono text-muted">{bytes(Number(g._sum.size ?? 0))}</td></tr>
              ))}
            </tbody>
          </table>
        )}
      </section>
      {failing.length > 0 && (
        <section className="card overflow-hidden text-sm">
          <h2 className="h3 border-b border-line px-4 py-3">{t("errors")}</h2>
          <ul className="divide-y divide-line">
            {failing.map((o) => <li key={o.key} className="px-4 py-2"><span className="break-all font-mono text-xs">{o.key}</span> <span className="text-err">{o.error}</span></li>)}
          </ul>
        </section>
      )}
    </div>
  );
}
