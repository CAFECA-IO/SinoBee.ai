import { config } from "@/lib/config";
import { anchorAddress } from "@/lib/notary/chain";
import { notaryPublicKeys } from "@/lib/notary/keys";
import { ANCHOR_MAGIC, RECEIPT_TYPE } from "@/lib/notary/receipt";

export const dynamic = "force-dynamic";

/**
 * How to check a SinoBee notary receipt without trusting this site: the ed25519 keys receipts are signed with, and the
 * BorgChain wallet whose self-transactions carry each batch's Merkle root.
 */
export function GET() {
  return Response.json(
    {
      issuer: config.origin,
      receipt: { type: RECEIPT_TYPE, encoding: "canonical JSON (sorted keys, no whitespace), UTF-8", signature: "ed25519 over the receipt bytes, base64url" },
      keys: notaryPublicKeys().map((k) => ({ kid: k.keyId, alg: "ed25519", x: k.key, current: k.current })),
      anchor: {
        chain: "borgchain",
        chainId: config.notary.chainId,
        explorer: config.notary.explorer,
        from: config.notary.anchoring ? anchorAddress() : null,
        data: `${ANCHOR_MAGIC} ‖ uint64 batch ‖ bytes32 merkleRoot ‖ uint32 count`,
        leaf: "keccak256(abi.encode(bytes1 0x00, keccak256(receipt)))",
        node: "keccak256(abi.encode(bytes1 0x01, left, right)); a lone node is carried up",
      },
      lookup: `${config.origin}/api/notary/{code}`,
    },
    { headers: { "access-control-allow-origin": "*", "cache-control": "public, max-age=300" } },
  );
}
