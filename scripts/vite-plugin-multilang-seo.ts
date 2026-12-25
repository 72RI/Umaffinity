/**
 * Vite plugin for 5-language static HTML generation, hreflang SEO tags,
 * multilingual sitemap.xml, robots.txt, and Cloudflare Pages _headers / _redirects.
 *
 * Works seamlessly across:
 * - Cloudflare Pages (*.pages.dev or custom subdomain: VITE_BASE_PATH="/")
 * - GitHub Pages (VITE_BASE_PATH="/Umaffinity/")
 */

import { readFileSync } from "node:fs";
import { resolve } from "node:path";
import type { Plugin, ResolvedConfig } from "vite";

export interface LocaleSeoSpec {
  code: "ja" | "en" | "zh-TW" | "zh-CN" | "ko";
  slug: string;
  htmlLang: string;
  hreflang: string;
  ogLocale: string;
  nativeLabel: string;
}

export const SEO_LOCALE_SPECS: readonly LocaleSeoSpec[] = [
  {
    code: "ja",
    slug: "ja",
    htmlLang: "ja",
    hreflang: "ja",
    ogLocale: "ja_JP",
    nativeLabel: "日本語",
  },
  {
    code: "en",
    slug: "en",
    htmlLang: "en",
    hreflang: "en",
    ogLocale: "en_US",
    nativeLabel: "English",
  },
  {
    code: "zh-TW",
    slug: "zh-tw",
    htmlLang: "zh-Hant",
    hreflang: "zh-Hant",
    ogLocale: "zh_TW",
    nativeLabel: "繁體中文",
  },
  {
    code: "zh-CN",
    slug: "zh-cn",
    htmlLang: "zh-Hans",
    hreflang: "zh-Hans",
    ogLocale: "zh_CN",
    nativeLabel: "简体中文",
  },
  {
    code: "ko",
    slug: "ko",
    htmlLang: "ko",
    hreflang: "ko",
    ogLocale: "ko_KR",
    nativeLabel: "한국어",
  },
];

interface LocaleUiFile {
  ui: Record<string, string>;
}

