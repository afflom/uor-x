// The observer's part each corpus program carries, put after it: main()'s
// outcome as the observer's string (__observeMain, prelude/lib/observe.js),
// once the job queue has run.
var __result = __observeMain();
if (typeof __drainJobs === "function") __drainJobs();
