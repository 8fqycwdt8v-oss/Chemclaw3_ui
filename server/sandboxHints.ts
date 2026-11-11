/**
 * Resource hints in agent-written HTML, and the two pieces of browser-side JavaScript that remove
 * them. WebKit opens a TCP connection for `<link rel=preconnect>` whatever the page's CSP says, so
 * a page could reach a host of its choosing (connection, DNS lookup, SNI) without any script.
 *
 * The HTML never passes through the BFF: the app posts it to the shell, which builds the artefact
 * frame's `srcdoc`. So the removal runs in the shell, with the browser's own HTML parser as the
 * tokenizer (`DOMParser`: inert, no scripts, no fetches) rather than a second, hand-written one
 * that could disagree with it:
 *
 * - `HINT_LIB` — `stripHints(html, scripts, prelude)`: parse, remove every hint-bearing `<link>`,
 *   `<meta http-equiv=refresh|link>` and `<base>` (also inside `<template>` content and nested
 *   `iframe srcdoc`), serialise, and re-parse the result until nothing is left to remove, so a
 *   parse that does not survive serialisation is caught rather than shipped. `null` when it never
 *   settles.
 * - `HINT_GUARD` — runs first in the scripted frame and in each nested `srcdoc` frame, and keeps
 *   the page's own script from adding a hint through the DOM entry points (`rel`, `setAttribute`,
 *   `relList`, HTML-string setters, `srcdoc`). Best effort, see `ISSUES.md` Issue 25.
 *
 * Both are plain strings: the shell is a self-contained page, and the same text must run in the
 * shell, in the page's realm and in the unit tests.
 */

/** The `rel` tokens that make a browser contact a host before the page asks for anything. */
export const HINT_RELS = [
  'preconnect',
  'dns-prefetch',
  'preload',
  'prefetch',
  'prerender',
  'modulepreload',
] as const;

/** `stripHints` and its helpers, as function declarations (no free variables but the DOM). */
export const HINT_LIB = String.raw`
var HINT_RELS = ${JSON.stringify(HINT_RELS)};
var HINT_MAX_DEPTH = 4;
function relHasHint(value) {
  var tokens = String(value).toLowerCase().split(/[\t\n\f\r ]+/);
  for (var i = 0; i < tokens.length; i++) if (HINT_RELS.indexOf(tokens[i]) !== -1) return true;
  return false;
}
function relWithoutHints(value) {
  return String(value).split(/[\t\n\f\r ]+/).filter(function (t) {
    return HINT_RELS.indexOf(t.toLowerCase()) === -1;
  }).join(' ');
}
function hintsInString(text) {
  return /<link|srcdoc/i.test(text);
}
/* Removes what could open a connection from a parsed tree; returns how many things it changed,
   or -1 when a nested frame is too deep to follow. */
function cleanTree(root, scripts, prelude, depth) {
  var changed = 0;
  var list = root.querySelectorAll('link,meta,base,noscript,template,iframe');
  for (var i = 0; i < list.length; i++) {
    var el = list[i];
    var name = el.localName;
    var drop = false;
    if (name === 'link') {
      drop = relHasHint(el.getAttribute('rel') || '');
    } else if (name === 'meta') {
      var equiv = (el.getAttribute('http-equiv') || '').toLowerCase();
      drop = equiv === 'refresh' || equiv === 'link';
    } else if (name === 'base') {
      drop = true;
    } else if (name === 'noscript') {
      // With scripts on its content is text to the page's parser but elements to this one, so a
      // tag inside an attribute could end it early after a round trip.
      drop = scripts;
    } else if (name === 'template') {
      var inner = cleanTree(el.content, scripts, prelude, depth);
      if (inner < 0) return -1;
      changed += inner;
    } else if (name === 'iframe' && el.hasAttribute('srcdoc')) {
      if (depth >= HINT_MAX_DEPTH) {
        drop = true;
      } else {
        var before = el.getAttribute('srcdoc');
        var after = stripHints(before, scripts, prelude, depth + 1);
        if (after === null) drop = true;
        else if (after !== before) {
          el.setAttribute('srcdoc', after);
          changed++;
        }
      }
    }
    if (drop && el.parentNode) {
      el.parentNode.removeChild(el);
      changed++;
    }
  }
  return changed;
}
function doctypeText(doc) {
  var dt = doc.doctype;
  if (!dt) return '';
  function quoted(v) { return v.indexOf('"') === -1 ? '"' + v + '"' : "'" + v + "'"; }
  var text = '<!DOCTYPE ' + dt.name;
  if (dt.publicId) text += ' PUBLIC ' + quoted(dt.publicId) + (dt.systemId ? ' ' + quoted(dt.systemId) : '');
  else if (dt.systemId) text += ' SYSTEM ' + quoted(dt.systemId);
  return text + '>';
}
/* The page without anything that opens a connection by itself, or null if that cannot be shown.
   With a prelude (scripts on) the guard script goes first in <head>, after the doctype. */
function stripHints(html, scripts, prelude, depth) {
  depth = depth || 0;
  var doc = new DOMParser().parseFromString(String(html), 'text/html');
  var out = '';
  for (var round = 0; round < 4; round++) {
    var changed = cleanTree(doc, scripts, prelude, depth);
    if (changed < 0) return null;
    if (changed === 0 && round > 0) return out;
    if (round === 0 && prelude && doc.head && String(html).indexOf(prelude) === -1) {
      var holder = doc.createElement('template');
      holder.innerHTML = prelude;
      var first = doc.head.firstChild;
      while (holder.content.firstChild) doc.head.insertBefore(holder.content.firstChild, first);
    }
    out = doctypeText(doc) + doc.documentElement.outerHTML;
    doc = new DOMParser().parseFromString(out, 'text/html');
  }
  return null;
}
`;

