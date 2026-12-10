import { formatCode } from "../boltchain/certificates";

/** Path of a receipt's public verify page (client-safe: no server imports) */
export const certPath = (code: string) => `/verify/${formatCode(code)}`;
