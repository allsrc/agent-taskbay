import { createCommandDispatcher } from "../runtime/commands";
import { commandConcurrency, commandsPerAgent } from "../runtime/command-limits";
import { startPoolLoop } from "./pool-loop";

/** Delivers sends and cancels. The wait never grows, so an idle installation answers the first message as fast as a busy one. */
export function startCommandLoop(size = commandConcurrency()) {
  const perAgent = commandsPerAgent(); // Read now, so a bad value fails at start.
  return startPoolLoop({ label: "commands", name: "Command dispatcher", size, idleMs: { min: 250, max: 250 },
    create: () => createCommandDispatcher({ perAgent }) });
}
