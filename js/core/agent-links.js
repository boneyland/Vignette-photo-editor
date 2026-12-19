// What agent/vignette-webmcp.js tells the rest of the page (it used to put these on window): the relay's controls for the
// Agent relay dialog and the menu, the names of the tools it registered, and what WebMCP support it found. Step 4.12.
export const agentLinks = {
  /** @type {any} the relay's controls: status(), apply(), disconnect() and so on */
  relay: null,
  /** @type {string[] | null} */
  tools: null,
  /** @type {any} */
  info: null,
};
