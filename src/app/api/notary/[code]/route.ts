import { verification } from "@/lib/notary";

export const dynamic = "force-dynamic";

/** A receipt with its signature, Merkle proof and BorgChain batch (public: receipts hold hashes only) */
export async function GET(_req: Request, ctx: { params: Promise<{ code: string }> }) {
  const v = await verification((await ctx.params).code);
  const headers = { "access-control-allow-origin": "*", "cache-control": "no-store" };
  if (!v) return Response.json({ error: "no receipt with this code" }, { status: 404, headers });
  return Response.json(
    {
      receipt: v.receipt,
      receipt_text: v.text,
      signature: { alg: "ed25519", kid: v.keyId, value: v.signature, valid: v.signatureOk, key: v.publicKey },
      content_url: v.contentUrl,
      batch: v.batch && { ...v.batch, leaf: v.leaf, proof: v.proof, from: v.anchorAddress },
      anchoring_delay_hours: v.delayHours,
    },
    { headers },
  );
}
