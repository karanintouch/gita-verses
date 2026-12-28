"use strict";
const { test, before, after } = require("node:test");
const assert = require("node:assert/strict");
const { chromium } = require("playwright");
const { startServer } = require("./helpers/server");
const { extractTags } = require("./helpers/extractTags");

let server, baseUrl, browser, page;

before(async () => {
  const started = await startServer();
  server = started.server;
  baseUrl = started.url;
  browser = await chromium.launch({
    executablePath: process.env.PLAYWRIGHT_CHROMIUM_PATH || undefined,
  });
  page = await browser.newPage({ viewport: { width: 1400, height: 900 } });
  // Set this before the app's own boot() ever runs (not after), or its
  // 700ms auto-start guided tour can fire mid-test and interfere — e.g. it
  // force-closes the mobile sidebar as its first step.
  await page.addInitScript(() => {
    try {
      localStorage.setItem("gita-tour-done", "1");
    } catch (e) {}
  });
  // headless Chrome can really enter full screen, which locks the test window
  // size; these tests check the page behaviour, so switch the real API off here
  await page.addInitScript(() => {
    Element.prototype.requestFullscreen = undefined;
  });
});

after(async () => {
  await browser.close();
  await new Promise((resolve) => server.close(resolve));
});


async function goto(query) {
  // Track uncaught exceptions in the app's own JS, not network/resource
  // noise (blocked font CDNs, missing favicon, etc. vary by environment
  // and aren't a regression in the app itself).
  const pageErrors = [];
  page.removeAllListeners("pageerror");
  page.on("pageerror", (err) => pageErrors.push(String(err)));
  await page.goto(`${baseUrl}/index.html${query || ""}`);
  await page.waitForSelector("#sanskrit");
  return pageErrors;
}

async function openSettings() {
  await page.click("#settings-btn-d");
  await page.waitForSelector("#settings-panel.open");
}

async function closeSettings() {
  await page.click("#settings-close");
  await page.waitForTimeout(150);
}

async function isLangOn(key) {
  return (await page.getAttribute(`[data-lang="${key}"]`, "aria-pressed")) === "true";
}

// The app refuses to switch off the last active language (by design), so
// flip any language ON first, then switch the others OFF — never the
// reverse order, or a same-language toggle silently no-ops.
async function setLangs({ en, hi }) {
  await openSettings();
  if (en && !(await isLangOn("en"))) await page.click('[data-lang="en"]');
  if (hi && !(await isLangOn("hi"))) await page.click('[data-lang="hi"]');
  if (!en && (await isLangOn("en"))) await page.click('[data-lang="en"]');
  if (!hi && (await isLangOn("hi"))) await page.click('[data-lang="hi"]');
  await closeSettings();
}

test("page boots on verse 2.47 with no console errors", async () => {
  const errors = await goto("?c=2&v=47");
  assert.deepEqual(errors, []);
  const title = await page.textContent("#verse-title");
  assert.equal(title, "Bhagavad Gita 2.47");
  const sanskrit = await page.textContent("#sanskrit");
  assert.ok(sanskrit.includes("कर्मण्येवाधिकारस्ते"));
});

test("a verse tagged as both instruction and promise renders two distinct, non-overlapping dots", async () => {
  const { instructions, promises } = extractTags();
  const both = instructions.filter((ref) => promises.includes(ref));
  assert.ok(both.length > 0, "expected at least one verse tagged as both instruction and promise");
  const [c, v] = both[0].split(".");

  await goto(`?c=1&v=1`); // land on an unselected verse so the dual-tag verse isn't highlighted
  const chBtn = await page.$(`.chapter[data-chapter="${c}"] .chapter-btn`);
  await chBtn.click();
  const vBtn = await page.waitForSelector(`.v-btn[data-ref="${c}.${v}"]`);
  await vBtn.scrollIntoViewIfNeeded();

  const dots = await vBtn.$$(".dot");
  assert.equal(dots.length, 2, `expected 2 dots on ${c}.${v}, found ${dots.length}`);

  const boxes = await Promise.all(dots.map((d) => d.boundingBox()));
  assert.ok(boxes.every(Boolean), "dot bounding boxes should be measurable");
  const xs = boxes.map((b) => Math.round(b.x));
  assert.notEqual(xs[0], xs[1], `dots overlap at the same x position (${xs.join(", ")})`);
});

