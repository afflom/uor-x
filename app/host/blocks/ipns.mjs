// IPNS records as the IPNS Record spec (specs.ipfs.tech/ipns/ipns-record, 28 February 2025) has them written, and as
// verdant-x writes them (src/verdant/verdantWireCrypto.ts, buildSignedIpnsV2Record and encodeInlineIdentityCidPath),
// and the room a record leaves for bytes carried in its value, derived from those two and nothing else.
//
// A record (§5.2) is the protobuf IpnsEntry with signatureV2 (field 8) and data (field 9). The data is the DAG-CBOR map
// of Value, Validity, ValidityType, Sequence and TTL, keys sorted length first; the signature is over "ipns-signature:"
// and the data. With an Ed25519 key the public key is inlined in the name and pubKey (field 7) is left out (§4.1.6,
// §5.2), and since V1 signatures are no longer used to validate (§5.2.1) no V1 field is written: a V2-only record,
// verdant-x's. Value is a content path (§4.1.1): `/ipfs/<CID>`. verdant-x carries bytes in a record by making that CID
// an identity CID of them (raw codec, identity multihash), written in base32 multibase, so a byte of payload costs
// 8/5 of a character of value: the encoding expansion the room below accounts for exactly.
//
// The room is the largest payload n whose record fits the spec's size limit (§4.2.1, 10 KiB) when every field the
// publisher chooses takes its largest encoding: Sequence and TTL are uint64 (§4.1.4, §4.1.5), so 2^64 − 1; Validity
// is the RFC 3339 timestamp with nanoseconds in UTC, as long as the spec's own example (§4.1.3); ValidityType is 0, the
// only type (§4.1.2); the signature is Ed25519's 64 bytes (RFC 8032 §5.1.6, the key type §2.1 makes mandatory).
import {
  BASE32_PREFIX, CBOR_BYTES, CBOR_UINT, IDENTITY, RAW, base32Length, cborHead, cborString, cidLength, cidText, concat,
  dagCborMap, identityCidBytes, protobufBytes, protobufBytesLength,
} from "./multiformats.mjs";

const encoder = new TextEncoder();
const KIB = 1024;

/** §4.2.1: implementations MUST support a serialized IpnsEntry of up to 10 KiB. */
export const IPNS_RECORD_LIMIT = 10 * KIB;
// §4.2: IpnsEntry's field numbers.
const SIGNATURE_V2_FIELD = 8;
const DATA_FIELD = 9;
// RFC 8032 §5.1.6: an Ed25519 signature is 64 octets.
export const ED25519_SIGNATURE_LEN = 64;
// §5.2: the bytes signed are this prefix and then the data.
const SIGNATURE_PREFIX = encoder.encode("ipns-signature:");
// §4.1.2: ValidityType 0, EOL: Validity is the record's expiry.
const VALIDITY_EOL = 0;
// §4.1.3: Validity is "an ASCII string that follows notation from [rfc3339] (1970-01-01T00:00:00.000000001Z)".
const VALIDITY_EXAMPLE = "1970-01-01T00:00:00.000000001Z";
// §4.1.4, §4.1.5: Sequence and TTL are uint64.
const UINT64_MAX = 2n ** 64n - 1n;
// §4.1.1: an immutable IPFS path, the namespace a value names a CID under.
const IPFS_NAMESPACE = "/ipfs/";
// RFC 3339 §5.6 time-secfrac, carried to nanoseconds (§4.1.3): nine digits after the point.
const NANO_DIGITS = 9;
const NANOS_PER_MILLI = 10 ** 6;

/** The DAG-CBOR data of a record (§5.2): `value` the path's bytes, `validity` RFC 3339 text, `sequence` and `ttl` (nanoseconds) whole. */
export function recordData({ value, validity, sequence, ttl }) {
  return dagCborMap({
    TTL: cborHead(CBOR_UINT, ttl),
    Value: cborString(CBOR_BYTES, value),
    Sequence: cborHead(CBOR_UINT, sequence),
    Validity: cborString(CBOR_BYTES, encoder.encode(validity)),
    ValidityType: cborHead(CBOR_UINT, VALIDITY_EOL),
  });
}

