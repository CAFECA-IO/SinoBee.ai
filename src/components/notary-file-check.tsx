"use client";

import { useState } from "react";
import { useTranslations } from "next-intl";

type Expected = { sha256: string; size: number };
type Row = { name: string; size: number; sha256: string; match: number | null };

const hex = (b: ArrayBuffer) => "0x" + [...new Uint8Array(b)].map((x) => x.toString(16).padStart(2, "0")).join("");

/** Checks files against a receipt in the browser: nothing is uploaded, only SHA-256 is computed locally */
export function NotaryFileCheck({ files }: { files: Expected[] }) {
  const t = useTranslations("verify");
  const [rows, setRows] = useState<Row[]>([]);
  const [busy, setBusy] = useState(false);
  const [over, setOver] = useState(false);

  async function check(list: FileList | null) {
    if (!list?.length) return;
    setBusy(true);
    const out: Row[] = [];
    for (const f of Array.from(list)) {
      const sha256 = hex(await crypto.subtle.digest("SHA-256", await f.arrayBuffer()));
      const i = files.findIndex((e) => e.sha256.toLowerCase() === sha256 && e.size === f.size);
      out.push({ name: f.name, size: f.size, sha256, match: i < 0 ? null : i });
    }
    setRows(out);
    setBusy(false);
  }

  return (
    <div className="space-y-3">
      <label
        onDragOver={(e) => (e.preventDefault(), setOver(true))}
        onDragLeave={() => setOver(false)}
        onDrop={(e) => (e.preventDefault(), setOver(false), void check(e.dataTransfer.files))}
        className={`flex cursor-pointer flex-col items-center gap-1 rounded-xl border-2 border-dashed px-4 py-6 text-center text-sm transition ${over ? "border-accent bg-accent-soft" : "border-line hover:border-accent"}`}
      >
        <span className="font-semibold">{busy ? t("checking") : t("dropTitle")}</span>
        <span className="text-xs text-muted">{t("dropHelp")}</span>
        <input type="file" multiple className="sr-only" onChange={(e) => void check(e.target.files)} />
      </label>
      {rows.length > 0 && (
        <ul className="space-y-2" aria-live="polite">
          {rows.map((r, i) => (
            <li key={i} className={`rounded-xl border px-3 py-2 text-sm ${r.match != null ? "border-ok/40 bg-accent-soft" : "border-err/40 bg-err-soft"}`}>
              <div className="flex flex-wrap items-baseline justify-between gap-2">
                <span className="min-w-0 break-all font-medium">{r.name}</span>
                <span className={r.match != null ? "text-ok" : "text-err"}>{r.match != null ? t("matchFile", { n: r.match + 1 }) : t("noMatch")}</span>
              </div>
              <div className="break-all font-mono text-[11px] text-muted">{r.sha256}</div>
            </li>
          ))}
        </ul>
      )}
    </div>
  );
}
