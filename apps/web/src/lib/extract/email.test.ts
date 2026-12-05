import { describe, expect, it } from "vitest";
import { extractEmailArticle } from "./email";

describe("extractEmailArticle", () => {
  it("strips tracking pixels and hidden preheaders, finds the web-view URL and extracts clean HTML", () => {
    const html = `
      <html lang="en"><body>
        <span style="display:none;max-height:0">Hidden preview snippet</span>
        <img src="https://tracker.example/open.gif" width="1" height="1" alt="">
        <p><a href="https://newsletter.example/issues/42">View this email in your browser</a></p>
        <article>
          <h1>Issue 42: Local Transit</h1>
          <p>Cities are rethinking bus rapid transit with dedicated lanes and all-door boarding.</p>
          <p>Ridership rose 28 percent in the first year after signal priority rolled out.</p>
          <script>alert("xss")</script>
        </article>
      </body></html>
    `;
    const extracted = extractEmailArticle({
      from: "transit@newsletter.example",
      fromName: "Transit Weekly",
      subject: "Issue 42: Local Transit",
      html,
      date: "2026-12-01T12:00:00Z",
    });
    expect(extracted).toMatchObject({
      title: "Issue 42: Local Transit",
      author: "Transit Weekly",
      siteName: "Transit Weekly",
      lang: "en",
      webUrl: "https://newsletter.example/issues/42",
    });
    expect(extracted.contentHtml).not.toContain("tracker.example");
    expect(extracted.contentHtml).not.toContain("Hidden preview snippet");
    expect(extracted.contentHtml).not.toContain("<script");
    expect(extracted.textContent).toContain("Ridership rose 28 percent");
  });

  it("falls back cleanly for plain-text-only newsletters", () => {
    const extracted = extractEmailArticle({
      from: "writer@notes.example",
      subject: "Plain Notes",
      text: "First paragraph with real content.\n\nSecond paragraph with more details.",
    });
    expect(extracted.siteName).toBe("notes.example");
    expect(extracted.webUrl).toBeNull();
    expect(extracted.contentHtml).toContain("<p>First paragraph with real content.</p>");
    expect(extracted.contentHtml).toContain("<p>Second paragraph with more details.</p>");
    expect(extracted.wordCount).toBeGreaterThan(8);
  });
});
