/** Text helpers shared by the tools. */

/** Split a leading UTF-8 byte order mark from decoded text. */
export function splitBom(content: string): { bom: string; text: string } {
	return content.startsWith("\uFEFF") ? { bom: "\uFEFF", text: content.slice(1) } : { bom: "", text: content };
}

/** Remove a leading UTF-8 byte order mark from decoded text. */
export function stripBom(content: string): string {
	return splitBom(content).text;
}

/**
 * Shorten a line to `maxLength` characters, without splitting a surrogate pair.
 *
 * A line shown in an error message has to stay readable, and a minified file has lines of any
 * length.
 */
export function shortenLine(text: string, maxLength = 200): string {
	if (text.length <= maxLength) return text;
	let end = maxLength - 1;
	const lastCodeUnit = text.charCodeAt(end - 1);
	if (lastCodeUnit >= 0xd800 && lastCodeUnit <= 0xdbff) end--;
	return `${text.slice(0, end)}…`;
}