function escapeHtml(str: string): string {
  return str
    .replace(/&/g, "&amp;")
    .replace(/</g, "&lt;")
    .replace(/>/g, "&gt;")
    .replace(/"/g, "&quot;");
}

function normalizeBasePath(base: string): string {
  if (!base || base === "." || base === "./") return "/";
  const withLead = base.startsWith("/") ? base : `/${base}`;
  return withLead.endsWith("/") ? withLead : `${withLead}/`;
}

function normalizeSiteOrigin(raw?: string): string {
  const candidate = (raw || "").trim();
  if (!candidate) return "https://umaffinity.sumire.dev";
  const withScheme = /^https?:\/\//i.test(candidate)
    ? candidate
    : `https://${candidate}`;
  return withScheme.replace(/\/+$/, "");
}

function loadLocaleSeoText(
  rootDir: string,
  code: LocaleSeoSpec["code"],
): { title: string; description: string; noscriptBody: string } {
  const filePath = resolve(rootDir, `src/i18n/locales/${code}.json`);
  const parsed = JSON.parse(readFileSync(filePath, "utf-8")) as LocaleUiFile;
  return {
    title: parsed.ui["seo.title"] || "Umaffinity",
    description: parsed.ui["seo.description"] || "",
    noscriptBody: parsed.ui["seo.noscript_body"] || "",
  };
}

function buildAbsoluteUrl(
  siteOrigin: string,
  basePath: string,
  slug: string | null,
): string {
  // If siteOrigin already ends with the same non-root basePath, avoid duplicating it
  const cleanBase = normalizeBasePath(basePath);
  const baseNoTrail = cleanBase === "/" ? "" : cleanBase.replace(/\/$/, "");
  const rootUrl =
    baseNoTrail && siteOrigin.endsWith(baseNoTrail)
      ? `${siteOrigin}/`
      : `${siteOrigin}${cleanBase}`;
  return slug ? `${rootUrl}${slug}/` : rootUrl;
}

function buildHeadTags(
  siteOrigin: string,
  basePath: string,
  spec: LocaleSeoSpec,
  isRootDefault: boolean,
  seo: { title: string; description: string },
): string {
  const canonicalUrl = buildAbsoluteUrl(
    siteOrigin,
    basePath,
    isRootDefault ? null : spec.slug,
  );
  const rootUrl = buildAbsoluteUrl(siteOrigin, basePath, null);

  const alternateLinks = [
    ...SEO_LOCALE_SPECS.map(
      (s) =>
        `    <link rel="alternate" hreflang="${s.hreflang}" href="${escapeHtml(buildAbsoluteUrl(siteOrigin, basePath, s.slug))}" />`,
    ),
    `    <link rel="alternate" hreflang="x-default" href="${escapeHtml(rootUrl)}" />`,
  ].join("\n");

  const ogAlternateLocales = SEO_LOCALE_SPECS.filter((s) => s.code !== spec.code)
    .map(
      (s) => `    <meta property="og:locale:alternate" content="${s.ogLocale}" />`,
    )
    .join("\n");

  return [
    `    <meta name="description" content="${escapeHtml(seo.description)}" />`,
    `    <link rel="canonical" href="${escapeHtml(canonicalUrl)}" />`,
    alternateLinks,
    `    <meta property="og:type" content="website" />`,
    `    <meta property="og:site_name" content="Umaffinity" />`,
    `    <meta property="og:title" content="${escapeHtml(seo.title)}" />`,
    `    <meta property="og:description" content="${escapeHtml(seo.description)}" />`,
    `    <meta property="og:url" content="${escapeHtml(canonicalUrl)}" />`,
    `    <meta property="og:locale" content="${spec.ogLocale}" />`,
    ogAlternateLocales,
    `    <meta name="twitter:card" content="summary" />`,
    `    <meta name="twitter:title" content="${escapeHtml(seo.title)}" />`,
    `    <meta name="twitter:description" content="${escapeHtml(seo.description)}" />`,
  ].join("\n");
}

function buildNoscriptBlock(
  basePath: string,
  seo: { title: string; description: string; noscriptBody: string },
): string {
  const cleanBase = normalizeBasePath(basePath);
  const links = SEO_LOCALE_SPECS.map(
    (s) =>
      `<a href="${cleanBase}${s.slug}/" hreflang="${s.hreflang}">${escapeHtml(s.nativeLabel)}</a>`,
  ).join(" | ");

  return [
    `    <noscript>`,
    `      <main style="max-width:48rem;margin:2rem auto;padding:1rem;font-family:sans-serif;line-height:1.6">`,
    `        <h1>${escapeHtml(seo.title)}</h1>`,
    `        <p>${escapeHtml(seo.description)}</p>`,
    `        <p>${escapeHtml(seo.noscriptBody)}</p>`,
    `        <nav aria-label="Languages">${links}</nav>`,
    `      </main>`,
    `    </noscript>`,
  ].join("\n");
}

function renderLocalizedHtml(
  templateHtml: string,
  siteOrigin: string,
  basePath: string,
  spec: LocaleSeoSpec,
  isRootDefault: boolean,
  seo: { title: string; description: string; noscriptBody: string },
): string {
  const htmlAttr = isRootDefault
    ? `<html lang="${spec.htmlLang}">`
    : `<html lang="${spec.htmlLang}" data-page-locale="${spec.code}">`;

  let html = templateHtml.replace(/<html\b[^>]*>/i, htmlAttr);
  html = html.replace(
    /<title>[\s\S]*?<\/title>/i,
    `<title>${escapeHtml(seo.title)}</title>`,
  );

  const seoTags = buildHeadTags(siteOrigin, basePath, spec, isRootDefault, seo);
  html = html.replace(/\s*<\/head>/i, `\n${seoTags}\n  </head>`);

  const noscript = buildNoscriptBlock(basePath, seo);
  html = html.replace('<div id="app"></div>', `<div id="app"></div>\n${noscript}`);
  return html;
}

function buildSitemapXml(siteOrigin: string, basePath: string): string {
  const rootUrl = buildAbsoluteUrl(siteOrigin, basePath, null);
  const urls = [rootUrl, ...SEO_LOCALE_SPECS.map((s) => buildAbsoluteUrl(siteOrigin, basePath, s.slug))];

  const xhtmlLinks = [
    ...SEO_LOCALE_SPECS.map(
      (s) =>
        `    <xhtml:link rel="alternate" hreflang="${s.hreflang}" href="${escapeHtml(buildAbsoluteUrl(siteOrigin, basePath, s.slug))}" />`,
    ),
    `    <xhtml:link rel="alternate" hreflang="x-default" href="${escapeHtml(rootUrl)}" />`,
  ].join("\n");

  const entries = urls
    .map(
      (loc) =>
        `  <url>\n    <loc>${escapeHtml(loc)}</loc>\n${xhtmlLinks}\n  </url>`,
    )
    .join("\n");

  return [
    `<?xml version="1.0" encoding="UTF-8"?>`,
    `<urlset xmlns="http://www.sitemaps.org/schemas/sitemap/0.9"`,
    `        xmlns:xhtml="http://www.w3.org/1999/xhtml">`,
    entries,
    `</urlset>`,
    "",
  ].join("\n");
}

function buildRobotsTxt(siteOrigin: string, basePath: string): string {
  const sitemapUrl = `${buildAbsoluteUrl(siteOrigin, basePath, null)}sitemap.xml`;
  return `User-agent: *\nAllow: /\n\nSitemap: ${sitemapUrl}\n`;
}

function buildExtendHeadGuardScript(basePath: string): string {
  const cleanBase = normalizeBasePath(basePath);
  return `    <script>(function(){try{var o=window.location.origin,r=document.referrer||"",byRef=!!o&&(r===o||r.indexOf(o+"/")===0),bySess=false;try{bySess=window.sessionStorage.getItem("umaffinity:extend_allowed")==="1"}catch(e){}if(!byRef&&!bySess){window.location.replace(${JSON.stringify(cleanBase)})}}catch(e){window.location.replace(${JSON.stringify(cleanBase)})}})();</script>`;
}

function renderExtendHtml(templateHtml: string, basePath: string): string {
  const cleanBase = normalizeBasePath(basePath);
  let html = templateHtml.replace(
    /<html\b[^>]*>/i,
    `<html lang="en" data-app-mode="extend">`,
  );
  html = html.replace(/<title>[\s\S]*?<\/title>/i, `<title>Umaffinity</title>`);

  const guardBlock = [
    `    <meta name="robots" content="noindex, nofollow" />`,
    buildExtendHeadGuardScript(cleanBase),
    `    <noscript><meta http-equiv="refresh" content="0;url=${escapeHtml(cleanBase)}" /></noscript>`,
  ].join("\n");

  if (/<meta\s+charset=[^>]*>/i.test(html)) {
    html = html.replace(/(<meta\s+charset=[^>]*>)/i, `$1\n${guardBlock}`);
  } else {
    html = html.replace(/(<head[^>]*>)/i, `$1\n${guardBlock}`);
  }
  return html;
}

function buildCloudflareHeaders(): string {
  return [
    "/*",
    "  X-Content-Type-Options: nosniff",
    "  Referrer-Policy: strict-origin-when-cross-origin",
    "",
    "/extend",
    "  X-Robots-Tag: noindex, nofollow",
    "",
    "/extend/*",
    "  X-Robots-Tag: noindex, nofollow",
    "",
    "/assets/*",
    "  Cache-Control: public, max-age=31536000, immutable",
    "",
    "/sw.js",
    "  Cache-Control: public, max-age=0, must-revalidate",
    "",
    "/manifest.webmanifest",
    "  Cache-Control: public, max-age=0, must-revalidate",
    "",
    "/data/version.json",
    "  Cache-Control: public, max-age=0, must-revalidate",
    "",
    "/data/source.kt",
    "  Cache-Control: public, max-age=0, must-revalidate",
    "",
  ].join("\n");
}

function buildCloudflareRedirects(): string {
  // Normalize legacy /zh and uppercase Chinese locale paths to canonical lowercase slugs.
  // Note: Cloudflare Pages automatically handles trailing-slash canonicalization for directories (/ja -> /ja/).
  return [
    "/zh /zh-cn/ 301",
    "/zh/ /zh-cn/ 301",
    "/zh-TW /zh-tw/ 301",
    "/zh-TW/ /zh-tw/ 301",
    "/zh-CN /zh-cn/ 301",
    "/zh-CN/ /zh-cn/ 301",
    "",
  ].join("\n");
}

export interface MultilangSeoPluginOptions {
  siteUrl?: string;
}

export function multilangSeoPlugin(
  options: MultilangSeoPluginOptions = {},
): Plugin {
  let config: ResolvedConfig;
  let siteOrigin = "";
  let basePath = "/";

  const slugToSpec = new Map(SEO_LOCALE_SPECS.map((s) => [s.slug, s]));
  const enSpec = SEO_LOCALE_SPECS.find((s) => s.code === "en")!;

  return {
    name: "umaffinity-multilang-seo",
    enforce: "post",

    configResolved(resolved) {
      config = resolved;
      basePath = normalizeBasePath(resolved.base);
      // Note: Do NOT read CF_PAGES_URL here — Cloudflare sets CF_PAGES_URL to the ephemeral
      // per-deployment hash URL (https://<hash>.<project>.pages.dev), which must never be used
      // as canonical/sitemap URL. Configure VITE_SITE_URL in Cloudflare Pages env vars if using
      // a different project slug or custom subdomain.
      siteOrigin = normalizeSiteOrigin(
        options.siteUrl || process.env.VITE_SITE_URL,
      );
    },

    configureServer(server) {
      server.middlewares.use(async (req, res, next) => {
        const rawUrl = req.url ?? "";
        const pathname = rawUrl.split("?")[0] ?? "";
        if (!pathname || pathname.includes(".")) {
          next();
          return;
        }

        // Match /extend, /extend/, /ja, /ja/, /en/, /zh-tw/, /zh-cn/, /ko/ in dev mode
        const stripped =
          basePath !== "/" && pathname.startsWith(basePath)
            ? pathname.slice(basePath.length)
            : pathname.replace(/^\/+/, "");
        const slug = stripped.replace(/\/+$/, "").toLowerCase();

        if (slug === "extend") {
          try {
            const rawHtml = readFileSync(resolve(config.root, "index.html"), "utf-8");
            const transformed = await server.transformIndexHtml(rawUrl, rawHtml);
            const extendHtml = renderExtendHtml(transformed, basePath);
            res.statusCode = 200;
            res.setHeader("Content-Type", "text/html; charset=utf-8");
            res.setHeader("X-Robots-Tag", "noindex, nofollow");
            res.end(extendHtml);
          } catch (err) {
            next(err as Error);
          }
          return;
        }

        const spec = slugToSpec.get(slug);
        if (!spec) {
          next();
          return;
        }

        try {
          const rawHtml = readFileSync(resolve(config.root, "index.html"), "utf-8");
          const transformed = await server.transformIndexHtml(rawUrl, rawHtml);
          const seo = loadLocaleSeoText(config.root, spec.code);
          const localized = renderLocalizedHtml(
            transformed,
            siteOrigin,
            basePath,
            spec,
            false,
            seo,
          );
          res.statusCode = 200;
          res.setHeader("Content-Type", "text/html; charset=utf-8");
          res.end(localized);
        } catch (err) {
          next(err as Error);
        }
      });
    },

    generateBundle(_outputOptions, bundle) {
      const rootAsset = bundle["index.html"];
      if (!rootAsset || rootAsset.type !== "asset") {
        return;
      }

      const templateHtml =
        typeof rootAsset.source === "string"
          ? rootAsset.source
          : Buffer.from(rootAsset.source).toString("utf-8");

      // 1. Enrich root index.html (x-default, English fallback metadata for crawlers)
      const enSeo = loadLocaleSeoText(config.root, "en");
      rootAsset.source = renderLocalizedHtml(
        templateHtml,
        siteOrigin,
        basePath,
        enSpec,
        true,
        enSeo,
      );

      // 2. Emit localized HTML entry for each of the 5 languages (/ja/, /en/, /zh-tw/, /zh-cn/, /ko/)
      for (const spec of SEO_LOCALE_SPECS) {
        const seo = loadLocaleSeoText(config.root, spec.code);
        const localizedHtml = renderLocalizedHtml(
          templateHtml,
          siteOrigin,
          basePath,
          spec,
          false,
          seo,
        );
        this.emitFile({
          type: "asset",
          fileName: `${spec.slug}/index.html`,
          source: localizedHtml,
        });
      }

      // 2b. Emit noindex Extended Mode entry (/extend/) with pre-render referrer guard
      this.emitFile({
        type: "asset",
        fileName: "extend/index.html",
        source: renderExtendHtml(templateHtml, basePath),
      });

      // 3. Emit multilingual sitemap.xml & robots.txt
      this.emitFile({
        type: "asset",
        fileName: "sitemap.xml",
        source: buildSitemapXml(siteOrigin, basePath),
      });
      this.emitFile({
        type: "asset",
        fileName: "robots.txt",
        source: buildRobotsTxt(siteOrigin, basePath),
      });

      // 4. Emit Cloudflare Pages _headers and _redirects
      this.emitFile({
        type: "asset",
        fileName: "_headers",
        source: buildCloudflareHeaders(),
      });
      if (basePath === "/") {
        this.emitFile({
          type: "asset",
          fileName: "_redirects",
          source: buildCloudflareRedirects(),
        });
      }
    },
  };
}