/** The bytes a record's signature is over (§5.2): the prefix and the data. */
export const signingInput = (data) => concat([SIGNATURE_PREFIX, data]);

/**
 * A V2-only IPNS record for an Ed25519 name: `sign(bytes)` gives the 64-byte Ed25519 signature of the name's key. The
 * record is refused when it passes the spec's limit (§5.2's last step).
 */
export function ipnsRecord({ value, validity, sequence, ttl, sign }) {
  const data = recordData({ value, validity, sequence, ttl });
  const signature = sign(signingInput(data));
  if (signature.length !== ED25519_SIGNATURE_LEN) throw new Error(`an Ed25519 signature is ${ED25519_SIGNATURE_LEN} bytes, not ${signature.length}`);
  const record = concat([protobufBytes(SIGNATURE_V2_FIELD, signature), protobufBytes(DATA_FIELD, data)]);
  if (record.length > IPNS_RECORD_LIMIT) throw new Error(`an IPNS record of ${record.length} bytes passes the ${IPNS_RECORD_LIMIT}-byte limit`);
  return record;
}

/** `date` as §4.1.3's Validity: RFC 3339 in UTC, to nanoseconds. */
export function validityOf(date) {
  const two = (n) => String(n).padStart(2, "0");
  const fraction = String(date.getUTCMilliseconds() * NANOS_PER_MILLI).padStart(NANO_DIGITS, "0");
  return `${date.getUTCFullYear()}-${two(date.getUTCMonth() + 1)}-${two(date.getUTCDate())}` +
    `T${two(date.getUTCHours())}:${two(date.getUTCMinutes())}:${two(date.getUTCSeconds())}.${fraction}Z`;
}

/** A value that points at the CID `cid` (text): `/ipfs/<cid>`. */
export const pointerValue = (cid) => encoder.encode(IPFS_NAMESPACE + cid);
/** A value that carries `bytes` themselves, as verdant-x writes one: `/ipfs/` and the identity CID of the bytes. */
export const inlineValue = (bytes) => encoder.encode(IPFS_NAMESPACE + cidText(identityCidBytes(bytes)));
/** The bytes of `inlineValue` for a payload of `length` bytes: the namespace, the multibase prefix, the CID in base32. */
export const inlineValueLength = (length) =>
  encoder.encode(IPFS_NAMESPACE + BASE32_PREFIX).length + base32Length(cidLength(RAW, IDENTITY, length));

// The data with every chosen field at its largest and an empty value: the rest of a record's data is the value's own
// CBOR head and bytes.
const WORST_DATA_BUT_VALUE = recordData({ value: new Uint8Array(0), validity: VALIDITY_EXAMPLE, sequence: UINT64_MAX, ttl: UINT64_MAX }).length -
  cborHead(CBOR_BYTES, 0).length;

/** The largest a record with a value of `length` bytes can be: every chosen field at its largest encoding. */
export function recordLength(length) {
  const data = WORST_DATA_BUT_VALUE + cborHead(CBOR_BYTES, length).length + length;
  return protobufBytesLength(SIGNATURE_V2_FIELD, ED25519_SIGNATURE_LEN) + protobufBytesLength(DATA_FIELD, data);
}

/**
 * The most payload bytes one record carries inline within the spec's limit, whatever the record's sequence, TTL and
 * expiry: the largest n with recordLength(inlineValueLength(n)) ≤ the limit, found by halving, since the length
 * grows with n.
 */
export const IPNS_INLINE_ROOM = (() => {
  let lo = 0;
  let hi = IPNS_RECORD_LIMIT;
  while (lo < hi) {
    const mid = Math.ceil((lo + hi) / 2);
    if (recordLength(inlineValueLength(mid)) <= IPNS_RECORD_LIMIT) lo = mid;
    else hi = mid - 1;
  }
  return lo;
})();
