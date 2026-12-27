import { createCipheriv, createDecipheriv, randomBytes } from "node:crypto";
import { agentSetupPieceAad } from "../../../shared/machineAgentSetup";

const IV_BYTES = 12;
const TAG_BYTES = 16;

/** A new key for one unit, base64url. */
export function newUnitKey(): string {
  return randomBytes(32).toString("base64url");
}

/** A piece of a unit's archive as it goes on the server: IV, ciphertext, tag. */
export function sealAgentSetupPiece(plain: Buffer, key: string, unitHash: string, index: number, count: number): Buffer {
  const iv = randomBytes(IV_BYTES);
  const cipher = createCipheriv("aes-256-gcm", unitKey(key), iv);
  cipher.setAAD(Buffer.from(agentSetupPieceAad(unitHash, index, count)));
  const body = Buffer.concat([cipher.update(plain), cipher.final()]);
  return Buffer.concat([iv, body, cipher.getAuthTag()]);
}

/** The piece's bytes, or a failure when it is not that piece of that unit. */
export function openAgentSetupPiece(sealed: Buffer, key: string, unitHash: string, index: number, count: number): Buffer {
  if (sealed.length < IV_BYTES + TAG_BYTES) throw new Error("A part of the agent setup is cut short.");
  const decipher = createDecipheriv("aes-256-gcm", unitKey(key), sealed.subarray(0, IV_BYTES));
  decipher.setAAD(Buffer.from(agentSetupPieceAad(unitHash, index, count)));
  decipher.setAuthTag(sealed.subarray(sealed.length - TAG_BYTES));
  try {
    return Buffer.concat([decipher.update(sealed.subarray(IV_BYTES, sealed.length - TAG_BYTES)), decipher.final()]);
  } catch {
    throw new Error("A part of the agent setup does not open with its key.");
  }
}

function unitKey(key: string): Buffer {
  const bytes = Buffer.from(key, "base64url");
  if (bytes.length !== 32) throw new Error("An agent setup key must be 32 bytes.");
  return bytes;
}

/** A piece sent or fetched again after a dropped connection: a transfer of a
 *  large setup takes minutes, and one reset must not lose all of it. A
 *  refusal from the server (it lacks the body, the request is not allowed)
 *  is final; a busy server is asked again. */
export async function withTransferRetries<T>(attempt: () => Promise<T>, signal?: AbortSignal, delaysMs: readonly number[] = [2_000, 5_000, 10_000]): Promise<T> {
  for (let index = 0; ; index += 1) {
    try {
      return await attempt();
    } catch (error) {
      const status = (error as { status?: unknown }).status;
      const final = typeof status === "number" && status < 500 && status !== 429;
      const delay = delaysMs[index];
      if (final || delay === undefined || signal?.aborted) throw error;
      await new Promise((resolve) => setTimeout(resolve, delay));
    }
  }
}
