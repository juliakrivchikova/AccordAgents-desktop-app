# Known Issues

## Active chat streaming can consume excessive CPU and memory

- **Status:** Resolved (2026-12-07)
- **Observed:** 2026-08-19 on macOS while a local Codex participant was actively streaming.
- **Resolution:** Replaced cumulative 500-snapshot React state retention with incremental progress deltas (`src/main/desktopApp/desktopProgressPublisher.ts`, `src/shared/desktopProgress.ts`, commit `ad027337`), externalized progress state out of `useAppEffects` (`src/renderer/app/progress-store.ts`, commit `13c3f309`), and pruned older progress bodies (`src/renderer/app/progress-log.ts`, commit `618b429a`). Main progress flush interval is now 100 ms (`src/main/services/chat/turns/pendingReplies.ts`). Future renderer memory checks can use CDP and `scripts/perf/`.
