import { existsSync, readFileSync, statSync } from "node:fs";
import { basename, extname, join, resolve, sep } from "node:path";

export const name = "astronexus-theme";
export const inject = [];

const BRAND_ROUTE = "/_astronexus/brand";
const BRAND_ASSET_PREFIX = "/_astronexus/brand/asset/";
const BRAND_DEFAULTS = {
  name: "AstroNexus",
  title: "AstroNexus",
  notificationTitle: "AstroNexus 审批",
  mark: "favicon.svg",
  markDark: "favicon-dark.svg",
  favicon: "favicon.svg",
  faviconDark: "favicon-dark.svg",
  appleTouchIcon: "favicon.svg",
  manifest: "manifest.webmanifest",
};
const BRAND_CONTENT_TYPES = {
  ".svg": "image/svg+xml",
  ".png": "image/png",
  ".jpg": "image/jpeg",
  ".jpeg": "image/jpeg",
  ".webp": "image/webp",
  ".ico": "image/x-icon",
  ".gif": "image/gif",
  ".webmanifest": "application/manifest+json",
  ".json": "application/json",
};
const BRAND_TOKEN_KEY = /^--(?:dsw|dsh)-[A-Za-z0-9_-]+$/;
const BRAND_TOKEN_MODES = ["light", "dark"];
const BRAND_FONT_ROLES = ["text", "code", "terminal"];

function validCssValue(value) {
  return (
    typeof value === "string" &&
    value.trim() !== "" &&
    !/[;{}\r\n]/.test(value)
  );
}

/**
 * Keep only well-formed theme token overrides. Invalid keys and values are
 * dropped so a typo in brand.json cannot take down the deployment or break
 * the active theme.
 */
export function sanitizeBrandTokens(value) {
  const tokens = { light: {}, dark: {} };
  if (typeof value !== "object" || value === null || Array.isArray(value)) return tokens;
  for (const mode of BRAND_TOKEN_MODES) {
    const source = value[mode];
    if (typeof source !== "object" || source === null || Array.isArray(source)) continue;
    for (const [key, raw] of Object.entries(source)) {
      if (!BRAND_TOKEN_KEY.test(key) || !validCssValue(raw)) continue;
      tokens[mode][key] = raw.trim();
    }
  }
  return tokens;
}

/** Keep only the supported font roles with a CSS-safe family list. */
export function sanitizeBrandFonts(value) {
  const fonts = {};
  if (typeof value !== "object" || value === null || Array.isArray(value)) return fonts;
  for (const role of BRAND_FONT_ROLES) {
    const raw = value[role];
    if (!validCssValue(raw)) continue;
    fonts[role] = raw.trim();
  }
  return fonts;
}

function brandDirectory() {
  const configured = process.env.ASTRONEXUS_BRAND_DIR;
  if (typeof configured === "string" && configured.trim() !== "") {
    return resolve(configured.trim());
  }
  const home = process.env.DSH_HOME;
  if (typeof home === "string" && home.trim() !== "") {
    const userDirectory = resolve(home, "brand");
    if (existsSync(join(userDirectory, "brand.json"))) return userDirectory;
  }
  return "/opt/astronexus/brand";
}

/**
 * Read the optional runtime brand configuration and turn local file names into
 * public URLs. Inline SVG and absolute URLs pass through unchanged.
 */
