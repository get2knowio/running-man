/**
 * The launch methods this worker has (worker/method.ts). A further one is added here, and nowhere in
 * the run loop. The order is the order in which what the machine offers is said.
 */
import type { MethodFactory } from "../method";
import { dockerContainer } from "./docker-container";

export const METHODS: readonly MethodFactory[] = [dockerContainer];

export { dockerContainer };
