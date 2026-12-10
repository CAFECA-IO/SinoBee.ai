import { getTranslations, setRequestLocale } from "next-intl/server";
import { redirect } from "@/i18n/navigation";
import { decodeCode, encodeCode, formatCode } from "@/lib/boltchain/certificates";
import { NotaryMark } from "@/components/notary-badge";

export const dynamic = "force-dynamic";

export async function generateMetadata({ params }: { params: Promise<{ locale: string }> }) {
  const t = await getTranslations({ locale: (await params).locale, namespace: "verify" });
  return { title: t("title") };
}

export default async function VerifyIndex({ params, searchParams }: { params: Promise<{ locale: string }>; searchParams: Promise<{ code?: string }> }) {
  const { locale } = await params;
  setRequestLocale(locale);
  const t = await getTranslations("verify");
  const q = (await searchParams).code?.trim();
  const hex = q ? decodeCode(q) : null;
  if (hex) redirect({ href: `/verify/${formatCode(encodeCode(hex))}`, locale });
  return (
    <div className="container-x max-w-2xl space-y-8 py-12">
      <header className="space-y-3">
        <div className="flex items-center gap-2 text-accent"><NotaryMark className="h-6 w-6" /><span className="text-sm font-semibold tracking-wider">BORGCHAIN</span></div>
        <h1 className="h1">{t("title")}</h1>
        <p className="text-muted">{t("lead")}</p>
      </header>
      <form className="card flex flex-col gap-3 p-5 sm:flex-row" action="">
        <label className="sr-only" htmlFor="code">{t("codeLabel")}</label>
        <input id="code" name="code" className="input font-mono uppercase" placeholder="XXXX-XXXX-XXXX-XXXX" defaultValue={q ?? ""} autoComplete="off" required />
        <button className="btn-primary shrink-0" type="submit">{t("lookUp")}</button>
      </form>
      {q && !hex && <p className="text-sm text-err">{t("badCode")}</p>}
      <section className="space-y-3">
        <h2 className="h3">{t("howTitle")}</h2>
        <ol className="list-decimal space-y-2 pl-5 text-sm text-muted">
          <li>{t("how1")}</li>
          <li>{t("how2")}</li>
          <li>{t("how3")}</li>
        </ol>
        <p className="text-xs text-muted">
          {t("keysAt")} <a className="font-mono text-accent" href="/.well-known/sinobee-notary.json">/.well-known/sinobee-notary.json</a>
        </p>
      </section>
    </div>
  );
}
