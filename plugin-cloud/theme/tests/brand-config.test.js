import assert from "node:assert/strict";
import { mkdtemp, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { after, test } from "node:test";

import {
  apply,
  brandConfig,
  createBrandHandler,
  createBrandIndexTransform,
  createBrandRedirectHandler,
} from "../lib/index.js";

const previousBrandDir = process.env.ASTRONEXUS_BRAND_DIR;
let directory;

async function setupBrand() {
  directory = await mkdtemp(join(tmpdir(), "astronexus-brand-"));
  process.env.ASTRONEXUS_BRAND_DIR = directory;
  await writeFile(join(directory, "brand.json"), JSON.stringify({
    name: "Acme",
    title: "Acme Console",
    notificationTitle: "Acme 审批",
    mark: "mark.svg",
    markDark: "mark-dark.svg",
    favicon: "favicon.svg",
    faviconDark: "favicon-dark.svg",
    appleTouchIcon: "favicon.svg",
    manifest: "manifest.webmanifest",
    loginTitle: "Acme Sign in",
    heroMark: "hero.svg",
    tokens: {
      light: {
        "--dsw-alias-brand-primary": "#123456",
        "--dsh-font-family-text-default": "Brand Sans",
        "--not-allowed": "#ffffff",
        "--dsw-alias-link": "red;background:url(x)",
        "--dsw-alias-border-l1": "a}b",
      },
      dark: {
        "--dsw-alias-brand-primary": "#abcdef",
        "--dsw-alias-link": "#222222",
        "--dsw-alias-bg-base": 42,
      },
    },
    fonts: {
      text: "Brand Sans, sans-serif",
      code: "Brand Code, monospace",
      terminal: "Brand Mono, monospace",
      other: "ignored",
      empty: "",
    },
  }));
  await writeFile(join(directory, "mark.svg"), "<svg xmlns=\"http://www.w3.org/2000/svg\"></svg>");
  await writeFile(join(directory, "mark-dark.svg"), "<svg xmlns=\"http://www.w3.org/2000/svg\"></svg>");
  await writeFile(join(directory, "favicon.svg"), "<svg xmlns=\"http://www.w3.org/2000/svg\"></svg>");
  await writeFile(join(directory, "favicon-dark.svg"), "<svg xmlns=\"http://www.w3.org/2000/svg\"></svg>");
  await writeFile(join(directory, "manifest.webmanifest"), "{}");
  await writeFile(join(directory, "hero.svg"), "<svg xmlns=\"http://www.w3.org/2000/svg\"></svg>");
}

function createResponse() {
  const result = { status: 0, headers: {}, body: "" };
  return {
    result,
    res: {
      writeHead(status, headers = {}) {
        result.status = status;
        result.headers = headers;
      },
      end(body = "") {
        result.body = String(body);
      },
    },
  };
}

after(async () => {
  if (directory) await rm(directory, { recursive: true, force: true });
  if (previousBrandDir === undefined) delete process.env.ASTRONEXUS_BRAND_DIR;
  else process.env.ASTRONEXUS_BRAND_DIR = previousBrandDir;
});

test("brand config turns local icon filenames into public asset URLs", async () => {
  await setupBrand();
  const config = brandConfig();
  assert.equal(config.name, "Acme");
  assert.equal(config.title, "Acme Console");
  assert.equal(config.notificationTitle, "Acme 审批");
  assert.equal(config.mark, "/_astronexus/brand/asset/mark.svg");
  assert.equal(config.markDark, "/_astronexus/brand/asset/mark-dark.svg");
  assert.equal(config.favicon, "/_astronexus/brand/asset/favicon.svg");
  assert.equal(config.faviconDark, "/_astronexus/brand/asset/favicon-dark.svg");
  assert.equal(config.manifest, "/_astronexus/brand/asset/manifest.webmanifest");
});

test("brand config exposes loginTitle, heroMark, tokens and fonts", async () => {
  await setupBrand();
  const config = brandConfig();
  assert.equal(config.loginTitle, "Acme Sign in");
  assert.equal(config.heroMark, "/_astronexus/brand/asset/hero.svg");
  assert.deepEqual(config.tokens, {
    light: {
      "--dsw-alias-brand-primary": "#123456",
      "--dsh-font-family-text-default": "Brand Sans",
    },
    dark: {
      "--dsw-alias-brand-primary": "#abcdef",
      "--dsw-alias-link": "#222222",
    },
  });
  assert.deepEqual(config.fonts, {
    text: "Brand Sans, sans-serif",
    code: "Brand Code, monospace",
    terminal: "Brand Mono, monospace",
  });
});

test("brand config defaults loginTitle to title and heroMark to empty", async () => {
  await setupBrand();
  await writeFile(join(directory, "brand.json"), JSON.stringify({
    name: "Acme",
    title: "Acme Console",
    mark: "mark.svg",
  }));
  const config = brandConfig();
  assert.equal(config.loginTitle, "Acme Console");
  assert.equal(config.heroMark, "");
  assert.deepEqual(config.tokens, { light: {}, dark: {} });
  assert.deepEqual(config.fonts, {});
});

test("invalid brand tokens and fonts are ignored without failing the deployment", async () => {
  await setupBrand();
  await writeFile(join(directory, "brand.json"), JSON.stringify({
    tokens: {
      light: {
        "--dsw-alias-brand-primary": "red; }",
        "--dsw-alias-link": 5,
        "--not-a-token": "#ffffff",
      },
      dark: null,
    },
    fonts: {
      text: "Brand Sans; }",
      code: 5,
      other: "Ignored",
    },
  }));
  const config = brandConfig();
  assert.deepEqual(config.tokens, { light: {}, dark: {} });
  assert.deepEqual(config.fonts, {});
});

test("brand index title uses loginTitle before login and title as fallback", async () => {
  await setupBrand();
  const transform = createBrandIndexTransform();
  const html = "<html><head><title>DeepSeek Harness</title></head><body></body></html>";
  assert.match(transform(html), /<title>Acme Sign in<\/title>/);
  assert.doesNotMatch(transform(html), /DeepSeek Harness/);

  await writeFile(join(directory, "brand.json"), JSON.stringify({
    name: "Acme",
    title: "Acme Console",
  }));
  assert.match(transform(html), /<title>Acme Console<\/title>/);
  assert.match(
    transform("<html><head></head><body></body></html>"),
    /<title>Acme Console<\/title><\/head>/,
  );
});

test("brand index title is escaped before it reaches the HTML", async () => {
  await setupBrand();
  await writeFile(join(directory, "brand.json"), JSON.stringify({
    title: "Acme <script>alert(1)</script>",
  }));
  const transformed = createBrandIndexTransform()(
    "<html><head><title>Old</title></head><body></body></html>",
  );
  assert.match(transformed, /<title>Acme &lt;script&gt;alert\(1\)&lt;\/script&gt;<\/title>/);
  assert.doesNotMatch(transformed, /<script>alert/);
});

test("theme plugin registers the brand routes and the index title tap", async () => {
  await setupBrand();
  const routes = [];
  const taps = [];
  let hostEffect;
  const ctx = {
    inject(names, callback) {
      assert.deepEqual(names, ["webServer"]);
      callback({
        webServer: {
          register(options) {
            routes.push(options);
            return () => {};
          },
          tapIndex(transform) {
            taps.push(transform);
            return () => {};
          },
        },
        effect(fn) {
          hostEffect = fn;
          return fn();
        },
      });
    },
  };
  apply(ctx);
  assert.equal(routes.length, 4);
  assert.ok(routes.some((route) => route.path === "/_astronexus/brand"));
  assert.ok(routes.some((route) => route.path === "/favicon.svg"));
  assert.ok(routes.some((route) => route.path === "/manifest.webmanifest"));
  assert.equal(taps.length, 1);
  assert.match(
    taps[0]("<html><head><title>DeepSeek Harness</title></head></html>"),
    /<title>Acme Sign in<\/title>/,
  );
  assert.equal(typeof hostEffect, "function");
});

test("theme plugin registers the index title tap without a static route registry", async () => {
  await setupBrand();
  const taps = [];
  apply({
    inject(names, callback) {
      assert.deepEqual(names, ["webServer"]);
      callback({
        webServer: {
          tapIndex(transform) {
            taps.push(transform);
            return () => {};
          },
        },
      });
    },
  });
  assert.equal(taps.length, 1);
  assert.match(
    taps[0]("<html><head><title>DeepSeek Harness</title></head></html>"),
    /<title>Acme Sign in<\/title>/,
  );
});

test("brand config accepts inline SVG marks", async () => {
  await setupBrand();
  await writeFile(join(directory, "brand.json"), JSON.stringify({ mark: "<svg xmlns=\"http://www.w3.org/2000/svg\"></svg>" }));
  const config = brandConfig();
  assert.match(config.mark, /^data:image\/svg\+xml;charset=utf-8,/);
  assert.equal(config.favicon, config.mark);
});

test("brand handler serves config and safe assets, and rejects traversal", async () => {
  await setupBrand();
  const handler = createBrandHandler();

  const configResponse = createResponse();
  handler({ method: "GET", url: "/_astronexus/brand" }, configResponse.res);
  assert.equal(configResponse.result.status, 200);
  assert.match(configResponse.result.headers["content-type"], /application\/json/);
  const served = JSON.parse(configResponse.result.body);
  assert.equal(served.name, "Acme");
  assert.equal(served.loginTitle, "Acme Sign in");
  assert.equal(served.tokens.light["--dsw-alias-brand-primary"], "#123456");
  assert.equal(served.fonts.text, "Brand Sans, sans-serif");

  const assetResponse = createResponse();
  handler({ method: "GET", url: "/_astronexus/brand/asset/mark.svg" }, assetResponse.res);
  assert.equal(assetResponse.result.status, 200);
  assert.equal(assetResponse.result.headers["content-type"], "image/svg+xml");
  assert.match(assetResponse.result.body, /<svg/);

  const traversalResponse = createResponse();
  handler({ method: "GET", url: "/_astronexus/brand/asset/..%2Fbrand.json" }, traversalResponse.res);
  assert.equal(traversalResponse.result.status, 400);

  const missingResponse = createResponse();
  handler({ method: "GET", url: "/_astronexus/brand/asset/missing.svg" }, missingResponse.res);
  assert.equal(missingResponse.result.status, 404);

  const headResponse = createResponse();
  handler({ method: "HEAD", url: "/_astronexus/brand/asset/mark.svg" }, headResponse.res);
  assert.equal(headResponse.result.status, 200);
  assert.equal(headResponse.result.body, "");
});

test("standard favicon/manifest paths redirect to runtime brand assets", async () => {
  await setupBrand();
  const favicon = createResponse();
  createBrandRedirectHandler("favicon")({ method: "GET", url: "/favicon.svg" }, favicon.res);
  assert.equal(favicon.result.status, 302);
  assert.equal(favicon.result.headers.location, "/_astronexus/brand/asset/favicon.svg");

  const manifest = createResponse();
  createBrandRedirectHandler("manifest")({ method: "HEAD", url: "/manifest.webmanifest" }, manifest.res);
  assert.equal(manifest.result.status, 302);
  assert.equal(manifest.result.headers.location, "/_astronexus/brand/asset/manifest.webmanifest");

  const missing = createResponse();
  createBrandRedirectHandler("nope")({ method: "GET", url: "/favicon.svg" }, missing.res);
  assert.equal(missing.result.status, 404);
});
