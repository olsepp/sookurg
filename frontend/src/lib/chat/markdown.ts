import DOMPurify from 'dompurify';
import { marked } from 'marked';

let hooksAdded = false;

/**
 * Render model output (untrusted) as sanitised HTML. Browser only: DOMPurify needs a DOM.
 * Links open in a new tab.
 */
export function renderMarkdown(text: string): string {
	if (!hooksAdded) {
		DOMPurify.addHook('afterSanitizeAttributes', (node) => {
			if (node.tagName === 'A') {
				node.setAttribute('target', '_blank');
				node.setAttribute('rel', 'noopener noreferrer');
			}
		});
		hooksAdded = true;
	}
	const html = marked.parse(text, { async: false, gfm: true, breaks: true });
	return DOMPurify.sanitize(html);
}
