# Review instructions

Failure in this repository means one of the following. Each is always Important.

- A parity break without an exception approved in `docs/parity-requirements.md`: a participant that runs in the cloud does not behave exactly like one that runs locally, or working with one participant does not feel like working with that agent through its own dedicated CLI.
- Conversation data lost or corrupted.
- Data or commands moving between the desktop, the phone, the server and machines on a path around the User's server.
- A provider API key, another secret or a local path committed to this public repository.
- An app instance or a process the user cannot stop, or an app operation that destroys a participant-created worktree or its uncommitted changes.

How to review:

- A claim about behavior needs a file and a line as evidence.
- If a bug is part of a pattern, say so, so every case gets fixed.
- When chat concurrency or cancellation changes, check that conversation mutations from concurrent runs go through the `ChatService` mutation queue and that active runs are tracked with `metadata.activeRunIds`.
- When an IPC route changes, check all three layers plus `AppBridge`: the handler in `src/main/desktopApp/ipc/`, the method in `src/preload/index.ts` and the renderer call sites.
- When a built-in role or the session instructions change, check the version bumps that `docs/chat-roles-and-participants.md` asks for.
- Skip lockfiles, generated output (`dist`) and whatever `npm run check` already checks: types, file and line limits, renderer style guardrails and unused renderer code.
- Style and naming are a Nit. Report five of those at most.
- On a second pass, review only what changed since the last one.
