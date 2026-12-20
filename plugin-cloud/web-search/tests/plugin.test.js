import assert from "node:assert/strict";
import { EventEmitter } from "node:events";
import { existsSync, readFileSync } from "node:fs";
import { fileURLToPath } from "node:url";
import { join } from "node:path";
import https from "node:https";
import { test } from "node:test";
import { parse as parseYaml } from "yaml";

import { apply, inject, name } from "../index.js";

const ROOT = fileURLToPath(new URL("../../../", import.meta.url));
const PACKAGE_DIR = fileURLToPath(new URL("../", import.meta.url));

function readRepo(path) {
  return readFileSync(join(ROOT, path), "utf8");
}

function readPackageFile(path) {
  return readFileSync(join(PACKAGE_DIR, path), "utf8");
}

/**
 * Replace https.get with a deterministic, offline responder.
 *
 * Every request goes through node:https in index.js, so the real provider code (timeouts,
 * response handling, parser selection, failure breaker) still runs. Only the socket is fake.
 * An unmatched URL is reported as a request error; tests assert the exact call set too, so a
 * new hidden network dependency fails loudly instead of reaching the internet.
 */
function installHttpsStub(route) {
  const original = https.get;
  const calls = [];
  https.get = function get(url, options, callback) {
    let responseCallback = callback;
    if (typeof options === "function") {
      responseCallback = options;
      options = {};
    }
    const requestUrl = String(url);
    calls.push({ url: requestUrl, headers: options?.headers ?? {} });

    const request = new EventEmitter();
    request.destroy = (error) => {
      if (error) process.nextTick(() => request.emit("error", error));
    };

    let response;
    try {
      response = route(requestUrl);
    } catch (error) {
      response = error;
    }
    if (response instanceof Error || response === undefined) {
      const error = response instanceof Error ? response : new Error(`unexpected request: ${requestUrl}`);
      process.nextTick(() => request.emit("error", error));
      return request;
    }

    const reply = new EventEmitter();
    reply.statusCode = response.status ?? 200;
    reply.headers = response.headers ?? {};
    reply.resume = () => {};
    process.nextTick(() => {
      responseCallback?.(reply);
      if (response.body !== undefined) reply.emit("data", Buffer.from(response.body, "utf8"));
      reply.emit("end");
    });
    return request;
  };
  return {
    calls,
    restore() {
      https.get = original;
    },
  };
}

const bingItem = (url, title, description = "") =>
  `<item><title>${title}</title><link>${url}</link><description>${description}</description></item>`;

function bingRss(items) {
  return `<rss version="2.0"><channel>${items.join("")}</channel></rss>`;
}

const DDG_HTML = [
  '<a class="result__a" href="https://example.com/1?utm_source=ddg">DDG duplicate</a>',
  '<a class="result__snippet" href="https://example.com/1?utm_source=ddg">duplicate snippet</a>',
  '<a class="result__a" href="https://other.test/y">Other</a>',
  '<a class="result__snippet" href="https://other.test/y">Other snippet</a>',
].join("");

function makeProvider(config) {
  let provider;
  const ctx = {
    web: {
      registerSearchProvider(registered) {
        provider = registered;
        return () => {};
      },
    },
  };
  apply(ctx, config);
  assert.ok(provider, "apply() must register a search provider");
  return provider;
}

