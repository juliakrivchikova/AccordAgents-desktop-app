import { HUB_OP_MAX_BYTES, type HubOp } from "../../shared/hubOps";

/** The server takes 100 operations and 16 MB in one request; a request it cannot read would fail for all of them, every time. */
const REQUEST_MAX_OPS = 50;
const REQUEST_MAX_BYTES = 8 * 1024 * 1024;

const encoder = new TextEncoder();

export const bytesOf = (op: HubOp): number => encoder.encode(JSON.stringify(op)).length;

/** Why the server would never take an operation of this size, if it would not. */
export const tooLarge = (bytes: number): string | undefined => {
  const megabyte = 1024 * 1024;
  return bytes > HUB_OP_MAX_BYTES
    ? `It is too large for your server to take (${Math.ceil(bytes / megabyte)} MB; it takes ${Math.floor(HUB_OP_MAX_BYTES / megabyte)} MB at most).`
    : undefined;
};

/** Whether one more operation goes into a request that holds `count` of them, `bytes` in all. */
export const fits = (request: { count: number; bytes: number }, bytes: number): boolean =>
  request.count === 0 || (request.count < REQUEST_MAX_OPS && request.bytes + bytes <= REQUEST_MAX_BYTES);