test("switching to Hindi-only updates chapter name + meaning in the sidebar", async () => {
  await goto("?c=2&v=47");
  const before_ = await page.textContent('.chapter[data-chapter="1"] .chapter-btn .sk');
  assert.equal(before_.trim(), "Arjun Viṣhād Yog");

  await setLangs({ en: false, hi: true });

  const sk = await page.textContent('.chapter[data-chapter="1"] .chapter-btn .sk');
  const en = await page.textContent('.chapter[data-chapter="1"] .chapter-btn .en');
  assert.equal(sk.trim(), "अर्जुनविषादयोग");
  assert.equal(en.trim(), "अर्जुन की दुविधा");

  const eyebrow = await page.textContent("#chap-eyebrow");
  assert.ok(eyebrow.includes("दिव्य ज्ञान"), `eyebrow should show Hindi meaning, got: ${eyebrow}`);

  // restore default so later tests aren't affected by saved prefs
  await setLangs({ en: true, hi: false });
  const skRestored = await page.textContent('.chapter[data-chapter="1"] .chapter-btn .sk');
  assert.equal(skRestored.trim(), "Arjun Viṣhād Yog");
});

test("dark theme actually changes the background color (not a no-op)", async () => {
  await goto("?c=2&v=47");
  const lightBg = await page.evaluate(() => getComputedStyle(document.body).backgroundColor);

  await openSettings();
  await page.click('[data-theme-opt="dark"]');
  await closeSettings();
  const darkBg = await page.evaluate(() => getComputedStyle(document.body).backgroundColor);

  assert.notEqual(lightBg, darkBg);

  // reset to auto for subsequent tests
  await openSettings();
  await page.click('[data-theme-opt="auto"]');
  await closeSettings();
});

test("Instructions filter shows exactly as many verses as the INSTRUCTIONS array", async () => {
  const { instructions } = extractTags();
  await goto("?c=2&v=47");
  await page.click('.tab[data-filter="instruction"]');
  await page.waitForTimeout(150);
  const center = await page.textContent("#topbar-center");
  const match = center.match(/of\s+(\d+)/);
  assert.ok(match, `could not parse total from "${center}"`);
  assert.equal(parseInt(match[1], 10), instructions.length);
});

test("jump-to-verse form navigates directly to the requested verse", async () => {
  await goto("?c=2&v=47");
  await page.fill("#jump-input", "5.10");
  await page.press("#jump-input", "Enter");
  await page.waitForFunction(() => document.getElementById("verse-title").textContent.includes("5.10"));
  const title = await page.textContent("#verse-title");
  assert.equal(title, "Bhagavad Gita 5.10");
});

test("mobile: the menu button opens the sidebar and isn't blocked by the off-canvas close button", async () => {
  // Regression test: #sidebar-close used to be display:inline-flex at all
  // times on mobile, positioned just off the sidebar's right edge. At
  // narrow viewports the sidebar shrinks to its min-width, which shifted
  // the close button back on-screen, directly on top of #menu-btn, and
  // silently swallowed every tap on it.
  await page.setViewportSize({ width: 320, height: 640 });
  await goto("?c=2&v=47");

  const menuBox = await page.$eval("#menu-btn", (el) => {
    const r = el.getBoundingClientRect();
    return { x: r.x, y: r.y, w: r.width, h: r.height };
  });
  const hitsMenuBtn = await page.evaluate(
    ({ x, y }) => {
      const el = document.elementFromPoint(x, y);
      return !!(el && el.closest("#menu-btn"));
    },
    { x: menuBox.x + menuBox.w / 2, y: menuBox.y + menuBox.h / 2 }
  );
  assert.ok(hitsMenuBtn, "a tap at the menu button's center should hit the menu button, not a hidden overlay");

  await page.click("#menu-btn", { force: true });
  await page.waitForSelector("#sidebar.open");
  await page.click("#sidebar-close");
  // wait for the .28s slide-out CSS transition to actually finish, not just
  // for the "open" class to be removed — otherwise the sidebar is still
  // mid-animation and legitimately overlaps menu-btn, which is a timing
  // artifact of this test, not the bug being guarded against here
  await page.waitForFunction(() => document.getElementById("sidebar").getBoundingClientRect().right <= 0);
  // the actual regression only shows up on a *second* open, once the
  // sidebar has been closed once already
  await page.click("#menu-btn", { force: true });
  await page.waitForSelector("#sidebar.open");

  await page.setViewportSize({ width: 1400, height: 900 });
});

