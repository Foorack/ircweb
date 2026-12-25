import type { ClientEvent, Network, ServerEvent } from "./protocol.ts";

/** Where the messages come from. The page does not know which backend is in use. */
export interface Backend {
  networks(): Network[];
  /** Handles an event from a page. `reply` answers only that page. */
  handle(event: ClientEvent, reply: (event: ServerEvent) => void): void;
  /** Called with each event that all pages must see. */
  onEvent(listener: (event: ServerEvent) => void): void;
}
