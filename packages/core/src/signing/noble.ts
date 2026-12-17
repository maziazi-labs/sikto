/**
 * Wiring of the pure-JS Ed25519 primitives.
 *
 * `@noble/ed25519` needs a SHA-512 implementation before its synchronous API
 * (`getPublicKey`, `sign`) can be used. The implementation comes from
 * `@noble/hashes`, so the whole signing stack stays pure JavaScript and runs
 * inside a Convex V8 isolate (`node:crypto` is not available there).
 */

import * as ed from "@noble/ed25519";
import { sha512 } from "@noble/hashes/sha2.js";

ed.hashes.sha512 = sha512;

export { ed };