test("instructions/promises info popover opens on tap and defines both terms", async () => {
  await goto("?c=2&v=47");
  await page.click("#filter-tabs .tab-info");
  await page.waitForSelector("#info-popover.show");
  const text = await page.textContent("#info-popover");
  assert.match(text, /Instructions/);
  assert.match(text, /Promises/);

  await page.click("#info-scrim", { position: { x: 5, y: 5 } });
  await page.waitForSelector("#info-popover", { state: "hidden" });
});

// Playwright has no built-in "drag a real touchscreen finger" primitive with
// exact deltas, so these dispatch synthetic TouchEvents directly — the same
// events wireSwipeGestures() itself listens for.
async function swipe(startX, startY, endX, endY) {
  await page.evaluate(
    ({ startX, startY, endX, endY }) => {
      const el = document.getElementById("content-pane");
      function fire(type, x, y) {
        const touch = new Touch({ identifier: Date.now(), target: el, clientX: x, clientY: y });
        const isEnd = type === "touchend";
        el.dispatchEvent(
          new TouchEvent(type, {
            touches: isEnd ? [] : [touch],
            changedTouches: [touch],
            targetTouches: isEnd ? [] : [touch],
            bubbles: true,
            cancelable: true,
          })
        );
      }
      fire("touchstart", startX, startY);
      fire("touchend", endX, endY);
    },
    { startX, startY, endX, endY }
  );
}

test("mobile: swiping left/right on the reading pane moves between verses", async () => {
  await page.setViewportSize({ width: 375, height: 812 });
  await goto("?c=2&v=47");

  await swipe(300, 400, 100, 400); // swipe left -> next verse
  await page.waitForFunction(() => document.getElementById("verse-title").textContent.includes("2.48"));

  await swipe(100, 400, 300, 400); // swipe right -> previous verse
  await page.waitForFunction(() => document.getElementById("verse-title").textContent.includes("2.47"));

  await page.setViewportSize({ width: 1400, height: 900 });
});

test("mobile: swiping from the very left edge opens the sidebar instead of navigating", async () => {
  await page.setViewportSize({ width: 375, height: 812 });
  await goto("?c=2&v=47");

  await swipe(5, 400, 150, 400); // starts within the edge zone
  await page.waitForSelector("#sidebar.open");
  const title = await page.textContent("#verse-title");
  assert.equal(title, "Bhagavad Gita 2.47", "an edge-swipe should open the sidebar, not also navigate verses");

  await page.setViewportSize({ width: 1400, height: 900 });
});

test("mobile: primary icon buttons meet the 44px minimum touch target", async () => {
  await page.setViewportSize({ width: 375, height: 812 });
  await goto("?c=2&v=47");
  for (const sel of ["#menu-btn", "#prev-m", "#next-m", "#settings-btn-m"]) {
    const box = await page.$eval(sel, (el) => {
      const r = el.getBoundingClientRect();
      return { w: r.width, h: r.height };
    });
    assert.ok(box.w >= 44 && box.h >= 44, `${sel} is ${box.w}x${box.h}, expected at least 44x44`);
  }
  await page.setViewportSize({ width: 1400, height: 900 });
});

test("shows a loading state while data is in flight, then reveals the verse card", async () => {
  await page.route("**/data/verses.json", async (route) => {
    await new Promise((r) => setTimeout(r, 300));
    await route.continue();
  });
  const nav = page.goto(`${baseUrl}/index.html`);
  await page.waitForSelector("#loading-state", { state: "visible" });
  const cardHiddenWhileLoading = await page.evaluate(
    () => getComputedStyle(document.getElementById("card")).display === "none"
  );
  assert.ok(cardHiddenWhileLoading, "#card should be display:none while #loading-state is showing");

  await nav;
  await page.waitForSelector("#loading-state", { state: "hidden" });
  const cardVisibleAfterLoad = await page.evaluate(
    () => getComputedStyle(document.getElementById("card")).display !== "none"
  );
  assert.ok(cardVisibleAfterLoad, "#card should be shown once loading finishes");

  await page.unroute("**/data/verses.json");
});

