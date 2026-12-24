import { assertEquals } from '@std/assert';
import '../public/i18n.js';
import '../public/options.js';

type Voice = { lang: string; name?: string };

// The browser scripts share these through globalThis instead of exporting
const { gameOptions, i18n, parseOptions, pickVoice } =
	globalThis as unknown as {
		gameOptions: {
			values: Record<string, boolean>;
			announceBall(number: number): void;
		};
		i18n: { currentLanguage: string };
		parseOptions(json: string | null): Record<string, boolean>;
		pickVoice(voices: Voice[], language: string): Voice | null;
	};

const allOff = { voice: false, bigNumber: false, vibration: false };

Deno.test('parseOptions - everything is off by default', () => {
	assertEquals(parseOptions(null), allOff);
});

Deno.test('parseOptions - ignores corrupt or unknown data', () => {
	for (const json of ['{', 'null', '3', '[]', '{"voice":"yes","x":true}']) {
		assertEquals(parseOptions(json), allOff, json);
	}
	assertEquals(parseOptions('{"voice":true}'), { ...allOff, voice: true });
});

Deno.test('pickVoice - prefers Spanish from Spain', () => {
	const voices = [{ lang: 'en-GB' }, { lang: 'es-MX' }, { lang: 'es-ES' }];
	assertEquals(pickVoice(voices, 'es-ES')?.lang, 'es-ES');
	assertEquals(pickVoice([{ lang: 'es_ES' }], 'es-ES')?.lang, 'es_ES');
});

Deno.test('pickVoice - falls back to the same language only', () => {
	assertEquals(
		pickVoice([{ lang: 'en-US' }, { lang: 'es-MX' }], 'es-ES')?.lang,
		'es-MX',
	);
	assertEquals(pickVoice([{ lang: 'fr-FR' }], 'es-ES'), null);
});

Deno.test('announceBall - follows the options and the language', () => {
	const spoken: { text: string; lang: string }[] = [];
	const vibrations: number[] = [];
	const fakes = {
		speechSynthesis: {
			getVoices: () => [],
			cancel() {},
			speak: ({ text, lang }: { text: string; lang: string }) =>
				spoken.push({ text, lang }),
		},
		SpeechSynthesisUtterance: class {
			lang = '';
			constructor(readonly text: string) {}
		},
	};
	Object.assign(globalThis, fakes);
	Object.defineProperty(navigator, 'vibrate', {
		value: (ms: number) => vibrations.push(ms),
		configurable: true,
	});

	try {
		gameOptions.values = { ...allOff };
		gameOptions.announceBall(7);
		assertEquals([spoken.length, vibrations.length], [0, 0]);

		gameOptions.values = { ...allOff, voice: true };
		i18n.currentLanguage = 'es';
		gameOptions.announceBall(45);
		i18n.currentLanguage = 'en';
		gameOptions.announceBall(46);
		assertEquals(spoken, [
			{ text: '45', lang: 'es-ES' },
			{ text: '46', lang: 'en-GB' },
		]);
		assertEquals(vibrations.length, 0);

		gameOptions.values = { ...allOff, vibration: true };
		gameOptions.announceBall(8);
		assertEquals([spoken.length, vibrations.length], [2, 1]);
	} finally {
		for (const name of Object.keys(fakes)) {
			Reflect.deleteProperty(globalThis, name);
		}
		Reflect.deleteProperty(navigator, 'vibrate');
	}
});