export function brandConfig() {
  const directory = brandDirectory();
  let raw = {};
  try {
    raw = JSON.parse(readFileSync(join(directory, "brand.json"), "utf8"));
  } catch {
    // A missing or malformed brand.json keeps the built-in AstroNexus defaults.
  }
  if (typeof raw !== "object" || raw === null || Array.isArray(raw)) raw = {};
  const pick = (key, fallback) => {
    const value = raw[key];
    return typeof value === "string" && value.trim() !== "" ? value.trim() : fallback;
  };
  const name = pick("name", BRAND_DEFAULTS.name);
  const title = pick("title", name);
  const notificationTitle = pick("notificationTitle", name + " 审批");
  const mark = pick("mark", BRAND_DEFAULTS.mark);
  const markDark = pick("markDark", mark);
  const favicon = pick("favicon", mark);
  const faviconDark = pick("faviconDark", favicon);
  const appleTouchIcon = pick("appleTouchIcon", favicon);
  const manifest = pick("manifest", BRAND_DEFAULTS.manifest);
  const loginTitle = pick("loginTitle", title);
  const heroMark = pick("heroMark", "");
  const assetUrl = (value) => {
    const text = String(value).trim();
    if (text === "") return "";
    if (/^(?:https?:|data:)/i.test(text)) return text;
    if (text.startsWith("<svg")) {
      return "data:image/svg+xml;charset=utf-8," + encodeURIComponent(text);
    }
    return BRAND_ASSET_PREFIX + encodeURIComponent(basename(text));
  };
  return {
    name,
    title,
    notificationTitle,
    mark: assetUrl(mark),
    markDark: assetUrl(markDark),
    favicon: assetUrl(favicon),
    faviconDark: assetUrl(faviconDark),
    appleTouchIcon: assetUrl(appleTouchIcon),
    manifest: assetUrl(manifest),
    loginTitle,
    heroMark: assetUrl(heroMark),
    tokens: sanitizeBrandTokens(raw.tokens),
    fonts: sanitizeBrandFonts(raw.fonts),
  };
}

function escapeHtmlText(value) {
  return String(value)
    .replace(/&/g, "&amp;")
    .replace(/</g, "&lt;")
    .replace(/>/g, "&gt;");
}

/**
 * Replace the document title in an index.html response. The title is escaped
 * because brand.json is operator-controlled but may contain markup characters.
 */
export function applyBrandTitle(html, title) {
  const source = String(html);
  const escaped = escapeHtmlText(title);
  if (/<title\b[^>]*>[\s\S]*?<\/title>/i.test(source)) {
    return source.replace(
      /(<title\b[^>]*>)[\s\S]*?(<\/title>)/i,
      (match, open, close) => open + escaped + close,
    );
  }
  if (/<\/head>/i.test(source)) {
    return source.replace(/<\/head>/i, (match) => `<title>${escaped}</title>${match}`);
  }
  return source;
}

/**
 * tapIndex transform that keeps the server-rendered page title in sync with
 * brand.json. brandConfig() is read per request so an operator can edit the
 * file without rebuilding the image.
 */
export function createBrandIndexTransform() {
  return (html) => {
    const config = brandConfig();
    return applyBrandTitle(html, config.loginTitle || config.title);
  };
}

/**
 * Anonymous GET/HEAD handler for `/_astronexus/brand` and its asset directory.
 * The brand directory is operator-controlled; only basename-safe files with
 * image/manifest extensions are exposed.
 */
