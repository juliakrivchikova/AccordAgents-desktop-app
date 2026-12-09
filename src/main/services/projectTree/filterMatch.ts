import type { ProjectTreeFilterMatch } from "../../../shared/types";

/** Better matches first: in the name, at its start; in the name; anywhere in the path; letters in order. */
const enum MatchRank {
  NameStart = 0,
  Name = 1,
  Path = 2,
  Letters = 3
}

/** The query's letters found in order in `lowered`, each position; undefined when they are not all there. */
function lettersInOrder(lowered: string, query: string): number[] | undefined {
  const positions: number[] = [];
  let from = 0;
  for (const letter of query) {
    if (letter === " ") continue;
    const at = lowered.indexOf(letter, from);
    if (at < 0) return undefined;
    positions.push(at);
    from = at + letter.length;
  }
  return positions;
}

/** The same test without the positions: the ranking pass runs it on every path, so it allocates nothing. */
function hasLettersInOrder(lowered: string, letters: string): boolean {
  let from = 0;
  for (let index = 0; index < letters.length; index += 1) {
    const at = lowered.indexOf(letters[index], from);
    if (at < 0) return false;
    from = at + 1;
  }
  return true;
}

function rangesOf(positions: readonly number[]): Array<[number, number]> {
  const ranges: Array<[number, number]> = [];
  for (const at of positions) {
    const last = ranges[ranges.length - 1];
    if (last && last[1] === at) last[1] = at + 1;
    else ranges.push([at, at + 1]);
  }
  return ranges;
}

/**
 * Files whose path matches the query, best first and in the index's order
 * within each rank; at most `limit` of them with the matched characters.
 * `lowered` is `paths` in lower case, kept with the index so a keystroke
 * does not lower 100,000 paths again.
 */
export function matchProjectPaths(
  paths: readonly string[],
  lowered: readonly string[],
  rawQuery: string,
  limit: number
): { matches: ProjectTreeFilterMatch[]; total: number } {
  const query = rawQuery.trim().toLowerCase();
  if (!query) return { matches: [], total: 0 };
  const letters = query.replace(/ /g, "");
  const ranked: number[][] = [[], [], [], []];
  for (let index = 0; index < lowered.length; index += 1) {
    const path = lowered[index];
    const nameStart = path.lastIndexOf("/") + 1;
    const inName = path.indexOf(query, nameStart);
    if (inName >= 0) {
      ranked[inName === nameStart ? MatchRank.NameStart : MatchRank.Name].push(index);
    } else if (path.includes(query)) {
      ranked[MatchRank.Path].push(index);
    } else if (hasLettersInOrder(path, letters)) {
      ranked[MatchRank.Letters].push(index);
    }
  }
  const total = ranked.reduce((sum, list) => sum + list.length, 0);
  const matches: ProjectTreeFilterMatch[] = [];
  for (let rank = MatchRank.NameStart; rank <= MatchRank.Letters && matches.length < limit; rank += 1) {
    for (const index of ranked[rank]) {
      if (matches.length >= limit) break;
      const path = lowered[index];
      let ranges: Array<[number, number]>;
      if (rank === MatchRank.Letters) {
        ranges = rangesOf(lettersInOrder(path, query) ?? []);
      } else {
        const at = rank === MatchRank.Path ? path.indexOf(query) : path.indexOf(query, path.lastIndexOf("/") + 1);
        ranges = [[at, at + query.length]];
      }
      matches.push({ path: paths[index], ranges });
    }
  }
  return { matches, total };
}
