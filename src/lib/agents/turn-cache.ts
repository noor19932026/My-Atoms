import { AsyncLocalStorage } from "node:async_hooks";
import { traceStep } from "../llm";

const active = new AsyncLocalStorage<Map<string, Promise<unknown>>>();

export function inTurn<T>(run:()=>T) {
  return active.run(new Map(), run);
}

// No cross-user or cross-turn reuse. Evict errors and unverified results immediately.
export async function reuse<T>(kind: "build" | "inspection", key: string, compute: () => Promise<T>,
  usable: (value:T) => boolean, signal?: AbortSignal): Promise<T> {
  signal?.throwIfAborted();
  const cache = active.getStore();
  if (!cache) return compute();
  const name = kind + ":" + key;
  const prior = cache.get(name) as Promise<T> | undefined;
  if (prior) {
    traceStep("CACHE","reused",{field:kind});
    const result = await prior;
    signal?.throwIfAborted();
    return structuredClone(result);
  }
  const task = compute();
  if (cache.size >= 8) cache.delete(cache.keys().next().value!);
  cache.set(name, task);
  try {
    const result = await task;
    signal?.throwIfAborted();
    if (!usable(result) && cache.get(name) === task) cache.delete(name);
    return structuredClone(result);
  } catch (error) {
    if (cache.get(name) === task) cache.delete(name);
    throw error;
  }
}
