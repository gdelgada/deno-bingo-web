import { assert, assertEquals } from '@std/assert';
import { dirname, fromFileUrl, join } from '@std/path';
import { createHandler } from '../src/handler.ts';

const publicDir = join(dirname(fromFileUrl(import.meta.url)), '../public');
const handler = createHandler(publicDir);

Deno.test('handler - sends security headers with the page', async () => {
	const res = await handler(new Request('http://localhost/'));
	const body = await res.text();

	assertEquals(res.status, 200);
	assert(body.includes('Bingo Master'));
	assertEquals(res.headers.get('x-content-type-options'), 'nosniff');
	assertEquals(res.headers.get('x-frame-options'), 'DENY');
	assertEquals(res.headers.get('referrer-policy'), 'no-referrer');
	assertEquals(res.headers.get('access-control-allow-origin'), null);

	const csp = res.headers.get('content-security-policy') ?? '';
	assert(csp.includes("default-src 'none'"));
	assert(csp.includes("script-src 'self';"));
	assert(csp.includes("frame-ancestors 'none'"));
});

Deno.test('handler - does not serve files outside publicDir', async () => {
	const paths = [
		'/../deno.json',
		'/%2e%2e/deno.json',
		'/..%2fdeno.json',
		'/%2e%2e%2fsrc%2fserver.ts',
		'/..%5cdeno.json',
	];
	for (const path of paths) {
		const res = await handler(new Request(`http://localhost${path}`));
		await res.body?.cancel();
		assert(res.status !== 200, `${path} returned ${res.status}`);
	}
});