export function createBrandHandler() {
  return (req, res) => {
    const method = String(req.method ?? "GET").toUpperCase();
    if (method !== "GET" && method !== "HEAD") {
      res.writeHead(405, { allow: "GET, HEAD", "content-type": "text/plain; charset=utf-8" });
      res.end("method not allowed");
      return;
    }
    let pathname;
    try {
      pathname = new URL(req.url ?? "/", "http://localhost").pathname;
    } catch {
      res.writeHead(400, { "content-type": "text/plain; charset=utf-8" });
      res.end("bad request");
      return;
    }
    if (pathname === BRAND_ROUTE || pathname === BRAND_ROUTE + "/") {
      const body = JSON.stringify(brandConfig());
      res.writeHead(200, {
        "content-type": "application/json; charset=utf-8",
        "cache-control": "no-store",
        "content-length": Buffer.byteLength(body),
      });
      if (method === "HEAD") res.end();
      else res.end(body);
      return;
    }
    if (!pathname.startsWith(BRAND_ASSET_PREFIX)) {
      res.writeHead(404, { "content-type": "text/plain; charset=utf-8" });
      res.end("not found");
      return;
    }
    let name;
    try {
      name = decodeURIComponent(pathname.slice(BRAND_ASSET_PREFIX.length));
    } catch {
      res.writeHead(400, { "content-type": "text/plain; charset=utf-8" });
      res.end("bad request");
      return;
    }
    if (
      name === "" ||
      name === "." ||
      name === ".." ||
      name.includes("/") ||
      name.includes("\\") ||
      !/^[A-Za-z0-9._-]+$/.test(name)
    ) {
      res.writeHead(400, { "content-type": "text/plain; charset=utf-8" });
      res.end("bad request");
      return;
    }
    const type = BRAND_CONTENT_TYPES[extname(name).toLowerCase()];
    if (type === undefined) {
      res.writeHead(404, { "content-type": "text/plain; charset=utf-8" });
      res.end("not found");
      return;
    }
    const directory = brandDirectory();
    const file = resolve(directory, name);
    if (!file.startsWith(resolve(directory) + sep)) {
      res.writeHead(400, { "content-type": "text/plain; charset=utf-8" });
      res.end("bad request");
      return;
    }
    let data;
    try {
      if (!statSync(file).isFile()) throw new Error("not a file");
      data = readFileSync(file);
    } catch {
      res.writeHead(404, { "content-type": "text/plain; charset=utf-8" });
      res.end("not found");
      return;
    }
    res.writeHead(200, {
      "content-type": type,
      "cache-control": "no-cache",
      "content-length": data.length,
    });
    if (method === "HEAD") res.end();
    else res.end(data);
  };
}

/** Redirect the static favicon/manifest paths to the runtime brand assets. */
export function createBrandRedirectHandler(field) {
  return (req, res) => {
    const method = String(req.method ?? "GET").toUpperCase();
    if (method !== "GET" && method !== "HEAD") {
      res.writeHead(405, { allow: "GET, HEAD", "content-type": "text/plain; charset=utf-8" });
      res.end("method not allowed");
      return;
    }
    const target = brandConfig()[field];
    if (typeof target !== "string" || target === "") {
      res.writeHead(404, { "content-type": "text/plain; charset=utf-8" });
      res.end("not found");
      return;
    }
    res.writeHead(302, { location: target, "cache-control": "no-store" });
    res.end();
  };
}

export function apply(ctx) {
    // Brand icons are a deployment-level concern; expose the optional public
    // route only on hosts that actually run the Web server.
    if (ctx && typeof ctx.inject === "function") {
      ctx.inject(["webServer"], (host) => {
        const webServer =
          host?.webServer ??
          (typeof ctx.get === "function" ? ctx.get("webServer") : undefined);
        if (!webServer) return;
        const disposers = [];
        const register = (options) => {
          if (typeof webServer.register !== "function") return;
          try {
            const dispose = webServer.register(options);
            if (typeof dispose === "function") disposers.push(dispose);
          } catch {
            // A host may already own a static path; the client still updates it.
          }
        };
        register({
          kind: "prefix",
          path: BRAND_ROUTE,
          auth: "anonymous",
          handler: createBrandHandler(),
        });
        for (const [path, field] of [
          ["/favicon.svg", "favicon"],
          ["/favicon-dark.svg", "faviconDark"],
          ["/manifest.webmanifest", "manifest"],
        ]) {
          register({
            kind: "exact",
            path,
            auth: "anonymous",
            handler: createBrandRedirectHandler(field),
          });
        }
        if (typeof webServer.tapIndex === "function") {
          try {
            const disposeTap = webServer.tapIndex(createBrandIndexTransform());
            if (typeof disposeTap === "function") disposers.push(disposeTap);
          } catch {
            // A host without index transforms still gets the client-side title.
          }
        }
        if (disposers.length > 0) {
          const disposeAll = () => {
            for (const dispose of disposers) dispose();
          };
          if (typeof host?.effect === "function") host.effect(() => disposeAll);
          else if (typeof ctx.effect === "function") ctx.effect(() => disposeAll);
          else disposeAll();
        }
      });
    }
}