/**
 * The guard, as the source of a function expression named `guard` (so it can re-inject itself
 * into nested `srcdoc` frames). It runs in the realm of the artefact page and captures the natives
 * it uses before any page script can replace them.
 */
export const HINT_GUARD_FUNCTION = String.raw`function guard() {
  ${HINT_LIB}
  var fnToString = Function.prototype.toString;
  var defProp = Object.defineProperty;
  var getDesc = Object.getOwnPropertyDescriptor;
  var apply = Reflect.apply;
  var SELF = '<script>(' + apply(fnToString, guard, []) + ')();</' + 'script>';
  var isLink = function (el) { return el instanceof HTMLLinkElement; };
  var isFrame = function (el) { return el instanceof HTMLIFrameElement; };

  function wrapMethod(proto, name, make) {
    try {
      var orig = proto[name];
      if (typeof orig !== 'function') return;
      var fn = make(orig);
      defProp(proto, name, { value: fn, writable: true, configurable: true });
    } catch (e) {}
  }
  function wrapSetter(proto, name, make) {
    try {
      var d = getDesc(proto, name);
      if (!d || !d.set) return;
      var set = make(d.set);
      defProp(proto, name, { get: d.get, set: set, enumerable: d.enumerable, configurable: true });
    } catch (e) {}
  }
  // An HTML string about to be parsed into the document: rewritten when it may carry a hint.
  function clean(html) {
    var text = String(html);
    if (!hintsInString(text)) return text;
    var tpl = apply(createElement, document, ['template']);
    apply(setInner, tpl, [text]);
    cleanTree(tpl.content, true, SELF, 0);
    return apply(getInner, tpl, []);
  }
  var innerDesc = getDesc(Element.prototype, 'innerHTML');
  var createElement = Document.prototype.createElement;
  var setInner = innerDesc.set;
  var getInner = innerDesc.get;

  // link.rel, setAttribute('rel'), setAttributeNS, Attr.value, relList.
  wrapSetter(HTMLLinkElement.prototype, 'rel', function (set) {
    return function (v) { apply(set, this, [relWithoutHints(v)]); };
  });
  wrapMethod(Element.prototype, 'setAttribute', function (orig) {
    return function (name, value) {
      var n = String(name).toLowerCase();
      if (isLink(this) && n === 'rel') value = relWithoutHints(value);
      else if (isFrame(this) && n === 'srcdoc') value = stripHints(value, true, SELF, 1) || '';
      return apply(orig, this, [name, value]);
    };
  });
  wrapMethod(Element.prototype, 'setAttributeNS', function (orig) {
    return function (ns, name, value) {
      var n = String(name).toLowerCase();
      if (isLink(this) && n === 'rel') value = relWithoutHints(value);
      else if (isFrame(this) && n === 'srcdoc') value = stripHints(value, true, SELF, 1) || '';
      return apply(orig, this, [ns, name, value]);
    };
  });
  wrapSetter(Attr.prototype, 'value', function (set) {
    return function (v) {
      var owner = this.ownerElement;
      if (owner && isLink(owner) && this.name.toLowerCase() === 'rel') v = relWithoutHints(v);
      else if (owner && isFrame(owner) && this.name.toLowerCase() === 'srcdoc') v = stripHints(v, true, SELF, 1) || '';
      apply(set, this, [v]);
    };
  });
  var relLists = new WeakSet();
  try {
    var relListDesc = getDesc(HTMLLinkElement.prototype, 'relList');
    defProp(HTMLLinkElement.prototype, 'relList', {
      get: function () {
        var list = apply(relListDesc.get, this, []);
        relLists.add(list);
        return list;
      },
      set: relListDesc.set,
      enumerable: relListDesc.enumerable,
      configurable: true
    });
  } catch (e) {}
  wrapMethod(DOMTokenList.prototype, 'add', function (orig) {
    return function () {
      var tokens = Array.prototype.slice.call(arguments);
      if (relLists.has(this)) tokens = tokens.filter(function (t) { return !relHasHint(t); });
      return apply(orig, this, tokens);
    };
  });
  wrapMethod(DOMTokenList.prototype, 'toggle', function (orig) {
    return function (token, force) {
      if (relLists.has(this) && relHasHint(token)) return false;
      return apply(orig, this, arguments);
    };
  });
  wrapMethod(DOMTokenList.prototype, 'replace', function (orig) {
    return function (oldToken, newToken) {
      if (relLists.has(this) && relHasHint(newToken)) return false;
      return apply(orig, this, [oldToken, newToken]);
    };
  });
  wrapSetter(DOMTokenList.prototype, 'value', function (set) {
    return function (v) { apply(set, this, [relLists.has(this) ? relWithoutHints(v) : v]); };
  });

  // srcdoc: a nested frame's document is a fresh realm, so it gets the guard too.
  wrapSetter(HTMLIFrameElement.prototype, 'srcdoc', function (set) {
    return function (v) { apply(set, this, [stripHints(v, true, SELF, 1) || '']); };
  });

  // HTML strings parsed into the page.
  [Element.prototype, ShadowRoot.prototype].forEach(function (proto) {
    wrapSetter(proto, 'innerHTML', function (set) {
      return function (v) { apply(set, this, [clean(v)]); };
    });
  });
  wrapSetter(Element.prototype, 'outerHTML', function (set) {
    return function (v) { apply(set, this, [clean(v)]); };
  });
  wrapMethod(Element.prototype, 'insertAdjacentHTML', function (orig) {
    return function (where, html) { return apply(orig, this, [where, clean(html)]); };
  });
  wrapMethod(Range.prototype, 'createContextualFragment', function (orig) {
    return function (html) { return apply(orig, this, [clean(html)]); };
  });
  ['write', 'writeln'].forEach(function (name) {
    wrapMethod(Document.prototype, name, function (orig) {
      return function () {
        var parts = Array.prototype.map.call(arguments, clean);
        return apply(orig, this, parts);
      };
    });
  });
  if (typeof Element.prototype.setHTMLUnsafe === 'function') {
    wrapMethod(Element.prototype, 'setHTMLUnsafe', function (orig) {
      return function (html) { return apply(orig, this, [clean(html)]); };
    });
  }
}`;

/** The guard as an inline script element, ready to go first in a scripted page. */
export const HINT_GUARD = `<script>(${HINT_GUARD_FUNCTION})();</script>`;
