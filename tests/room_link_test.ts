import { assertEquals } from '@std/assert';
import '../public/room-link.js';

// The browser scripts share these through globalThis instead of exporting
const { roomLink } = globalThis as unknown as {
	roomLink: {
		create(origin: string, code: string): string;
		parseCode(hash: string): string | null;
		isLocalOnly(hostname: string): boolean;
	};
};

Deno.test('roomLink - reads back the code it creates', () => {
	const link = roomLink.create('https://bingo.example', 'ABC234');
	assertEquals(link, 'https://bingo.example/#room=ABC234');
	assertEquals(roomLink.parseCode(new URL(link).hash), 'ABC234');
	assertEquals(roomLink.parseCode('#room=abc234'), 'ABC234');
});

Deno.test('roomLink - ignores anything that is not a room code', () => {
	const hashes = ['', '#', '#room=', '#room=ABC', '#room=ABC2345', '#ABC234'];
	for (const hash of [...hashes, '#room=<b>x</', '#x&room=ABC234']) {
		assertEquals(roomLink.parseCode(hash), null, hash);
	}
});

Deno.test('roomLink - detects addresses that other devices cannot open', () => {
	for (const host of ['localhost', '127.0.0.1', '[::1]', 'a.localhost']) {
		assertEquals(roomLink.isLocalOnly(host), true, host);
	}
	for (const host of ['192.168.1.20', 'bingo.example', 'localhost.com']) {
		assertEquals(roomLink.isLocalOnly(host), false, host);
	}
});
