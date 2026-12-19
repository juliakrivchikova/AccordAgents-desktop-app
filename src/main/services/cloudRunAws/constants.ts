export const WORKER_SSH_USER = "ubuntu";

/** AWS can miss an instance it has just launched for a moment; only an
 *  instance older than this is gone when AWS has no such id. */
export const INSTANCE_VISIBILITY_GRACE_MS = 10 * 60_000;

/** What the AWS page says after the app removed an instance AWS no longer has. */
export const AWS_INSTANCE_GONE_NOTICE = "Your cloud machine no longer exists in AWS, so it was removed.";

/** How the AWS page begins the line about an old machine still here. */
/** A moved instance's tags are not read yet because this computer's AWS keys
 *  are from before that right (the User, 2026-12-18: the keys get it when she
 *  runs the AWS setup command once more during the move). */
export const INSTANCE_TAGS_NEED_SETUP_COMMAND = "Another computer can add its environment to this instance once you run the AWS setup command again with an AWS administrator account: this app's AWS access does not let the instance read its tags yet.";

export const OLD_MACHINE_NOT_REMOVED = "Your old cloud machine could not be removed from this computer yet";

export const OLD_MACHINE_UNCONFIRMED = "We couldn't confirm your old cloud machine is gone, so it is still listed on this computer";

export const UNVERIFIED_REASON: Record<"refused" | "unreadable", string> = {
  refused: "AWS refused the keys its instance was made with",
  unreadable: "this computer can no longer read the keys its instance was made with"
};

