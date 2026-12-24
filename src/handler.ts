import { serveDir } from '@std/http/file-server';

// 'unsafe-inline' is limited to styles: index.html uses inline style attributes.
const CONTENT_SECURITY_POLICY = [
	"default-src 'none'",
	"script-src 'self'",
	// Game rooms connect back to this server over WebSocket
	"connect-src 'self'",
	"style-src 'self' 'unsafe-inline' https://fonts.googleapis.com",
	'font-src https://fonts.gstatic.com',
	"img-src 'self' data:",
	"base-uri 'none'",
	"form-action 'none'",
	"frame-ancestors 'none'",
].join('; ');

const SECURITY_HEADERS = [
	`Content-Security-Policy: ${CONTENT_SECURITY_POLICY}`,
	'X-Content-Type-Options: nosniff',
	'X-Frame-Options: DENY',
	'Referrer-Policy: no-referrer',
];

export function createHandler(
	publicDir: string,
): (req: Request) => Promise<Response> {
	return (req) =>
		serveDir(req, {
			fsRoot: publicDir,
			urlRoot: '',
			showDirListing: false,
			headers: SECURITY_HEADERS,
		});
}
