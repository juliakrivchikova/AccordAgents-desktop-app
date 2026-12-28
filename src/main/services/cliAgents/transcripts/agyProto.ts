/**
 * The protobuf wire format of agy's conversation records, read and written
 * field by field: agy 1.6.0 keeps its steps and generations as protobuf blobs
 * whose schemas are compiled into its binary (step0-antigravity.md section 3,
 * extracted with probes/antigravity/extractDescriptors.py). Only the fields
 * the session switch reads or writes are named here, by their numbers in
 * agy 1.6.0's descriptors; a field not named is kept as it is on the wire.
 */

export interface WireField {
  number: number;
  wireType: 0 | 1 | 2 | 5;
  /** The value of a varint field (wire type 0). */
  varint?: bigint;
  /** The bytes of a length-delimited or fixed-size field (wire types 2, 1, 5). */
  bytes?: Buffer;
}

const MAX_VARINT_BYTES = 10;

function readVarint(buffer: Buffer, start: number): [bigint, number] {
  let value = 0n;
  let shift = 0n;
  for (let offset = start; offset < buffer.length && offset - start < MAX_VARINT_BYTES; offset++) {
    const byte = buffer[offset];
    value |= BigInt(byte & 0x7f) << shift;
    if ((byte & 0x80) === 0) return [value, offset + 1];
    shift += 7n;
  }
  throw new Error("A protobuf varint runs past its message.");
}

function decodeFields(buffer: Buffer): WireField[] {
  const fields: WireField[] = [];
  let offset = 0;
  while (offset < buffer.length) {
    const [tag, afterTag] = readVarint(buffer, offset);
    const number = Number(tag >> 3n);
    const wireType = Number(tag & 7n);
    if (number <= 0) throw new Error("A protobuf field has no number.");
    if (wireType === 0) {
      const [varint, next] = readVarint(buffer, afterTag);
      fields.push({ number, wireType, varint });
      offset = next;
      continue;
    }
    let start = afterTag;
    let length: number;
    if (wireType === 2) {
      const [declared, next] = readVarint(buffer, afterTag);
      start = next;
      length = Number(declared);
    } else if (wireType === 1 || wireType === 5) {
      length = wireType === 1 ? 8 : 4;
    } else {
      throw new Error(`A protobuf field has wire type ${wireType}, which agy does not write.`);
    }
    const end = start + length;
    if (end > buffer.length) throw new Error("A protobuf field runs past its message.");
    fields.push({ number, wireType, bytes: buffer.subarray(start, end) });
    offset = end;
  }
  return fields;
}

/** A decoded message: its fields in wire order, read by number. A singular
 *  field read twice on the wire takes its last value, as protobuf does. */
export class WireMessage {
  private constructor(readonly fields: readonly WireField[]) {}

  static decode(buffer: Buffer): WireMessage {
    return new WireMessage(decodeFields(buffer));
  }

  has(number: number): boolean {
    return this.fields.some((field) => field.number === number);
  }

  private last(number: number): WireField | undefined {
    for (let index = this.fields.length - 1; index >= 0; index--) {
      if (this.fields[index].number === number) return this.fields[index];
    }
    return undefined;
  }

  private all(number: number): WireField[] {
    return this.fields.filter((field) => field.number === number);
  }

  bytes(number: number): Buffer | undefined {
    return this.last(number)?.bytes;
  }

  string(number: number): string {
    return this.bytes(number)?.toString("utf8") ?? "";
  }

  strings(number: number): string[] {
    return this.all(number).map((field) => (field.bytes ?? Buffer.alloc(0)).toString("utf8"));
  }

  bytesList(number: number): Buffer[] {
    return this.all(number).map((field) => field.bytes ?? Buffer.alloc(0));
  }

  /** An unsigned or enum varint field (0 when absent). */
  uint(number: number): number {
    return Number(this.last(number)?.varint ?? 0n);
  }

  /** A signed int32/int64 varint field (0 when absent). */
  int(number: number): number {
    return Number(BigInt.asIntN(64, this.last(number)?.varint ?? 0n));
  }

