/** IPC returns fresh JSON objects. Keep equal branches so a settings refresh
 * that changes just one preference preserves every unrelated row's props. */
export function shareRefreshData<T>(previous: T, next: T): T {
  if (Object.is(previous, next) || !previous || !next || typeof previous !== "object" || typeof next !== "object") return next;
  if (Array.isArray(previous) !== Array.isArray(next)) return next;
  const before = previous as Record<string, unknown>, after = next as Record<string, unknown>;
  const keys = Object.keys(after);
  let equal = keys.length === Object.keys(before).length;
  const result = (Array.isArray(next) ? [] : {}) as Record<string, unknown>;
  for (const key of keys) {
    const value = shareRefreshData(before[key], after[key]);
    Object.defineProperty(result, key, { value, enumerable: true, writable: true, configurable: true });
    if (!Object.prototype.hasOwnProperty.call(before, key) || value !== before[key]) equal = false;
  }
  return equal ? previous : result as T;
}
