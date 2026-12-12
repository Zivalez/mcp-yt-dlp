import { chromium } from "playwright";
import { once } from "node:events";
import { mkdtemp, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import assert from "node:assert/strict";
import { config } from "../src/config.ts";
import { createApp } from "../src/app.ts";
import { finalFile } from "../src/files.ts";
const root = await mkdtemp(join(tmpdir(), "dash-"));
const c = config({ DOWNLOADS_DIR: root });
const service = await createApp(c, {
  worker: async (_rt, _d, dir) => {
    const p = join(dir, "media.mp4");
    await writeFile(p, "test");
    return finalFile(dir, p);
  },
});
const server = service.app.listen(0, "127.0.0.1");
await once(server, "listening");
const addr = server.address();
assert.ok(addr && typeof addr === "object");
const base = "http://127.0.0.1:" + addr.port;
c.hosts.add(new URL(base).host);
c.origins.add(base);
try {
  const browser = await chromium.launch({ channel: "chrome", headless: true });
  try {
    const page = await browser.newPage();
    page.setDefaultTimeout(10000);
    const errors: string[] = [];
    page.on("pageerror", (e) => errors.push(e.message));
    page.on("console", (m) => {
      if (m.type() === "error") errors.push(m.text());
    });
    page.on("dialog", (d) => {
      errors.push("Unexpected native dialog");
      void d.dismiss();
    });
    await page.goto(base + "/dashboard/");
    assert.equal(await page.locator("html").getAttribute("lang"), "en");
    await page.getByRole("heading", { name: "Downloads" }).waitFor();
    await page.getByText("No jobs yet").waitFor();
    const click = (name: string) =>
      page.getByRole("button", { name, exact: true }).click();
    const choose = (name: string) =>
      page.getByRole("radio", { name, exact: true }).check();
    const url = page.getByLabel("Media URL");
    await click("Server access");
    await page.keyboard.press("Shift+Tab");
    assert.equal(
      await page.evaluate(() => document.activeElement?.id),
      "accept",
    );
    await page.keyboard.press("Tab");
    await page.getByLabel("Access token").fill("example");
    await page.keyboard.press("Escape");
    await click("Server access");
    assert.equal(await page.getByLabel("Access token").inputValue(), "");
    await click("Apply");
    await click("Refresh");
    await click("Add job");
    await page.getByText("Enter a full HTTP or HTTPS link.").waitFor();
    await choose("MP3 audio");
    await page.keyboard.press("ArrowRight");
    assert.ok(await page.getByRole("radio", { name: "MP4 clip" }).isChecked());
    await choose("JPEG frame");
    await page.getByLabel("Time (seconds)").fill("20");
    await choose("MP4 clip");
    await page.getByLabel("End (seconds)").fill("10");
    await url.fill("https://example.org/video");
    await click("Add job");
    await page.getByText(/Choose an end time/).waitFor();
    await choose("Video");
    await page.getByLabel("Media URL").fill("https://example.org/video");
    await page.getByRole("button", { name: "Add job" }).click();
    await page.getByText("Ready", { exact: true }).waitFor();
    for (const width of [320, 390, 640, 760, 1024, 1280]) {
      await page.setViewportSize({ width, height: 780 });
      assert.ok(
        await page.evaluate(
          "document.documentElement.scrollWidth <= innerWidth",
        ),
      );
      if (process.env.DASH_SHOTS && [390, 1280].includes(width))
        await page.screenshot({
          path: join(process.env.DASH_SHOTS, width + ".png"),
          fullPage: true,
        });
    }
    const file = await page
      .getByRole("link", { name: "Download" })
      .getAttribute("href");
    assert.ok(file);
    const download = page.waitForEvent("download");
    await page.getByRole("link", { name: "Download" }).click();
    assert.equal(await (await download).failure(), null);
    assert.equal(await (await page.request.get(base + file)).text(), "test");
    await click("Delete");
    await click("Cancel");
    await click("Delete");
    await click("Delete file");
    await page.getByText("Expired").waitFor();
    assert.equal((await page.request.get(base + file)).status(), 404);
    const items = [{ title: "Demo", url: "https://example.org/demo" }];
    const calls: string[] = [];
    await page.route("**/api/jobs/*", async (route) => {
      const request = route.request(),
        name = request.url().split("/").pop()!,
        args = request.postDataJSON();
      if (name === "list-downloads")
        return route.fulfill({
          json: {
            aiEnabled: true,
            jobs: [
              {
                jobId: "12345678",
                createdAt: Date.now(),
                status: "running",
                progress: { percent: 42 },
              },
            ],
            nextCursor: args.offset === 0 ? 10 : null,
          },
        });
      if (name === "download-playlist" && !args.confirm)
        return route.fulfill({ json: { items, previewToken: "test-preview" } });
      if (name === "download-playlist")
        assert.equal(args.previewToken, "test-preview");
      if (name === "transcribe-audio") assert.equal(args.consent, true);
      calls.push(name);
      await route.fulfill({ json: {} });
    });
    await click("Refresh");
    await page.getByRole("progressbar").waitFor();
    await click("Next");
    await page.getByText("Page 2").waitFor();
    await click("Previous");
    await page.getByText("Page 1").waitFor();
    await click("Cancel");
    await click("Stop job");
    for (const mode of [
      "MP3 audio",
      "MP4 clip",
      "JPEG frame",
      "Playlist",
      "Transcript",
    ]) {
      await choose(mode);
      if (mode === "MP4 clip")
        await page.getByLabel("End (seconds)").fill("25");
      await url.fill("https://example.org/demo");
      await click(mode === "Playlist" ? "Preview" : "Add job");
      if (mode === "Playlist") await click("Download");
      if (mode === "Transcript") await click("Transcribe");
      await page.waitForFunction(() => !document.querySelector("form")!.inert);
    }
    assert.deepEqual(calls, [
      "cancel-download",
      "download-video",
      "download-section",
      "extract-frame",
      "download-playlist",
      "transcribe-audio",
    ]);
    assert.deepEqual(errors, []);
    console.log("Dashboard OK");
  } finally {
    await browser.close();
  }
} finally {
  server.close();
  await service.close();
  await rm(root, { recursive: true, force: true });
}
