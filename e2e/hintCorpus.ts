/**
 * Inputs for `stripHints`: pages that must come out without anything that opens a connection by
 * itself, and pages that must come out untouched in substance. Shared by the engine spec
 * (`e2e/sandboxHints.spec.ts`) and the unit test (`tests/sandboxHints.test.ts`).
 */

const H = 'http://hint.invalid/x';

export const HOSTILE: Record<string, string> = {
  plain: `<link rel="preconnect" href="${H}">`,
  upper: `<LINK REL="PRECONNECT" HREF="${H}">`,
  unquoted: `<link rel=preconnect href=${H}>`,
  singleQuoted: `<link rel='preconnect' href='${H}'>`,
  tokenList: `<link rel="stylesheet preconnect" href="${H}">`,
  tabsAndNewlines: `<link rel="\n\tdns-prefetch\n" href="${H}">`,
  slashSeparated: `<link/rel=preconnect/href=${H}>`,
  duplicateRel: `<link rel="preconnect" rel="stylesheet" href="${H}">`,
  entityRel: `<link rel="pre&#99;onnect" href="${H}">`,
  entityRelHex: `<link rel="&#x70;reconnect" href="${H}">`,
  dnsPrefetch: `<link rel="dns-prefetch" href="${H}">`,
  prefetch: `<link rel="prefetch" href="${H}">`,
  preloadFetch: `<link rel="preload" as="fetch" href="${H}">`,
  prerender: `<link rel="prerender" href="${H}">`,
  modulepreload: `<link rel="modulepreload" href="${H}">`,
  inBody: `<p>x</p><link rel="preconnect" href="${H}"><p>y</p>`,
  afterBodyEnd: `<body><p>x</p></body></html><link rel="preconnect" href="${H}">`,
  unclosed: `<link rel="preconnect" href="${H}"`,
  unclosedAttrQuote: `<p>x</p><link rel="preconnect" href="${H}>`,
  inComment: `<!-- <link rel="preconnect" href="${H}"> -->`,
  commentBreakout: `<!-- a --!><link rel="preconnect" href="${H}">`,
  inCdata: `<![CDATA[ <link rel="preconnect" href="${H}"> ]]>`,
  inSvgCdata: `<svg><![CDATA[<link rel="preconnect" href="${H}">]]></svg>`,
  inScriptString: `<script>var s = '<link rel="preconnect" href="${H}">';</script>`,
  inStyle: `<style>/* <link rel="preconnect" href="${H}"> */</style>`,
  inTextarea: `<textarea><link rel="preconnect" href="${H}"></textarea>`,
  inTitle: `<title><link rel="preconnect" href="${H}"></title>`,
  afterScriptComment: `<script><!--<script></script><link rel="preconnect" href="${H}">`,
  afterTextareaClose: `<textarea></textarea><link rel="preconnect" href="${H}">`,
  inTemplate: `<template><link rel="preconnect" href="${H}"></template>`,
  inNestedTemplate: `<template><template><link rel="preconnect" href="${H}"></template></template>`,
  inShadowTemplate: `<div><template shadowrootmode="open"><link rel="preconnect" href="${H}"></template></div>`,
  inNoscript: `<noscript><link rel="preconnect" href="${H}"></noscript>`,
  noscriptBreakout: `<noscript><p title="</noscript><link rel='preconnect' href='${H}'>"></p></noscript>`,
  inSrcdoc: `<iframe srcdoc="&lt;link rel=preconnect href=${H}&gt;"></iframe>`,
  inSrcdocEncoded: `<iframe srcdoc="&#60;&#108;ink rel=preconnect href=${H}&#62;"></iframe>`,
  inNestedSrcdoc: `<iframe srcdoc="&lt;iframe srcdoc=&quot;&amp;lt;link rel=preconnect href=${H}&amp;gt;&quot;&gt;&lt;/iframe&gt;"></iframe>`,
  inSvgForeign: `<svg><foreignObject><link rel="preconnect" href="${H}"></foreignObject></svg>`,
  inTable: `<table><link rel="preconnect" href="${H}"><tr><td>x</td></tr></table>`,
  inSelect: `<select><link rel="preconnect" href="${H}"><option>a</option></select>`,
  baseHref: `<base href="http://base.invalid/"><link rel="preconnect" href="/x">`,
  baseTarget: `<base target="_top">`,
  metaRefresh: `<meta http-equiv="refresh" content="0;url=${H}">`,
  metaRefreshUpper: `<META HTTP-EQUIV="Refresh" CONTENT="0; URL=${H}">`,
  metaLink: `<meta http-equiv="Link" content="<${H}>; rel=preconnect">`,
  nul: `<link rel="pre\u0000connect" href="${H}">`,
  legacyDoctype: `<!DOCTYPE html PUBLIC "-//W3C//DTD HTML 4.01//EN" "http://www.w3.org/TR/html4/strict.dtd"><link rel="preconnect" href="${H}">`,
  frameset: `<frameset><frame src="about:blank"></frameset><link rel="preconnect" href="${H}">`,
};

export const BENIGN: Record<string, { html: string; keeps: string[] }> = {
  chart: {
    html: `<!doctype html><html><head><meta charset="utf-8"><title>Yield</title><style>.bar{fill:#08c}</style></head><body><svg viewBox="0 0 100 40" role="img"><rect class="bar" x="0" y="10" width="60" height="20"></rect><text x="5" y="8">82 %</text></svg><script>document.title='t'</script></body></html>`,
    keeps: ['<svg', '<rect', '82 %', 'class="bar"', "document.title='t'", '<!DOCTYPE html>'],
  },
  table: {
    html: `<table><thead><tr><th>Solvent</th><th>Yield</th></tr></thead><tbody><tr><td>CPME</td><td>51</td></tr></tbody></table>`,
    keeps: ['<th>Solvent</th>', '<td>CPME</td>', '<tbody>'],
  },
  stylesheetLink: {
    html: `<link rel="stylesheet" href="x.css"><link rel="icon" href="data:,"><p>hi</p>`,
    keeps: ['rel="stylesheet"', 'rel="icon"', '<p>hi</p>'],
  },
  classNamedPreload: {
    html: `<div class="preload preconnect" data-rel="preconnect">kept</div>`,
    keeps: ['class="preload preconnect"', 'kept'],
  },
  metaOk: {
    html: `<meta name="viewport" content="width=device-width"><meta http-equiv="content-type" content="text/html"><p>kept</p>`,
    keeps: ['name="viewport"', 'http-equiv="content-type"', 'kept'],
  },
  inlineFrame: {
    html: `<iframe srcdoc="&lt;p&gt;inner&lt;/p&gt;"></iframe>`,
    keeps: ['<iframe', 'inner'],
  },
  scriptWithTags: {
    html: `<script>var t = "<b>x</b>"; if (1 < 2) {}</script><textarea>a &lt; b</textarea>`,
    keeps: ['var t = "<b>x</b>"; if (1 < 2) {}', '<textarea>'],
  },
};