  bool(number: number): boolean {
    return (this.last(number)?.varint ?? 0n) !== 0n;
  }

  /** A repeated integer field, packed or not. */
  ints(number: number): number[] {
    return this.all(number).flatMap((field) => {
      if (field.varint !== undefined) return [Number(BigInt.asIntN(64, field.varint))];
      const values: number[] = [];
      const packed = field.bytes ?? Buffer.alloc(0);
      let offset = 0;
      while (offset < packed.length) {
        const [value, next] = readVarint(packed, offset);
        values.push(Number(BigInt.asIntN(64, value)));
        offset = next;
      }
      return values;
    });
  }

  message(number: number): WireMessage | undefined {
    const bytes = this.bytes(number);
    return bytes ? WireMessage.decode(bytes) : undefined;
  }

  messages(number: number): WireMessage[] {
    return this.bytesList(number).map((bytes) => WireMessage.decode(bytes));
  }
}

function encodeVarint(value: bigint): Buffer {
  const bytes: number[] = [];
  let rest = BigInt.asUintN(64, value);
  do {
    const low = Number(rest & 0x7fn);
    rest >>= 7n;
    bytes.push(rest > 0n ? low | 0x80 : low);
  } while (rest > 0n);
  return Buffer.from(bytes);
}

/** Writes a message field by field. Scalars at their zero value are left
 *  out, as proto3 does; a message field is always written (its presence can
 *  matter, as for a oneof). */
export class WireWriter {
  private readonly chunks: Buffer[] = [];

  private tag(number: number, wireType: number): void {
    this.chunks.push(encodeVarint(BigInt((number << 3) | wireType)));
  }

  private lengthDelimited(number: number, bytes: Buffer): this {
    this.tag(number, 2);
    this.chunks.push(encodeVarint(BigInt(bytes.length)), bytes);
    return this;
  }

  uint(number: number, value: number | bigint): this {
    if (BigInt(value) === 0n) return this;
    this.tag(number, 0);
    this.chunks.push(encodeVarint(BigInt(value)));
    return this;
  }

  bool(number: number, value: boolean | undefined): this {
    return value ? this.uint(number, 1) : this;
  }

  string(number: number, value: string | undefined): this {
    return value ? this.lengthDelimited(number, Buffer.from(value, "utf8")) : this;
  }

  /** A string written even when empty: a proto3 `optional` field, whose presence agy reads. */
  presentString(number: number, value: string): this {
    return this.lengthDelimited(number, Buffer.from(value, "utf8"));
  }

  bytes(number: number, value: Buffer | undefined): this {
    return value && value.length > 0 ? this.lengthDelimited(number, value) : this;
  }

  message(number: number, value: WireWriter | Buffer): this {
    return this.lengthDelimited(number, value instanceof WireWriter ? value.finish() : value);
  }

  finish(): Buffer {
    return Buffer.concat(this.chunks);
  }
}

/** gemini_coder.Step (third_party/gemini_coder/proto/trajectory.proto). */
export const STEP = { type: 1, status: 4, metadata: 5, userInput: 19, plannerResponse: 20, errorMessage: 24, checkpoint: 30, error: 31, systemMessage: 114, generic: 140 } as const;

/** exa.cortex_pb.CortexStepType values the switch reads or writes. */
export const STEP_TYPE = { errorMessage: 17, userInput: 14, plannerResponse: 15, checkpoint: 23, systemMessage: 101, generic: 132 } as const;

/** exa.cortex_pb.CortexStepStatus. */
export const STEP_STATUS = { done: 3, cancelled: 6, error: 7 } as const;

/** exa.cortex_pb.CortexStepSource. */
export const STEP_SOURCE = { model: 2, userExplicit: 4 } as const;

/** exa.cortex_pb.CortexStepMetadata. */
export const STEP_METADATA = { createdAt: 1, source: 3, toolCall: 4, executionId: 12, sourceTrajectoryStepInfo: 20, modelApiContentId: 35 } as const;

