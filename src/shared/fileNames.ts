/** The same for two names that read the same: what a file system or a writer does to an accent or a space is no difference. */
export const fileNameKey = (name: string): string => name.normalize("NFC").replace(/\s+/g, " ").trim();

const decoded = (name: string): string => {
  try { return decodeURIComponent(name); } catch { return name; }
};

/** What a text may mean by the name it writes: the name itself, with its address signs read, or the last part of a path. */
export const namesMeant = (name: string): readonly [string, string, string] => {
  const read = decoded(name);
  return [name, read, read.split(/[\\/]/).pop()!];
};
