module.exports = {
  greet: function (who) { return "hello " + who; },
  self: typeof module === "object" && module.exports === exports ? "kept" : "replaced"
};