test("package metadata, exports and source stay self-contained", () => {
  const pkg = JSON.parse(readPackageFile("package.json"));
  assert.equal(pkg.name, "@astronexus/dsh-plugin-web-search");
  assert.equal(pkg.version, "0.1.0");
  assert.equal(pkg.private, true);
  assert.equal(pkg.type, "module");
  assert.equal(pkg.license, "MIT");
  assert.equal(pkg.dsh, undefined, "cloud mount is the central bundle patch, not a per-package bundle");
  assert.equal(pkg.dependencies, undefined, "no external runtime dependencies");
  assert.equal(pkg.exports["."], "./index.js");
  assert.equal(pkg.exports["./icon"], "./icon.svg");
  assert.equal(pkg.exports["./locale/*.json"], "./locale/*.json");

  for (const file of [
    "index.js",
    "README.md",
    "locale/en.json",
    "locale/zh.json",
    "icon.svg",
  ]) {
    assert.ok(existsSync(join(PACKAGE_DIR, file)), `${file} must exist in the package`);
  }
  for (const locale of ["en", "zh"]) {
    const parsed = JSON.parse(readPackageFile(`locale/${locale}.json`));
    assert.equal(typeof parsed.meta.title, "string");
    assert.equal(typeof parsed.meta.description, "string");
  }

  const source = readPackageFile("index.js");
  assert.equal(name, "astronexus-web-search");
  assert.deepEqual(inject, ["web"]);
  assert.match(source, /ctx\.web\.registerSearchProvider\(/);
  assert.doesNotMatch(source, /ctx\.tools\b|registerTool\(/, "the provider must not own model tools");
  const imports = [...source.matchAll(/^import\s+.*from\s+['"]([^'"]+)['"]/gm)].map((match) => match[1]);
  assert.deepEqual(imports.sort(), ["node:https", "node:url"], "only Node built-ins are imported");

  // No machine paths, no credentials, and no local package scope in the runtime/package metadata.
  for (const file of ["index.js", "package.json", "locale/en.json", "locale/zh.json"]) {
    const text = readPackageFile(file);
    assert.doesNotMatch(text, /\/mnt\/|\/home\/polaris|[A-Za-z]:\\\\/);
    assert.doesNotMatch(text, /@local\//);
  }
  assert.doesNotMatch(readPackageFile("index.js"), /DEEPSEEK_API_KEY|sk-[A-Za-z0-9]{8,}/);
  assert.doesNotMatch(readPackageFile("README.md"), /\/mnt\/|\/home\/polaris|[A-Za-z]:\\\\/);
  assert.match(readPackageFile("README.md"), /@local\/dsh-web-search-multi/);
  assert.match(readPackageFile("README.md"), /0\.2\.0/);
});

test("cloud bundle patch mounts the provider in both cloud profiles and keeps web_fetch on http", () => {
  const bundle = parseYaml(readRepo("plugin-cloud/bundle/cordis.patch.yml"));
  assert.ok(Array.isArray(bundle), "the bundle patch must be a list");

  const topRows = bundle.filter((entry) => entry && typeof entry === "object" && "id" in entry);
  const inserted = bundle.flatMap((entry) => (entry && Array.isArray(entry.insert) ? entry.insert : []));

  const webRow = topRows.find((row) => row.id === "web");
  assert.equal(webRow?.name, "@deepseek-ai/dsh-web");
  assert.deepEqual(webRow?.config, { searchProvider: "multi", fetchProvider: "http" });

  const searchRow = inserted.find((row) => row.id === "astronexus-web-search");
  assert.equal(searchRow?.name, "@astronexus/dsh-plugin-web-search");
  assert.deepEqual(searchRow?.config.engines, ["bing", "ddg"]);
  assert.equal(searchRow?.config.perDomainLimit, 2);
  assert.ok(searchRow.config.blockHosts.includes("360doc.com"));
  assert.deepEqual(searchRow.config.blockUrlPatterns, ["/link\\?(?:url|m)=", "360kan\\.com/s\\?"]);
  assert.ok(searchRow.config.penalizedHosts.includes("csdn.net"));

  for (const row of ["web-search-deepseek", "web-deepseek-api"]) {
    assert.ok(
      topRows.some((entry) => entry.id === row && entry.disabled === true),
      `${row} must stay disabled; the new provider replaces it without sending data to DeepSeek`,
    );
  }

  // The shared bundle is mounted by both cloud profiles; the worker must not get it.
  for (const profile of ["astronexus", "astronexus-web"]) {
    const manifest = JSON.parse(readRepo(`core/profiles/${profile}/package.json`));
    assert.ok(manifest.dsh.profile.bundles.includes("@astronexus/dsh-bundle"));
  }

  const dockerfile = readRepo("infra/docker/Dockerfile");
  assert.match(dockerfile, /^COPY plugin-cloud\/web-search \.\/web-search$/m);
  for (const profile of ["astronexus", "astronexus-web"]) {
    assert.match(
      dockerfile,
      new RegExp(`dsh plugin --profile ${profile} add /opt/astronexus/web-search;`),
      `${profile} must install the package so its patch row resolves`,
    );
  }
  assert.doesNotMatch(dockerfile, /dsh plugin --profile worker add \/opt\/astronexus\/web-search/);
  for (const composed of ["composed-headless.yml", "composed-web.yml"]) {
    assert.match(dockerfile, new RegExp(`grep -q 'astronexus-web-search' /opt/astronexus/${composed};`));
    assert.match(dockerfile, new RegExp(`grep -q 'searchProvider: multi' /opt/astronexus/${composed};`));
  }

  const entrypoint = readRepo("infra/docker/docker-entrypoint.sh");
  assert.match(entrypoint, /for bundle in [^\n]*\/opt\/astronexus\/web-search;/);
  const workerStart = entrypoint.indexOf('if [[ "$profile" == "worker" ]]; then');
  const workerEnd = entrypoint.indexOf("\nelse\n", workerStart);
  assert.ok(workerStart >= 0 && workerEnd > workerStart, "the worker profile branch was not found");
  assert.doesNotMatch(entrypoint.slice(workerStart, workerEnd), /web-search/, "the worker branch must not mount cloud search");
});

test("apply registers only the ctx.web multi provider", () => {
  let registered;
  const ctx = {
    web: {
      registerSearchProvider(provider) {
        registered = provider;
        return () => {};
      },
    },
  };
  apply(ctx, { engines: ["bing"], cacheTtlMs: 0 });

  assert.equal(registered.id, "multi");
  assert.equal(registered.title, "Multi-engine (no quota)");
  assert.equal(registered.available(), true);
  assert.equal(typeof registered.search, "function");
  assert.match(registered.description.en, /Bing and DuckDuckGo/);
  assert.match(registered.description.zh, /必应与 DuckDuckGo/);
});

test("merges engines round-robin, deduplicates, filters hosts/patterns, limits a domain and downranks farms", async () => {
  const bing = bingRss([
    bingItem("https://example.com/1?utm_source=bing", "First &amp; Best", "one"),
    bingItem("https://example.com/2", "Second"),
    bingItem("https://example.com/3", "Third"),
    bingItem("https://blocked.test/x", "Blocked host"),
    bingItem("https://csdn.net/post", "Farm"),
    bingItem("https://public.test/private.test", "Blocked pattern"),
  ]);
  const stub = installHttpsStub((url) => {
    if (url.startsWith("https://cn.bing.com/search?") && url.includes("format=rss")) {
      return { body: bing };
    }
    if (url.startsWith("https://html.duckduckgo.com/html/?")) return { body: DDG_HTML };
    throw new Error(`unexpected request: ${url}`);
  });
  try {
    const provider = makeProvider({
      engines: ["bing", "ddg"],
      perDomainLimit: 2,
      blockHosts: ["blocked.test"],
      blockUrlPatterns: ["/link\\?(?:url|m)=", "private\\.test"],
      penalizedHosts: ["csdn.net"],
      cacheTtlMs: 0,
    });
    const result = await provider.search({ query: "merge-probe", maxResults: 10 });

    assert.equal(result.truncated, false);
    assert.deepEqual(
      result.sources.map((source) => source.url),
      [
        "https://example.com/1?utm_source=bing",
        "https://example.com/2",
        "https://other.test/y",
        "https://csdn.net/post",
      ],
    );
    assert.equal(result.sources[0].title, "First & Best");
    assert.equal(result.sources[0].snippet, "one");
    assert.equal(result.sources[2].title, "Other");
    assert.equal(result.sources[2].snippet, "Other snippet");
    assert.equal(result.sources[3].title, "Farm");
    assert.deepEqual(stub.calls.map((call) => new URL(call.url).hostname), ["cn.bing.com", "html.duckduckgo.com"]);
    assert.match(stub.calls[0].headers["user-agent"], /Mozilla\/5\.0/);
  } finally {
    stub.restore();
  }
});

test("Bing falls back from an empty RSS response to the HTML result page", async () => {
  const html = '<ol><li class="b_algo"><h2><a href="https://fallback.test/page">Fallback &amp; Page</a></h2><p class="b_lineclamp">Snippet</p></li></ol>';
  const stub = installHttpsStub((url) => {
    if (url.startsWith("https://cn.bing.com/search?") && url.includes("format=rss")) {
      return { body: "<rss version=\"2.0\"><channel/></rss>" };
    }
    if (url.startsWith("https://cn.bing.com/search?")) return { body: html };
    throw new Error(`unexpected request: ${url}`);
  });
  try {
    const provider = makeProvider({ engines: ["bing"], cacheTtlMs: 0 });
    const result = await provider.search({ query: "html-fallback-probe", maxResults: 5 });
    assert.equal(result.sources.length, 1);
    assert.equal(result.sources[0].url, "https://fallback.test/page");
    assert.equal(result.sources[0].title, "Fallback & Page");
    assert.equal(result.sources[0].snippet, "Snippet");
    assert.equal(stub.calls.length, 2);
    assert.match(stub.calls[0].url, /format=rss/);
    assert.doesNotMatch(stub.calls[1].url, /format=rss/);
  } finally {
    stub.restore();
  }
});

test("one challenged engine does not fail the call; all failures produce a structured error", async () => {
  const stub = installHttpsStub((url) => {
    if (url.startsWith("https://cn.bing.com/search?") && url.includes("format=rss")) {
      return { body: bingRss([bingItem("https://ok.test/result", "OK")]) };
    }
    if (url.startsWith("https://html.duckduckgo.com/html/?")) return { status: 202, body: "" };
    if (url.startsWith("https://www.so.com/s?") || url.startsWith("https://www.baidu.com/s?")) {
      return { status: 500, body: "" };
    }
    throw new Error(`unexpected request: ${url}`);
  });
  try {
    const isolated = makeProvider({ engines: ["bing", "ddg"], cacheTtlMs: 0 });
    const result = await isolated.search({ query: "isolated-failure-probe", maxResults: 5 });
    assert.deepEqual(result.sources.map((source) => source.url), ["https://ok.test/result"]);

    const allFail = makeProvider({ engines: ["so", "baidu"], cacheTtlMs: 0 });
    await assert.rejects(
      allFail.search({ query: "all-fail-probe", maxResults: 5 }),
      /All search engines failed \(360: HTTP 500; Baidu: HTTP 500\)/,
    );
    await assert.rejects(allFail.search({ query: "   " }), /query must be a non-empty string/);
  } finally {
    stub.restore();
  }
});

test("identical searches within the cache window reuse one result set", async () => {
  const stub = installHttpsStub((url) => {
    if (url.startsWith("https://cn.bing.com/search?") && url.includes("format=rss")) {
      return { body: bingRss([bingItem("https://cache.test/result", "Cached")]) };
    }
    throw new Error(`unexpected request: ${url}`);
  });
  try {
    const provider = makeProvider({ engines: ["bing"], cacheTtlMs: 60_000 });
    const first = await provider.search({ query: "cache-probe", maxResults: 5 });
    const second = await provider.search({ query: "cache-probe", maxResults: 5 });
    assert.equal(stub.calls.length, 1);
    assert.deepEqual(second, first);
    assert.notEqual(second.sources, first.sources, "cached results are returned as copies");
  } finally {
    stub.restore();
  }
});
