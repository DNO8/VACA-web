import { Buffer } from 'buffer';
import { hash, Keypair, Networks } from '@stellar/stellar-sdk';
import { validateD1Config, type D1Clock } from './commands';
import { canonicalDonorUnsignedJson, validateDonorCommand, type SignedDonorCommand } from './donor-commands';
import type { SignMessage } from './wallet-proof';

function signatureBytes(value: unknown): Buffer {
  if (value instanceof Uint8Array && value.byteLength === 64) return Buffer.from(value);
  if (typeof value === 'string' && value.length === 88 && /^[A-Za-z0-9+/]{86}==$/.test(value)) {
    const bytes = Buffer.from(value, 'base64');
    if (bytes.length === 64 && bytes.toString('base64') === value) return bytes;
  }
  throw new Error('d1_invalid_signature');
}

/** One personal proof for an original payment; no submission, renewal, retries or state. */
export async function signDonorCommand(
  config: unknown, command: unknown, signMessage: SignMessage, clock?: D1Clock,
): Promise<SignedDonorCommand> {
  const settings = validateD1Config(config);
  const snapshot = validateDonorCommand(settings, command, clock);
  const message = canonicalDonorUnsignedJson(settings, snapshot, clock);
  let result: unknown;
  try {
    // The wallet receives RAW JSON and applies its own SEP-53 prefix/hash once.
    result = await signMessage(message, { address: snapshot.wallet, networkPassphrase: Networks.TESTNET });
  } catch {
    throw new Error('d1_wallet_error');
  }
  if (!result || typeof result !== 'object' || 'error' in result && result.error != null) throw new Error('d1_wallet_error');
  if (!('signerAddress' in result) || result.signerAddress !== snapshot.wallet) throw new Error('d1_signer_mismatch');
  const bytes = signatureBytes('signedMessage' in result ? result.signedMessage : undefined);
  const digest = hash(Buffer.from('Stellar Signed Message:\n' + message, 'utf8'));
  let verified = false;
  try {
    verified = Keypair.fromPublicKey(snapshot.wallet).verify(digest, bytes);
  } catch {
    // An SDK verification failure never permits returning an unverified proof.
  }
  if (!verified) throw new Error('d1_invalid_signature');
  validateDonorCommand(settings, snapshot, clock);
  return Object.freeze({ ...snapshot, signature: bytes.toString('base64') });
}
