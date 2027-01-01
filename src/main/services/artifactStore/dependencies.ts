import type { ArtifactSqlExecutor } from "./types";

/** Where the documents are kept. */
export interface ArtifactStoreDependencies {
  readonly dbPath: string;
  readonly sqliteExecutable: string;
  readonly executor?: ArtifactSqlExecutor;
  /** The papers are this program's own, as the User's server has them: it says where each stands. */
  readonly isOwn?: boolean;
}
