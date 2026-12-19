// For the module workers' type check only (jsconfig.workers.json). js/formats.js runs on the page and in
// js/formats-worker.js, and uses `document` only after `typeof document === 'undefined'` says it is on the page.
declare var document: any;
