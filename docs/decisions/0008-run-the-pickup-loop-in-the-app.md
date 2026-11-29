# 0008: Run the pickup loop in the app

Status: proposed. Date: 2026-11-29. Decider: Jon (an agent pick until he says otherwise).

**Decision.** The loop that wakes the agents' pickup workers runs in this app (spec 0013), not as a timer on the agent box. The owner said the box is the agents' machine, not a scheduler, and that the app is what this work is for.

**Why not the box.** A box timer works, but it makes the box a service host. The app is already the place that shows the lab and reads the notebook.

**Cost.** One more thing in the app that makes an outbound call (to the Anthropic routine API, only with a mounted token). Wake tokens must reach the cluster through the secrets store; today they exist only on the box.

**Exit path.** `loop.ts` is pure and takes the board and its memory as input. Another runner (a cron job, a cloud task) can call the same decisions, or drop them: set `HUB_LOOP` off and nothing runs.

**Not proven.** A live run against the real routines.