test("mobile: no content inside the closed sidebar bleeds onto the visible screen, at any width", async () => {
  // General guard for the whole bug class (not just the two specific
  // instances already fixed): the sidebar is hidden off-canvas via a
  // transform, so *any* descendant — including ones with their own
  // absolute positioning and negative offsets, like #sidebar-close — must
  // end up fully off-screen while closed. Checked across a range of widths
  // since the sidebar's own rendered width varies (up to its 260px
  // min-width) relative to the viewport.
  for (const width of [320, 340, 360, 400]) {
    await page.setViewportSize({ width, height: 640 });
    await goto("?c=2&v=47");
    const leaks = await page.evaluate(() => {
      const sidebar = document.getElementById("sidebar");
      const offenders = [];
      sidebar.querySelectorAll("*").forEach((el) => {
        const r = el.getBoundingClientRect();
        if (r.width > 0 && r.height > 0 && r.right > 0) {
          offenders.push({ id: el.id || el.className, right: Math.round(r.right) });
        }
      });
      return offenders;
    });
    assert.deepEqual(leaks, [], `at ${width}px, closed-sidebar descendants bleeding on-screen: ${JSON.stringify(leaks)}`);
  }
  await page.setViewportSize({ width: 1400, height: 900 });
});

test("the tour's closing 'With gratitude' step is centered on screen, not spotlight-anchored", async () => {
  // this page's tour-done flag is permanently set (see before()), so the
  // tour never auto-starts here — trigger it via Settings > Retake tour
  await goto("?c=2&v=47");
  await openSettings();
  await page.click("#retake-tour");
  await page.waitForSelector("#tour-card:not([hidden])", { timeout: 3000 });
  for (let i = 0; i < 5; i++) {
    await page.click("#tour-next");
    await page.waitForTimeout(200);
  }
  const isCentered = await page.evaluate(() => document.getElementById("tour-card").classList.contains("centered"));
  assert.ok(isCentered, "final tour step should have the .centered class");
  const spotHidden = await page.evaluate(() => document.getElementById("tour-spot").hidden);
  assert.ok(spotHidden, "final tour step should not show a spotlight cutout");

  const box = await page.$eval("#tour-card", (el) => el.getBoundingClientRect());
  const viewport = page.viewportSize();
  const centerX = box.x + box.width / 2, centerY = box.y + box.height / 2;
  // generous tolerance: the CSS (top/left:50% + translate(-50%,-50%)) is
  // exact by construction, but the card's rendered height can vary a few
  // px between environments (font-loading timing, sub-pixel rounding) —
  // this only needs to catch "not centered at all", not pixel-perfection
  const TOLERANCE = 20;
  assert.ok(Math.abs(centerX - viewport.width / 2) < TOLERANCE, `card not horizontally centered: ${centerX} vs ${viewport.width / 2}`);
  assert.ok(Math.abs(centerY - viewport.height / 2) < TOLERANCE, `card not vertically centered: ${centerY} vs ${viewport.height / 2}`);

  await page.click("#tour-next"); // finish
});

// ---------- Focus mode + swipe discoverability ----------

// goto() keeps localStorage between tests in this shared page, so reset it
// for the tests below that depend on first-run state.
async function gotoFresh(query) {
  await goto(query);
  await page.evaluate(() => localStorage.clear());
  return goto(query);
}

test("mobile: the Focus button hides the chrome, shows a tip, and tapping the verse exits", async () => {
  await page.setViewportSize({ width: 375, height: 812 });
  await gotoFresh("?c=2&v=47");

  await page.click("#focus-btn-m");
  assert.ok(await page.evaluate(() => document.body.classList.contains("focus-mode")), "focus-mode class should be on");
  const tip = await page.textContent("#focus-tip");
  assert.match(tip, /tap the verse/i, "entering focus mode should say you can tap the verse");

  // tap the middle of the screen: the outer quarters turn the page instead
  await page.mouse.click(187, 300);
  assert.ok(!(await page.evaluate(() => document.body.classList.contains("focus-mode"))), "tapping the verse should exit focus mode");

  await page.setViewportSize({ width: 1400, height: 900 });
});

test("desktop: the Focus button toggles focus mode and Escape exits it", async () => {
  await page.setViewportSize({ width: 1400, height: 900 });
  await gotoFresh("?c=2&v=47");

  await page.click("#focus-btn-d");
  assert.ok(await page.evaluate(() => document.body.classList.contains("focus-mode")), "focus-mode should be on after the button");

  await page.keyboard.press("Escape");
  assert.ok(!(await page.evaluate(() => document.body.classList.contains("focus-mode"))), "Escape should exit focus mode");
});

