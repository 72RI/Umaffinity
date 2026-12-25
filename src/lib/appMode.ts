/**
 * App mode detection, /extend/ path helpers, and referrer + sessionStorage access guard.
 */

import { getLocaleFromPathname, isSupportedLocale, type LocaleCode } from "../i18n";

export type AppMode = "default" | "extend";

export const EXTEND_PATH_SEGMENT = "extend";
export const EXTEND_SESSION_KEY = "umaffinity:extend_allowed";
export const EXTEND_LOCALE_HANDOFF_KEY = "umaffinity:extend_locale";

let defaultPageshowListenerAttached = false;

export function normalizeBasePath(raw?: string): string {
  if (!raw || raw === "." || raw === "./") return "/";
  const withLead = raw.startsWith("/") ? raw : `/${raw}`;
  return withLead.endsWith("/") ? withLead : `${withLead}/`;
}

export function getAppBasePath(): string {
  return normalizeBasePath(import.meta.env?.BASE_URL ?? "/");
}

export function isExtendPathname(pathname: string, basePath = "/"): boolean {
  const normBase = normalizeBasePath(basePath);
  let rest = pathname;
  if (normBase !== "/" && rest.startsWith(normBase)) {
    rest = rest.slice(normBase.length);
  } else if (rest.startsWith("/")) {
    rest = rest.slice(1);
  }
  const firstSegment = rest.split("/")[0]?.toLowerCase() ?? "";
  return firstSegment === EXTEND_PATH_SEGMENT;
}

export function buildExtendPathname(basePath = "/"): string {
  return `${normalizeBasePath(basePath)}${EXTEND_PATH_SEGMENT}/`;
}

export function buildDefaultPathname(basePath = "/"): string {
  return normalizeBasePath(basePath);
}

export function isSameOriginReferrer(referrer: string, origin: string): boolean {
  if (!referrer || !origin) return false;
  try {
    const parsed = new URL(referrer);
    return parsed.origin === origin;
  } catch {
    return false;
  }
}

export function isExtendAccessAllowed(params: {
  referrer: string;
  origin: string;
  sessionAllowed: boolean;
}): boolean {
  return params.sessionAllowed || isSameOriginReferrer(params.referrer, params.origin);
}

export function getReferrerLocale(
  referrer: string,
  origin: string,
  basePath = "/",
): LocaleCode | null {
  if (!isSameOriginReferrer(referrer, origin)) return null;
  try {
    const parsed = new URL(referrer);
    return getLocaleFromPathname(parsed.pathname, basePath);
  } catch {
    return null;
  }
}

export function readExtendSessionAllowed(): boolean {
  if (typeof window === "undefined") return false;
  try {
    return window.sessionStorage.getItem(EXTEND_SESSION_KEY) === "1";
  } catch {
    return false;
  }
}

export function markExtendSessionAllowed(): void {
  if (typeof window === "undefined") return;
  try {
    window.sessionStorage.setItem(EXTEND_SESSION_KEY, "1");
  } catch {
    // Ignore storage access errors in restricted contexts
  }
}

export function clearExtendSessionAllowed(): void {
  if (typeof window === "undefined") return;
  try {
    window.sessionStorage.removeItem(EXTEND_SESSION_KEY);
  } catch {
    // Ignore storage access errors in restricted contexts
  }
}

function hasExtendLocaleHandoff(): boolean {
  if (typeof window === "undefined") return false;
  try {
    return window.sessionStorage.getItem(EXTEND_LOCALE_HANDOFF_KEY) !== null;
  } catch {
    return false;
  }
}

export function setExtendLocaleHandoff(locale: LocaleCode): void {
  if (typeof window === "undefined") return;
  try {
    window.sessionStorage.setItem(EXTEND_LOCALE_HANDOFF_KEY, locale);
  } catch {
    // Ignore storage access errors in restricted contexts
  }
}

export function consumeExtendLocaleHandoff(): LocaleCode | null {
  if (typeof window === "undefined") return null;
  try {
    const raw = window.sessionStorage.getItem(EXTEND_LOCALE_HANDOFF_KEY);
    if (raw !== null) {
      window.sessionStorage.removeItem(EXTEND_LOCALE_HANDOFF_KEY);
    }
    return isSupportedLocale(raw) ? raw : null;
  } catch {
    return null;
  }
}

export function detectAppMode(basePath = getAppBasePath()): AppMode {
  if (typeof window !== "undefined" && isExtendPathname(window.location.pathname, basePath)) {
    return "extend";
  }
  if (typeof document !== "undefined" && document.documentElement.dataset.appMode === "extend") {
    return "extend";
  }
  return "default";
}

/**
 * Runtime guard run before Svelte mounts:
 * - On default routes, clears the per-tab extend permission flag immediately and on bfcache `pageshow`.
 * - On /extend/, redirects direct visits without same-origin referrer or session flag back to basePath.
 */
export function enforceExtendGuard(basePath = getAppBasePath()): boolean {
  if (typeof window === "undefined") return true;

  if (!isExtendPathname(window.location.pathname, basePath)) {
    clearExtendSessionAllowed();
    if (!defaultPageshowListenerAttached) {
      defaultPageshowListenerAttached = true;
      window.addEventListener("pageshow", () => {
        if (!isExtendPathname(window.location.pathname, basePath)) {
          clearExtendSessionAllowed();
        }
      });
    }
    return true;
  }

  const hadSession = readExtendSessionAllowed();
  const allowed = isExtendAccessAllowed({
    referrer: document.referrer,
    origin: window.location.origin,
    sessionAllowed: hadSession,
  });

  if (!allowed) {
    window.location.replace(buildDefaultPathname(basePath));
    return false;
  }

  if (!hadSession) {
    const refLocale = getReferrerLocale(document.referrer, window.location.origin, basePath);
    if (refLocale && !hasExtendLocaleHandoff()) {
      setExtendLocaleHandoff(refLocale);
    }
  }

  markExtendSessionAllowed();

  const canonicalExtend = buildExtendPathname(basePath);
  if (window.location.pathname !== canonicalExtend) {
    try {
      window.history.replaceState(
        window.history.state,
        "",
        `${canonicalExtend}${window.location.search}${window.location.hash}`,
      );
    } catch {
      // Ignore in restricted history contexts
    }
  }

  return true;
}
