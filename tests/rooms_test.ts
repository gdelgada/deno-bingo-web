import { assert, assertEquals, assertMatch } from '@std/assert';
import {
	createRoomHandler,
	generateRoomCode,
	parseGameUpdate,
	type RoomLimits,
} from '../src/rooms.ts';

type Message = {
	type: string;
	roomId?: string;
	message?: string;
	payload?: unknown;
};

const validUpdate = {
	drum: [true, ...new Array(9).fill(false)],
	lastBall: 1,
	drumSize: 10,
	isGameActive: true,
	theme: 'default',
};

/** WebSocket client that lets tests await messages one by one. */
class Client {
	#queue: Message[] = [];
	#waiting: ((message: Message) => void)[] = [];
	readonly closed: Promise<CloseEvent>;

	private constructor(readonly socket: WebSocket) {
		socket.onmessage = ({ data }) => {
			const message = JSON.parse(data);
			const waiter = this.#waiting.shift();
			if (waiter) waiter(message);
			else this.#queue.push(message);
		};
		this.closed = new Promise((resolve) => socket.onclose = resolve);
	}

	static async connect(url: string, origin?: string): Promise<Client> {
		const socket = new WebSocket(
			url,
			origin ? { headers: { origin } } : undefined,
		);
		await new Promise<void>((resolve, reject) => {
			socket.onopen = () => resolve();
			socket.onerror = () => reject(new Error('Connection refused'));
		});
		return new Client(socket);
	}

	send(message: unknown) {
		this.socket.send(JSON.stringify(message));
	}