/** exa.cortex_pb.SourceTrajectoryStepInfo. */
export const STEP_INFO = { trajectoryId: 1, stepIndex: 2, cascadeId: 4 } as const;

/** exa.cortex_pb.CortexStepErrorMessage and CortexStepSystemMessage: agy gives its model the short error and the message, in a frame of its own. */
export const ERROR_MESSAGE = { details: 3 } as const;
export const SYSTEM_MESSAGE = { message: 1 } as const;

/** exa.cortex_pb.CortexErrorDetails. */
export const ERROR_DETAILS = { shortError: 2, fullError: 3 } as const;

/** exa.cortex_pb.CortexStepUserInput. */
export const USER_INPUT = { userResponse: 2, items: 3, images: 5, media: 9 } as const;

/** exa.codeium_common_pb.TextOrScopeItem. */
export const TEXT_OR_SCOPE = { text: 1 } as const;

/** exa.codeium_common_pb.Media. */
export const MEDIA = { mimeType: 1, inlineData: 2, uri: 5, displayName: 9, intrinsicMetadata: 23, sourceUri: 25 } as const;

/** exa.codeium_common_pb.MediaIntrinsicMetadata. */
export const MEDIA_METADATA = { sha256: 1, sizeBytes: 2 } as const;

/** exa.cortex_pb.CortexStepPlannerResponse. */
export const PLANNER = {
  response: 1, thinking: 3, signature: 4, thinkingRedacted: 5, toolCalls: 7, modifiedResponse: 8,
  thinkingSignature: 14, rawThinking: 16, passbackContext: 18, media: 20, steps: 21
} as const;

/** exa.codeium_common_pb.ChatToolCall. */
export const TOOL_CALL = { id: 1, name: 2, argumentsJson: 3, invalidJson: 4, thoughtSignature: 6, thinkingSignature: 7, functionCallParts: 10 } as const;

/** exa.cortex_pb.CortexStepGeneric and its args map entry. */
export const GENERIC = { args: 1, result: 2 } as const;
export const MAP_ENTRY = { key: 1, value: 2 } as const;

/** exa.cortex_pb.GenericStepResult. */
export const GENERIC_RESULT = { result: 1, media: 4, resultStruct: 10, resultValue: 11 } as const;

/** exa.cortex_pb.CortexStepGeneratorMetadata and ChatModelMetadata. */
export const GENERATOR = { chatModel: 1, stepIndices: 2 } as const;
export const CHAT_MODEL = { messagePrompts: 2, responseModel: 19 } as const;

/** exa.chat_pb.ChatMessagePrompt: one message of a generation's model input. */
export const PROMPT = {
  source: 2, prompt: 3, toolCalls: 6, toolCallId: 7, toolResultIsError: 9, images: 10, thinking: 11, signature: 12,
  thinkingRedacted: 13, rawThinking: 17, stepIdx: 18, media: 19, thinkingSignature: 20, passbackContext: 24,
  promptStruct: 25, mergedStepIdxs: 26, steps: 28
} as const;

/** exa.codeium_common_pb.ChatMessageSource: SYSTEM is the model's own message. */
export const PROMPT_SOURCE = { user: 1, system: 2, tool: 4 } as const;

/** exa.cortex_pb.CortexTrajectoryMetadata and CortexWorkspaceMetadata. */
export const TRAJECTORY_METADATA = { workspaces: 1, createdAt: 2, workspaceUris: 7 } as const;
export const WORKSPACE = { folderUri: 1 } as const;

/** google.protobuf.Timestamp. */
export const TIMESTAMP = { seconds: 1, nanos: 2 } as const;

export function timestamp(at: Date): WireWriter {
  const milliseconds = at.getTime();
  return new WireWriter().uint(TIMESTAMP.seconds, Math.floor(milliseconds / 1000)).uint(TIMESTAMP.nanos, (milliseconds % 1000) * 1_000_000);
}
