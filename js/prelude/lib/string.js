// String methods that search for a string: replace and replaceAll (ES2022
// 22.1.3.19, 22.1.3.20, with GetSubstitution 22.1.3.19.1 for a match that
// has no captures), as node 22 runs them with a string or any non-RegExp
// search value. uor-x has no regular expressions: match, matchAll and search
// (whose argument always becomes a RegExp) are refused, as a regex literal
// or a use of RegExp is (frontend/front.mjs). split with a string separator
// is native.

function __string_coercible(v, name) {
  if (v === null || v === undefined) throw new TypeError("String.prototype." + name + " called on null or undefined");
}

// GetSubstitution for a match of `matched` at `position` in `str`, with no captures
function __string_substitution(matched, str, position, replacement) {
  var tailPos = position + matched.length, result = "", i = 0, n = replacement.length;
  while (i < n) {
    var c = replacement.charAt(i);
    if (c !== "$" || i + 1 >= n) {
      result += c;
      i++;
      continue;
    }
    var d = replacement.charAt(i + 1);
    if (d === "$") result += "$";
    else if (d === "&") result += matched;
    else if (d === "`") result += str.slice(0, position);
    else if (d === "'") result += str.slice(tailPos);
    else {
      // $n and $<name> refer to captures, and a string match has none
      result += "$";
      i++;
      continue;
    }
    i += 2;
  }
  return result;
}

// the replacement of one match: the function's result, or the substitution
function __string_replacement(searchString, string, position, replaceValue, functional) {
  return functional
    ? String(replaceValue(searchString, position, string))
    : __string_substitution(searchString, string, position, replaceValue);
}

__define(String.prototype, "replace", function replace(searchValue, replaceValue) {
  __string_coercible(this, "replace");
  var string = String(this), searchString = String(searchValue);
  var functional = typeof replaceValue === "function";
  if (!functional) replaceValue = String(replaceValue);
  var position = string.indexOf(searchString);
  if (position < 0) return string;
  return string.slice(0, position) + __string_replacement(searchString, string, position, replaceValue, functional) +
    string.slice(position + searchString.length);
});

__define(String.prototype, "replaceAll", function replaceAll(searchValue, replaceValue) {
  __string_coercible(this, "replaceAll");
  var string = String(this), searchString = String(searchValue);
  var functional = typeof replaceValue === "function";
  if (!functional) replaceValue = String(replaceValue);
  var searchLength = searchString.length, advanceBy = Math.max(1, searchLength);
  var positions = [], position = string.indexOf(searchString, 0);
  while (position !== -1) {
    positions.push(position);
    position = position + advanceBy > string.length ? -1 : string.indexOf(searchString, position + advanceBy);
  }
  var endOfLastMatch = 0, result = "";
  for (var i = 0; i < positions.length; i++) {
    var p = positions[i];
    result += string.slice(endOfLastMatch, p) + __string_replacement(searchString, string, p, replaceValue, functional);
    endOfLastMatch = p + searchLength;
  }
  if (endOfLastMatch < string.length) result += string.slice(endOfLastMatch);
  return result;
});

__define(String.prototype, "match", function match() {
  return __unsupported("regular expression (String.prototype.match)");
});
__define(String.prototype, "matchAll", function matchAll() {
  return __unsupported("regular expression (String.prototype.matchAll)");
});
__define(String.prototype, "search", function search() {
  return __unsupported("regular expression (String.prototype.search)");
});
