// Entry module (docs/es-modules-migration.md). During the migration it imports the extracted modules,
// then the editor, which still runs as one module (js/vignette.js).
import './vignette.js';
import '../agent/vignette-webmcp.js';   // the agent tools (WebMCP and the relays), after the editor has set up its hooks
