import assert from "node:assert/strict";
import test from "node:test";
import { browserAddress, browserAddressLabel, browserPageAddress, browserSite, browserSiteFromInput, isBrowserPageUrl, withoutSignIn } from "./browser";

test("the address field reads addresses, files and words as a browser does", () => {
  const read: Array<[typed: string, opens: string | undefined]> = [
    ["example.com", "https://example.com/"],
    [" Example.com/a?b=1#c ", "https://example.com/a?b=1#c"],
    ["example.com:8443/x", "https://example.com:8443/x"],
    ["localhost:3000", "http://localhost:3000/"],
    ["app.localhost:3000/x", "http://app.localhost:3000/x"],
    ["127.0.0.1:5173", "http://127.0.0.1:5173/"],
    ["192.168.1.20", "http://192.168.1.20/"],
    ["[::1]:4321", "http://[::1]:4321/"],
    ["HTTP://example.com", "http://example.com/"],
    ["file:///tmp/a.html", "file:///tmp/a.html"],
    ["/tmp/a b#1?.html", "file:///tmp/a%20b%231%3F.html"],
    ["C:\\site\\a b.html", "file:///C:/site/a%20b.html"],
    ["d:/site/a.html", "file:///d:/site/a.html"],
    ["about:blank", "about:blank"],
    ["react useEffect cleanup", "https://www.google.com/search?q=react%20useEffect%20cleanup"],
    ["node.js streams", "https://www.google.com/search?q=node.js%20streams"],
    ["localhostess", "https://www.google.com/search?q=localhostess"],
    ["", undefined],
    ["   ", undefined],
    // Never a page, and never words sent to a search engine.
    ["javascript:alert(1)", undefined],
    ["data:text/html,<b>x", undefined],
    ["mailto:a@example.com", undefined],
    ["accordagents://x", undefined],
    ["http://", undefined],
    ["~/notes/a.html", undefined],
    ["~", undefined],
    ["//share/a.html", undefined],
    ["\\\\share\\a.html", undefined],
    ["~\\notes\\a.html", undefined]
  ];
  for (const [typed, opens] of read) {
    assert.equal(browserAddress(typed), opens, typed);
    assert.equal(browserPageAddress(typed), opens?.startsWith("https://www.google.com/search") ? undefined : opens, typed);
  }
});

test("an address is kept without the name and password in it", () => {
  assert.equal(withoutSignIn("https://me:secret@staging.example.com/a?b#c"), "https://staging.example.com/a?b#c");
  for (const url of ["https://example.com/@me", "file:///a", "about:blank", ""]) assert.equal(withoutSignIn(url), url);
});

test("only pages open in a tab", () => {
  for (const url of ["https://a.b/", "http://localhost/", "file:///a", "about:blank"]) assert.equal(isBrowserPageUrl(url), true, url);
  for (const url of ["javascript:1", "data:text/html,x", "about:config", "chrome://settings", "devtools://x", "", "a.b"]) assert.equal(isBrowserPageUrl(url), false, url);
});

test("a site has one name however its address is written, and a look-alike has another", () => {
  for (const url of ["https://www.Example.com/a", "http://example.com", "https://example.com:443/?q"]) assert.equal(browserSite(url), "example.com", url);
  const others: Array<[string, string | undefined]> = [
    ["https://example.com:8443/", "example.com:8443"],
    ["https://example.com.evil.dev/", "example.com.evil.dev"],
    ["https://example.com@evil.dev/", "evil.dev"],
    ["https://notexample.com/", "notexample.com"],
    ["https://sub.example.com/", "sub.example.com"],
    ["file:///example.com", undefined],
    ["not an address", undefined]
  ];
  for (const [url, site] of others) assert.equal(browserSite(url), site, url);
  assert.equal(browserSiteFromInput(" https://www.Linear.app/team "), "linear.app");
  assert.equal(browserSiteFromInput("linear.app:8080/x"), "linear.app:8080");
  for (const typed of ["two words", "/Users/me/site", "~/site", "./site", "file:///tmp/a.html", "ftp://example.com", "mailto:a@example.com"]) {
    assert.equal(browserSiteFromInput(typed), undefined, typed);
  }
});

test("an address is written short, a file by its path", () => {
  assert.equal(browserAddressLabel("https://www.example.com/"), "example.com");
  assert.equal(browserAddressLabel("http://localhost:3000/a?b#c"), "localhost:3000/a?b#c");
  assert.equal(browserAddressLabel("file:///tmp/a%20b.html"), "/tmp/a b.html");
  assert.equal(browserAddressLabel("file:///C:/site/a.html"), "C:/site/a.html");
  assert.equal(browserAddressLabel("file:///tmp/100%.html"), "/tmp/100%.html");
});
