// Lamport one-time signatures over keccak256, matching contracts/PQTreasury.sol.
// Keys come from a secret seed and an index (a key chain): key k signs action k
// and commits to key k+1. Hash-based: secure against quantum attackers
// (security rests only on keccak256 preimage resistance).
const { keccak256, encodePacked, concat, hexToBigInt } = require("viem");

/** Secret half sk[i][b] for key `index`. Seed is 32 bytes hex (keep secret). */
function sk(seed, index, i, b) {
  return keccak256(encodePacked(["bytes32", "uint256", "uint16", "uint8"], [seed, BigInt(index), i, b]));
}
const pk = (s) => keccak256(s);

/** Commitment to public key `index`: acc = keccak(acc ‖ pk[i][0] ‖ pk[i][1]). */
function commitment(seed, index) {
  let acc = "0x" + "00".repeat(32);
  for (let i = 0; i < 256; i++) acc = keccak256(concat([acc, pk(sk(seed, index, i, 0)), pk(sk(seed, index, i, 1))]));
  return acc;
}

/** Sign a 32-byte digest with key `index`. Returns the two bytes32[256] arrays. */
function sign(seed, index, digest) {
  const m = hexToBigInt(digest);
  const revealed = [], other = [];
  for (let i = 0; i < 256; i++) {
    const bit = Number((m >> BigInt(255 - i)) & 1n);
    revealed.push(sk(seed, index, i, bit));
    other.push(pk(sk(seed, index, i, 1 - bit)));
  }
  return { revealed, other };
}

module.exports = { sk, commitment, sign };