test("the 'Show swipe tips' setting defaults on and persists when switched off", async () => {
  await page.setViewportSize({ width: 1400, height: 900 });
  await gotoFresh("?c=2&v=47");
  await openSettings();
  assert.equal(await page.getAttribute("#tips-toggle", "aria-pressed"), "true", "tips should default to on");
  await page.click("#tips-toggle");
  const prefs = JSON.parse(await page.evaluate(() => localStorage.getItem("gita-prefs")));
  assert.equal(prefs.tips, false, "turning tips off should be saved in gita-prefs");
  await closeSettings();
});

test("mobile: after three button taps a one-time swipe tip appears", async () => {
  await page.setViewportSize({ width: 375, height: 812 });
  await gotoFresh("?c=2&v=47");

  for (let i = 0; i < 3; i++) await page.click("#next-m");
  await page.waitForSelector("#nav-tip:not([hidden])", { timeout: 2000 });
  assert.match(await page.textContent("#nav-tip"), /swipe/i);

  // shown once only: dismissed + a flag is stored, so further taps don't re-show it
  await page.evaluate(() => document.getElementById("nav-tip").hidden = true);
  for (let i = 0; i < 3; i++) await page.click("#next-m");
  assert.ok(await page.evaluate(() => document.getElementById("nav-tip").hidden), "the tip should not come back");

  await page.setViewportSize({ width: 1400, height: 900 });
});

test("mobile: the swipe tip never appears when swipe tips are turned off", async () => {
  await page.setViewportSize({ width: 375, height: 812 });
  await gotoFresh("?c=2&v=47");
  await page.evaluate(() => localStorage.setItem("gita-prefs", JSON.stringify({ tips: false })));
  await goto("?c=2&v=47");

  for (let i = 0; i < 4; i++) await page.click("#next-m");
  assert.ok(await page.evaluate(() => document.getElementById("nav-tip").hidden), "no tip when tips are off");
  assert.ok(await page.evaluate(() => document.getElementById("swipe-label").hidden), "no swipe label when tips are off");

  await page.setViewportSize({ width: 1400, height: 900 });
});

test("mobile: the bottom-bar swipe label shows until the first successful swipe", async () => {
  await page.setViewportSize({ width: 375, height: 812 });
  await gotoFresh("?c=2&v=47");
  assert.ok(!(await page.evaluate(() => document.getElementById("swipe-label").hidden)), "label should show on first visit");

  await swipe(300, 400, 100, 400); // successful swipe -> next verse
  await page.waitForFunction(() => document.getElementById("verse-title").textContent.includes("2.48"));
  assert.ok(await page.evaluate(() => document.getElementById("swipe-label").hidden), "label should hide after a swipe");

  await goto("?c=2&v=47");
  assert.ok(await page.evaluate(() => document.getElementById("swipe-label").hidden), "label should stay hidden on later visits");

  await page.setViewportSize({ width: 1400, height: 900 });
});

// ---------- New-version notice ----------

test("no update banner when the served page is the same version as the one running", async () => {
  await page.setViewportSize({ width: 1400, height: 900 });
  await gotoFresh("?c=2&v=47");
  await page.waitForTimeout(1200); // let the background version check finish
  assert.ok(await page.evaluate(() => document.getElementById("update-banner").hidden), "banner should stay hidden");
});

test("shows an update banner when the site has been republished with a newer version, and dismissing keeps it gone", async () => {
  const fs = require("node:fs");
  const path = require("node:path");
  const html = fs.readFileSync(path.join(__dirname, "..", "index.html"), "utf8");
  const current = html.match(/var APP_VERSION = "(\d[\d.]*)"/)[1];
  const newer = current.replace(/\d+$/, (n) => String(Number(n) + 1));
  await page.setViewportSize({ width: 1400, height: 900 });
  await page.route("**/index.html", (route) => {
    // only the app's own background version check is served the "new" build;
    // the page navigation itself still gets the real file
    if (route.request().resourceType() !== "fetch") return route.continue();
    route.fulfill({ status: 200, contentType: "text/html", body: html.replace(`var APP_VERSION = "${current}"`, `var APP_VERSION = "${newer}"`) });
  });
  try {
    await goto("?c=2&v=47");
    await page.evaluate(() => localStorage.clear());
    await goto("?c=2&v=47");
    await page.waitForSelector("#update-banner:not([hidden])", { timeout: 5000 });
    assert.match(await page.textContent("#update-banner"), /new version/i);

    await page.click("#update-dismiss");
    assert.ok(await page.evaluate(() => document.getElementById("update-banner").hidden), "dismiss should hide the banner");

    await goto("?c=2&v=47");
    await page.waitForTimeout(1200);
    assert.ok(await page.evaluate(() => document.getElementById("update-banner").hidden), "a dismissed version should not come back on reload");
  } finally {
    await page.unroute("**/index.html");
  }
});