	next(): Promise<Message> {
		const message = this.#queue.shift();
		if (message) return Promise.resolve(message);
		return new Promise((resolve) => this.#waiting.push(resolve));
	}

	async ask(message: unknown): Promise<Message> {
		this.send(message);
		return await this.next();
	}

	async createRoom(): Promise<string> {
		const reply = await this.ask({ type: 'CREATE_ROOM' });
		assertEquals(reply.type, 'ROOM_CREATED');
		return reply.roomId!;
	}

	async close() {
		this.socket.close();
		await this.closed;
	}
}

type Connect = (origin?: string) => Promise<Client>;

function roomTest(
	name: string,
	limits: Partial<RoomLimits>,
	run: (connect: Connect, host: string) => Promise<void>,
) {
	Deno.test(`rooms - ${name}`, async () => {
		const handler = createRoomHandler(limits);
		const server = Deno.serve(
			{ port: 0, hostname: '127.0.0.1', onListen() {} },
			(req, info) => handler(req, info.remoteAddr.hostname),
		);
		const host = `127.0.0.1:${server.addr.port}`;
		const clients: Client[] = [];
		try {
			await run(async (origin) => {
				const client = await Client.connect(`ws://${host}`, origin);
				clients.push(client);
				return client;
			}, host);
		} finally {
			await Promise.all(clients.map((client) => client.close()));
			await server.shutdown();
		}
	});
}

async function isRefused(connection: Promise<Client>): Promise<boolean> {
	return await connection.then(() => false, () => true);
}

Deno.test('generateRoomCode - uses unambiguous characters', () => {
	for (let i = 0; i < 1000; i++) {
		assertMatch(generateRoomCode(), /^[A-HJ-NP-Z2-9]{6}$/);
	}
});

Deno.test('parseGameUpdate - accepts valid states and drops extra fields', () => {
	assertEquals(
		parseGameUpdate({ ...validUpdate, extra: 'x' }),
		validUpdate,
	);
	const start = {
		...validUpdate,
		drum: new Array(10).fill(false),
		lastBall: null,
	};
	assertEquals(parseGameUpdate(start), start);
});

Deno.test('parseGameUpdate - rejects invalid states', () => {
	const invalid: unknown[] = [
		null,
		'text',
		[],
		{},
		{ ...validUpdate, drumSize: 9, drum: new Array(9).fill(true) },
		{ ...validUpdate, drumSize: 201, drum: new Array(201).fill(true) },
		{ ...validUpdate, drumSize: 11 },
		{ ...validUpdate, drum: new Array(10).fill('<b>') },
		{ ...validUpdate, lastBall: 2 },
		{ ...validUpdate, lastBall: 1.5 },
		{ ...validUpdate, lastBall: '1' },
		{ ...validUpdate, isGameActive: 'yes' },
		{ ...validUpdate, theme: 'other' },
	];
	for (const value of invalid) {
		assertEquals(parseGameUpdate(value), null, JSON.stringify(value));
	}
});

roomTest('players receive current and later states', {}, async (connect) => {
	const host = await connect();
	const roomId = await host.createRoom();
	host.send({ type: 'GAME_UPDATE', payload: validUpdate });

	const player = await connect();
	// The host message was sent first, but on another connection
	await new Promise((resolve) => setTimeout(resolve, 50));
	assertEquals(
		await player.ask({ type: 'JOIN_ROOM', roomId: roomId.toLowerCase() }),
		{ type: 'JOINED_ROOM', roomId },
	);
	assertEquals((await player.next()).payload, validUpdate);

	const next = {
		...validUpdate,
		drum: validUpdate.drum.with(4, true),
		lastBall: 5,
	};
	host.send({ type: 'GAME_UPDATE', payload: next });
	assertEquals((await player.next()).payload, next);
});

roomTest('players cannot send game updates', {}, async (connect) => {
	const host = await connect();
	const roomId = await host.createRoom();
	const [cheater, player] = [await connect(), await connect()];
	await cheater.ask({ type: 'JOIN_ROOM', roomId });
	await player.ask({ type: 'JOIN_ROOM', roomId });

	const fake = { ...validUpdate, theme: 'summer' };
	cheater.send({ type: 'GAME_UPDATE', payload: fake });
	// Wait until the server has handled the previous message
	assertEquals((await cheater.ask({ type: 'NOPE' })).type, 'ERROR');

	host.send({ type: 'GAME_UPDATE', payload: validUpdate });
	assertEquals((await player.next()).payload, validUpdate);
});

roomTest('invalid host updates are not relayed', {}, async (connect) => {
	const host = await connect();
	const roomId = await host.createRoom();
	const player = await connect();
	await player.ask({ type: 'JOIN_ROOM', roomId });

	const reply = await host.ask({ type: 'GAME_UPDATE', payload: 'x' });
	assertEquals(reply.message, 'Invalid game update');
	host.send({ type: 'GAME_UPDATE', payload: validUpdate });
	assertEquals((await player.next()).payload, validUpdate);
});

roomTest('a connection can only create one room', {}, async (connect) => {
	const host = await connect();
	await host.createRoom();
	assertEquals(
		(await host.ask({ type: 'CREATE_ROOM' })).message,
		'Already in a room',
	);
});

roomTest(
	'closing the host frees the room',
	{ maxRooms: 1 },
	async (connect) => {
		const host = await connect();
		const roomId = await host.createRoom();
		const player = await connect();
		await player.ask({ type: 'JOIN_ROOM', roomId });
		const other = await connect();
		assertEquals(
			(await other.ask({ type: 'CREATE_ROOM' })).message,
			'Server is full, try again later',
		);

		host.socket.close();
		assertEquals((await player.next()).type, 'HOST_DISCONNECTED');
		await other.createRoom();
	},
);

roomTest(
	'limits the players in a room',
	{ maxPlayersPerRoom: 1 },
	async (connect) => {
		const roomId = await (await connect()).createRoom();
		const [first, second] = [await connect(), await connect()];
		assertEquals(
			(await first.ask({ type: 'JOIN_ROOM', roomId })).type,
			'JOINED_ROOM',
		);
		assertEquals(
			(await second.ask({ type: 'JOIN_ROOM', roomId })).message,
			'Room is full',
		);
	},
);

roomTest(
	'limits open connections',
	{ maxConnections: 1 },
	async (connect) => {
		await connect();
		assert(await isRefused(connect()));
	},
);

roomTest(
	'closes a connection that keeps guessing codes',
	{ maxFailedJoinsPerSocket: 2 },
	async (connect) => {
		const client = await connect();
		for (let i = 0; i < 2; i++) {
			assertEquals(
				(await client.ask({ type: 'JOIN_ROOM', roomId: 'NOPE' }))
					.message,
				'Room not found',
			);
		}
		assertEquals((await client.closed).code, 1008);
	},
);

roomTest(
	'blocks guessing across connections from the same IP',
	{ maxFailedJoinsPerIp: 2 },
	async (connect) => {
		const roomId = await (await connect()).createRoom();
		for (let i = 0; i < 2; i++) {
			await (await connect()).ask({ type: 'JOIN_ROOM', roomId: 'NOPE' });
		}
		assertEquals(
			(await (await connect()).ask({ type: 'JOIN_ROOM', roomId }))
				.message,
			'Too many attempts, try again later',
		);
	},
);

roomTest(
	'closes a connection that floods messages',
	{ maxMessagesPerSecond: 3, maxConnections: 1 },
	async (connect) => {
		const client = await connect();
		let replies = 0;
		client.socket.onmessage = () => replies++;
		for (let i = 0; i < 10; i++) client.send({ type: 'NOPE' });
		// The close code can be lost because the server stops reading
		await client.closed;
		assert(replies <= 3, `${replies} replies`);

		// Its slot must become available again
		await new Promise((resolve) => setTimeout(resolve, 50));
		await (await connect()).createRoom();
	},
);

roomTest('rejects oversized messages', {}, async (connect) => {
	const client = await connect();
	client.send({ type: 'GAME_UPDATE', payload: 'x'.repeat(5000) });
	assertEquals((await client.closed).code, 1009);
});

roomTest('survives malformed messages', {}, async (connect) => {
	const client = await connect();
	for (const text of ['{', 'null', '[]', '"x"', '{"type":1}']) {
		client.socket.send(text);
		assertEquals((await client.next()).message, 'Invalid message');
	}
	await client.createRoom();
});

roomTest('only accepts its own origin', {}, async (connect, host) => {
	assert(await isRefused(connect('https://evil.example')));
	await (await connect(`http://${host}`)).createRoom();
});
