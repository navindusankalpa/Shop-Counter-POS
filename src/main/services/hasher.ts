import { hash, verify } from '@node-rs/argon2';
import type { Algorithm, Options } from '@node-rs/argon2';

export interface SecretHasher {
  hash(secret: string): Promise<string>;
  verify(encoded: string, secret: string): Promise<boolean>;
}

// @node-rs/argon2 declares Algorithm as an ambient const enum, which cannot be
// referenced under isolatedModules. Argon2id is value 2 in that enum.
const ARGON2ID = 2 as Algorithm;

const ARGON2_OPTIONS: Options = {
  algorithm: ARGON2ID,
  memoryCost: 19456,
  timeCost: 2,
  parallelism: 1,
  outputLen: 32,
};

export const argon2idHasher: SecretHasher = {
  hash: (secret) => hash(secret, ARGON2_OPTIONS),
  verify: (encoded, secret) => verify(encoded, secret),
};
