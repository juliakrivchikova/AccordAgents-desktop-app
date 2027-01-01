import { work } from "./worker/worker";

/** Which phone app the site serves: the release reads it here and from the site, by this very line. */
const ASSET_VERSION = "2027-01-01-paper-answers-to-owner";

work(ASSET_VERSION);
