import { Defuddle } from "defuddle/node";
import { parseHTML } from "linkedom";
import { parse } from "node-html-parser";
import { NodeHtmlMarkdown } from "node-html-markdown";

export interface Article {
  title: string;
  content: string;
  url: string;
}

export async function extractArticle(html: string, url: string): Promise<Article> {
  // Parse the already validated response. No subrequests, embeds or page scripts.
  try {
    const { document } = parseHTML(html);
    const result = await Defuddle(document, url, {
      useAsync: false,
      markdown: true,
      removeImages: true,
      fetch: Object.assign(
        async () => { throw new Error("External content disabled"); },
        { preconnect: () => {} },
      ),
    });
    if (result.content?.trim() && result.content.trim().length >= 80) {
      return { title: result.title || document.title || url, content: result.content.trim(), url };
    }
  } catch {
    // Some fragments and non-article pages have no readable main content.
  }

  const root = parse(html);
  const title = root.querySelector("title")?.text.trim() || root.querySelector("h1")?.text.trim() || url;
  root.querySelectorAll("script, style, noscript, nav, footer, header, aside, iframe, svg")
    .forEach((element) => element.remove());
  const main = root.querySelector("article") || root.querySelector("main") ||
    root.querySelector("body") || root;
  return { title, content: new NodeHtmlMarkdown().translate(main.innerHTML).trim(), url };
}
