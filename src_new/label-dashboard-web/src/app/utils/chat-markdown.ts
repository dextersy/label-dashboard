import { Marked } from 'marked';

// No images or HTML: replies can quote user-entered data, and an image could send figures to another site
const markdown = new Marked({
  breaks: true,
  gfm: true,
  renderer: {
    html: ({ text }) => text.replace(/&/g, '&amp;').replace(/</g, '&lt;'),
    image: ({ text }) => text.replace(/&/g, '&amp;').replace(/</g, '&lt;')
  }
});

/** Returns plain HTML for [innerHTML], which sanitizes it. Never pass it to bypassSecurityTrustHtml. */
export function renderChatMarkdown(content: string): string {
  return markdown.parse(content) as string;
}
