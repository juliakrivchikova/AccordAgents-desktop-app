/** The phone's data without a screen, for a test that drives it from the page: scripts/phone-data.test.mjs. */
import { openPhone } from "../data/phone";
import { failureOf } from "../protocol/failures";
import * as operations from "../queue/operations";

const open = async (): Promise<void> => {
  const phone = await openPhone((failure) => console.warn(failure.reason));
  if (!phone) throw new Error("not paired");
  Object.assign(globalThis, { phone, operations, failureOf });
};

void open();
