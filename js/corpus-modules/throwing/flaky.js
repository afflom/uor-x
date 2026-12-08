var state = require("./state");
state.runs++;
if (state.runs < 2) throw new Error("not yet (" + state.runs + ")");
exports.value = "loaded on run " + state.runs;
