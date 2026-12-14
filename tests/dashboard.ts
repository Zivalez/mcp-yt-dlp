import { chromium } from "playwright";
import { once } from "node:events";
import { mkdtemp, rm } from "node:fs/promises";
import { execFileSync } from "node:child_process";
import { tmpdir } from "node:os";
import { join } from "node:path";
import assert from "node:assert/strict";
import { config } from "../src/config.ts";
import { createApp } from "../src/app.ts";
import { finalFile } from "../src/files.ts";
const root = await mkdtemp(join(tmpdir(), "dash-"));
const c = config({ DOWNLOADS_DIR: root });
const service = await createApp(c, {
  extract: async () => ({
    title: "Test video",
    duration: 40,
    uploader: "Example",
  }),
  worker: async (_rt, d, dir) => {
    const ext = d.audio_only
      ? "mp3"
      : d.action?.kind === "frame"
        ? "jpg"
        : "mp4";
    const p = join(dir, "media." + ext);
    execFileSync("ffmpeg", [
      "-v",
      "error",
      "-f",
      "lavfi",
      "-i",
      d.audio_only
        ? "sine=frequency=440:duration=12"
        : "testsrc2=size=320x180:duration=12",
      ...(ext === "jpg" ? ["-frames:v", "1"] : []),
      p,
    ]);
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
    await click("Check link");
    await page.getByText("Enter a full HTTP or HTTPS link.").waitFor();
    await choose("MP3 audio");
    await page.keyboard.press("ArrowRight");
    assert.ok(await page.getByRole("radio", { name: "MP4 clip" }).isChecked());
    await choose("JPEG frame");
    await page.getByLabel("Time (seconds)").fill("20");
    await choose("MP4 clip");
    await page.getByLabel("End (seconds)").fill("10");
    await url.fill("https://example.org/video");
    await click("Check link");
    await page.getByText(/Choose an end time/).waitFor();
    await choose("Video");
    await page.getByLabel("Media URL").fill("https://example.org/video");
    await click("Check link");
    await page.getByText("Test video").waitFor();
    assert.equal(service.jobs.list("local", 10, 0).jobs.length, 0);
    await url.fill("https://example.org/changed");
    assert.equal(
      await page.getByRole("button", { name: "Fetch video" }).isVisible(),
      false,
    );
    await click("Check link");
    await click("Fetch video");
    await page.getByText("Ready", { exact: true }).waitFor();
    for (const width of [320, 390, 440, 640, 760, 956, 1024, 1280]) {
      await page.setViewportSize({ width, height: 780 });
      assert.ok(
        await page.evaluate(
          "document.documentElement.scrollWidth <= innerWidth",
        ),
      );
    }
    if (process.env.DASH_SHOTS) {
      await choose("MP4 clip");
      await page.getByLabel("End (seconds)").fill("25");
      await url.fill("https://example.org/video");
      await click("Check link");
      await page.getByRole("button", { name: "Fetch MP4 clip" }).waitFor();
      await page.screenshot({
        path: join(process.env.DASH_SHOTS, "dashboard-desktop.png"),
        fullPage: true,
        animations: "disabled",
      });
      const mobile = await browser.newPage({
        viewport: { width: 440, height: 956 },
        deviceScaleFactor: 3,
        isMobile: true,
        hasTouch: true,
      });
      await mobile.goto(base + "/dashboard/");
      await mobile.getByText("Ready", { exact: true }).waitFor();
      await mobile.getByRole("radio", { name: "MP3 audio" }).check();
      await mobile.getByLabel("Media URL").fill("https://example.org/video");
      await mobile.getByRole("button", { name: "Check link" }).click();
      await mobile.getByRole("button", { name: "Fetch MP3 audio" }).waitFor();
      await mobile.evaluate(() => document.fonts.ready);
      await mobile.evaluate(() => window.scrollTo(0, 0));
      const png = await mobile.screenshot({
        path: join(process.env.DASH_SHOTS, "dashboard-mobile.png"),
        animations: "disabled",
      });
      assert.equal(png.readUInt32BE(16), 1320);
      assert.equal(png.readUInt32BE(20), 2868);
      await mobile.close();
    }
    const file = await page
      .getByRole("link", { name: "Download" })
      .getAttribute("href");
    assert.ok(file);
    const download = page.waitForEvent("download");
    await page.getByRole("link", { name: "Download" }).click();
    assert.equal(await (await download).failure(), null);
    assert.ok((await (await page.request.get(base + file)).body()).length > 0);
    await click("Preview");
    await page.getByText(/320 × 180/).waitFor();
    await click("Play");
    await page.waitForFunction(
      () =>
        (document.querySelector<HTMLVideoElement>("dialog video")
          ?.currentTime ?? 0) > 0,
    );
    await click("Pause");
    await click("Mute");
    await click("Unmute");
    await page.getByRole("slider").press("ArrowRight");
    await page.keyboard.press("Escape");
    await page.locator("dialog").waitFor({ state: "detached" });
    await click("Delete");
    await click("Cancel");
    await click("Delete");
    await click("Delete file");
    await page.getByText("Expired").waitFor();
    assert.equal((await page.request.get(base + file)).status(), 404);
    for (const mode of ["MP3 audio", "JPEG frame", "MP4 clip"]) {
      await choose(mode);
      if (mode === "MP4 clip")
        await page.getByLabel("End (seconds)").fill("25");
      await url.fill("https://example.org/demo");
      await click("Check link");
      await click("Fetch " + mode);
      await click("Preview");
      if (mode === "JPEG frame") await page.getByText(/320 × 180/).waitFor();
      else {
        await click("Play");
        await page.getByRole("button", { name: "Pause" }).waitFor();
        await page.waitForFunction(
          () =>
            (document.querySelector<HTMLMediaElement>(
              "dialog audio,dialog video",
            )?.currentTime ?? 0) > 0,
        );
      }
      await click("Close");
      await click("Delete");
      await click("Delete file");
      await page
        .getByRole("button", { name: "Preview" })
        .waitFor({ state: "detached" });
    }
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
      if (name === "get-video-info")
        return route.fulfill({ json: { title: "Demo", duration_seconds: 40 } });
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
      await click(mode === "Playlist" ? "Preview" : "Check link");
      if (mode !== "Playlist")
        await click(
          mode === "Transcript" ? "Transcribe audio" : "Fetch " + mode,
        );
      if (mode === "Playlist") await click("Fetch selection");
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
