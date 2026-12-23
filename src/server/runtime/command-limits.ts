function limit(name: string, value: string | undefined, fallback: number) {
  if (value === undefined || value === "") return fallback;
  const parsed = Number(value);
  if (!Number.isInteger(parsed) || parsed < 1 || parsed > 64) throw new Error(`Invalid ${name}.`);
  return parsed;
}

/** Commands one worker process delivers at once. */
export const commandConcurrency = (value = process.env.A2A_COMMAND_CONCURRENCY) => limit("A2A_COMMAND_CONCURRENCY", value, 8);

/** Sends in flight to any one agent, counted across all workers. */
export const commandsPerAgent = (value = process.env.A2A_COMMAND_CONCURRENCY_PER_AGENT) => limit("A2A_COMMAND_CONCURRENCY_PER_AGENT", value, 4);
