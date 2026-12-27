import assert from "node:assert/strict";
import { mkdtemp, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { after, test } from "node:test";

import { brandConfig, createBrandHandler, createBrandRedirectHandler } from "../lib/index.js";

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
  }));
  await writeFile(join(directory, "mark.svg"), "<svg xmlns=\"http://www.w3.org/2000/svg\"></svg>");
  await writeFile(join(directory, "mark-dark.svg"), "<svg xmlns=\"http://www.w3.org/2000/svg\"></svg>");
  await writeFile(join(directory, "favicon.svg"), "<svg xmlns=\"http://www.w3.org/2000/svg\"></svg>");
  await writeFile(join(directory, "favicon-dark.svg"), "<svg xmlns=\"http://www.w3.org/2000/svg\"></svg>");
  await writeFile(join(directory, "manifest.webmanifest"), "{}");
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
  assert.equal(JSON.parse(configResponse.result.body).name, "Acme");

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