test("desktop: full-screen reading uses the whole window width, not the sidebar's column", async () => {
  await page.setViewportSize({ width: 1400, height: 900 });
  await gotoFresh("?c=2&v=47");
  await page.click("#focus-btn-d");
  const width = await page.$eval("#main", (el) => el.getBoundingClientRect().width);
  assert.ok(width > 1300, `main column should span the window in full screen, got ${Math.round(width)}px`);
  await page.keyboard.press("Escape");
});

test("full screen hides the Copy verse and Copy link row", async () => {
  await page.setViewportSize({ width: 1400, height: 900 });
  await gotoFresh("?c=2&v=47");
  await page.click("#focus-btn-d");
  const display = await page.$eval("#action-row", (el) => getComputedStyle(el).display);
  assert.equal(display, "none", "copy buttons should not show in full screen");
  await page.keyboard.press("Escape");
});

test("full screen centres the chapter and verse heading", async () => {
  await page.setViewportSize({ width: 1400, height: 900 });
  await gotoFresh("?c=2&v=47");
  await page.click("#focus-btn-d");
  const align = await page.$eval(".ref-row", (el) => getComputedStyle(el).justifyContent);
  assert.equal(align, "center", "verse heading should be centred in full screen");
  await page.keyboard.press("Escape");
});

test("quick toggles on the verse card switch translation and word-for-word without opening settings", async () => {
  await page.setViewportSize({ width: 1400, height: 900 });
  await gotoFresh("?c=2&v=47");
  assert.equal(await page.getAttribute('#quick-toggles [data-show="wm"]', "aria-pressed"), "true");
  await page.click('#quick-toggles [data-show="wm"]');
  assert.equal(await page.getAttribute('#quick-toggles [data-show="wm"]', "aria-pressed"), "false");
  assert.ok(await page.evaluate(() => document.getElementById("wm-block").hidden), "word-for-word should be hidden");
  assert.equal(await page.getAttribute('#show-chips [data-show="wm"]', "aria-pressed"), "false", "settings should agree");
  const prefs = JSON.parse(await page.evaluate(() => localStorage.getItem("gita-prefs")));
  assert.equal(prefs.display.wm, false, "the choice should be saved");
});

test("full screen: tapping the right edge moves to the next verse and the left edge to the previous", async () => {
  await page.setViewportSize({ width: 375, height: 812 });
  await gotoFresh("?c=2&v=47");
  await page.click("#focus-btn-m");
  await page.mouse.click(375 - 20, 400);
  await page.waitForFunction(() => document.getElementById("verse-title").textContent.includes("2.48"));
  await page.mouse.click(20, 400);
  await page.waitForFunction(() => document.getElementById("verse-title").textContent.includes("2.47"));
  await page.setViewportSize({ width: 1400, height: 900 });
});

test("outside full screen, tapping an edge of the screen does not change the verse", async () => {
  await page.setViewportSize({ width: 375, height: 812 });
  await gotoFresh("?c=2&v=47");
  await page.mouse.click(375 - 20, 400);
  await page.waitForTimeout(300);
  assert.equal(await page.textContent("#verse-title"), "Bhagavad Gita 2.47");
  await page.setViewportSize({ width: 1400, height: 900 });
});

test("entering full screen shows a tip that mentions the edge taps", async () => {
  await page.setViewportSize({ width: 375, height: 812 });
  await gotoFresh("?c=2&v=47");
  await page.click("#focus-btn-m");
  const tip = await page.textContent("#focus-tip");
  assert.match(tip, /edges?/i, "the tip should explain that edge taps move between verses");
  assert.match(tip, /tap the verse/i, "the tip should still say how to get the menu back");
  await page.setViewportSize({ width: 1400, height: 900 });
});
