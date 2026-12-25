import { describe, expect, it } from "vitest";
import {
  buildDefaultPathname,
  buildExtendPathname,
  getReferrerLocale,
  isExtendAccessAllowed,
  isExtendPathname,
  isSameOriginReferrer,
  normalizeBasePath,
} from "../src/lib/appMode";

describe("appMode path helpers and referrer guard", () => {
  it("normalizes base paths consistently", () => {
    expect(normalizeBasePath()).toBe("/");
    expect(normalizeBasePath("")).toBe("/");
    expect(normalizeBasePath(".")).toBe("/");
    expect(normalizeBasePath("./")).toBe("/");
    expect(normalizeBasePath("/")).toBe("/");
    expect(normalizeBasePath("Umaffinity")).toBe("/Umaffinity/");
    expect(normalizeBasePath("/Umaffinity")).toBe("/Umaffinity/");
    expect(normalizeBasePath("/Umaffinity/")).toBe("/Umaffinity/");
  });

  it("detects /extend/ routes and builds canonical mode pathnames", () => {
    expect(isExtendPathname("/extend")).toBe(true);
    expect(isExtendPathname("/extend/")).toBe(true);
    expect(isExtendPathname("/EXTEND/")).toBe(true);
    expect(isExtendPathname("/extend/index.html")).toBe(true);

    expect(isExtendPathname("/")).toBe(false);
    expect(isExtendPathname("/ja/")).toBe(false);
    expect(isExtendPathname("/en/")).toBe(false);
    expect(isExtendPathname("/extended/")).toBe(false);
    expect(isExtendPathname("/ja/extend/")).toBe(false);

    // Subpath deployment
    expect(isExtendPathname("/Umaffinity/extend", "/Umaffinity/")).toBe(true);
    expect(isExtendPathname("/Umaffinity/extend/", "/Umaffinity/")).toBe(true);
    expect(isExtendPathname("/Umaffinity/", "/Umaffinity/")).toBe(false);
    expect(isExtendPathname("/Umaffinity/ko/", "/Umaffinity/")).toBe(false);

    expect(buildExtendPathname("/")).toBe("/extend/");
    expect(buildExtendPathname("/Umaffinity/")).toBe("/Umaffinity/extend/");
    expect(buildDefaultPathname("/")).toBe("/");
    expect(buildDefaultPathname("/Umaffinity/")).toBe("/Umaffinity/");
  });

  it("allows only same-origin referrers and rejects spoofed or cross-origin origins", () => {
    const origin = "https://umaffinity.sumire.dev";
    expect(isSameOriginReferrer("https://umaffinity.sumire.dev/", origin)).toBe(true);
    expect(isSameOriginReferrer("https://umaffinity.sumire.dev/ja/", origin)).toBe(true);
    expect(isSameOriginReferrer("https://umaffinity.sumire.dev/extend/", origin)).toBe(true);

    expect(isSameOriginReferrer("", origin)).toBe(false);
    expect(isSameOriginReferrer("https://example.com/", origin)).toBe(false);
    expect(isSameOriginReferrer("https://umaffinity.sumire.dev.evil.com/", origin)).toBe(false);
    expect(isSameOriginReferrer("http://umaffinity.sumire.dev/", origin)).toBe(false);
    expect(isSameOriginReferrer("not-a-valid-url", origin)).toBe(false);
  });

  it("evaluates extended access permission from referrer or session flag", () => {
    const origin = "https://umaffinity.sumire.dev";
    expect(
      isExtendAccessAllowed({
        referrer: "https://umaffinity.sumire.dev/",
        origin,
        sessionAllowed: false,
      }),
    ).toBe(true);
    expect(
      isExtendAccessAllowed({
        referrer: "",
        origin,
        sessionAllowed: true,
      }),
    ).toBe(true);
    expect(
      isExtendAccessAllowed({
        referrer: "",
        origin,
        sessionAllowed: false,
      }),
    ).toBe(false);
    expect(
      isExtendAccessAllowed({
        referrer: "https://google.com/",
        origin,
        sessionAllowed: false,
      }),
    ).toBe(false);
  });

  it("extracts referrer locale only for same-origin localized paths", () => {
    const origin = "https://umaffinity.sumire.dev";
    expect(getReferrerLocale("https://umaffinity.sumire.dev/en/", origin)).toBe("en");
    expect(getReferrerLocale("https://umaffinity.sumire.dev/zh-tw/", origin)).toBe("zh-TW");
    expect(getReferrerLocale("https://umaffinity.sumire.dev/ko/", origin)).toBe("ko");
    expect(getReferrerLocale("https://umaffinity.sumire.dev/", origin)).toBeNull();
    expect(getReferrerLocale("https://umaffinity.sumire.dev/extend/", origin)).toBeNull();
    expect(getReferrerLocale("https://other.example/en/", origin)).toBeNull();

    expect(
      getReferrerLocale(
        "https://umaffinity.sumire.dev/Umaffinity/zh-cn/",
        origin,
        "/Umaffinity/",
      ),
    ).toBe("zh-CN");
  });
});
