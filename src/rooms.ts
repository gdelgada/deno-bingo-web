export interface RoomLimits {
	maxConnections: number;
	maxRooms: number;
	maxPlayersPerRoom: number;
	/** Longest accepted message, in characters. */
	maxMessageLength: number;
	/** Messages a single connection may send per second. */
	maxMessagesPerSecond: number;
	/** Wrong room codes allowed per connection before it is closed. */
	maxFailedJoinsPerSocket: number;
	/** Wrong room codes allowed per IP address and minute. */
	maxFailedJoinsPerIp: number;
	/** Unsent bytes a slow player may accumulate before being dropped. */
	maxBufferedBytes: number;
}

export const DEFAULT_LIMITS: RoomLimits = {
	maxConnections: 2000,
	maxRooms: 500,
	maxPlayersPerRoom: 200,
	maxMessageLength: 4096,
	maxMessagesPerSecond: 20,
	maxFailedJoinsPerSocket: 5,
	maxFailedJoinsPerIp: 30,
	maxBufferedBytes: 64 * 1024,
};

export const ROOM_CODE_LENGTH = 6;
// 32 symbols without 0/O or 1/I, which are easily confused when read aloud
const ROOM_CODE_CHARS = 'ABCDEFGHJKLMNPQRSTUVWXYZ23456789';

const FAILED_JOIN_WINDOW_MS = 60_000;
const MIN_DRUM_SIZE = 10;
const MAX_DRUM_SIZE = 200;
const THEMES = ['default', 'christmas', 'summer'];

// WebSocket close codes
const POLICY_VIOLATION = 1008;
const MESSAGE_TOO_BIG = 1009;

export interface GameUpdate {
	drum: boolean[];
	lastBall: number | null;
	drumSize: number;
	isGameActive: boolean;
	theme: string;
}

interface Room {
	id: string;
	host: WebSocket;
	players: Set<WebSocket>;
	/** Last game state, sent to players when they join. */
	state?: GameUpdate;
}

function isRecord(value: unknown): value is Record<string, unknown> {
	return typeof value === 'object' && value !== null && !Array.isArray(value);
}

/** Returns a copy with only the known fields, or null if it is not valid. */
export function parseGameUpdate(value: unknown): GameUpdate | null {
	if (!isRecord(value)) return null;
	const { drum, lastBall, drumSize, isGameActive, theme } = value;

	if (
		typeof drumSize !== 'number' || !Number.isInteger(drumSize) ||
		drumSize < MIN_DRUM_SIZE || drumSize > MAX_DRUM_SIZE
	) return null;
	if (
		!Array.isArray(drum) || drum.length !== drumSize ||
		!drum.every((ball) => typeof ball === 'boolean')
	) return null;
	if (
		lastBall !== null &&
		(typeof lastBall !== 'number' || drum[lastBall - 1] !== true)
	) return null;
	if (typeof isGameActive !== 'boolean') return null;
	if (typeof theme !== 'string' || !THEMES.includes(theme)) return null;

	return { drum, lastBall, drumSize, isGameActive, theme };
}

export function generateRoomCode(): string {
	const bytes = crypto.getRandomValues(new Uint8Array(ROOM_CODE_LENGTH));
	// 256 is a multiple of the 32 symbols, so the modulo adds no bias
	return Array.from(
		bytes,
		(byte) => ROOM_CODE_CHARS[byte % ROOM_CODE_CHARS.length],
	).join('');
}

/** Browsers always send Origin; reject pages served from other sites. */
function isAllowedOrigin(req: Request): boolean {
	const origin = req.headers.get('origin');
	if (origin === null) return true;
	try {
		return new URL(origin).host === req.headers.get('host');
	} catch {
		return false;
	}
}

export function isWebSocketRequest(req: Request): boolean {
	return req.headers.get('upgrade')?.toLowerCase() === 'websocket';
}

export function createRoomHandler(
	overrides: Partial<RoomLimits> = {},
): (req: Request, ip: string) => Response {
	const limits = { ...DEFAULT_LIMITS, ...overrides };
	const rooms = new Map<string, Room>();
	const failedJoins = new Map<string, { count: number; resetAt: number }>();
	let connections = 0;

	function send(socket: WebSocket, message: unknown) {
		if (socket.readyState !== WebSocket.OPEN) return;
		if (socket.bufferedAmount > limits.maxBufferedBytes) {
			socket.close(POLICY_VIOLATION, 'Too slow');
			return;
		}
		socket.send(JSON.stringify(message));
	}

	function isBlocked(ip: string): boolean {
		const entry = failedJoins.get(ip);
		return entry !== undefined && entry.resetAt > Date.now() &&
			entry.count >= limits.maxFailedJoinsPerIp;
	}

	function recordFailedJoin(ip: string) {
		const now = Date.now();
		const entry = failedJoins.get(ip);
		if (entry && entry.resetAt > now) {
			entry.count++;
			return;
		}
		for (const [key, { resetAt }] of failedJoins) {
			if (resetAt <= now) failedJoins.delete(key);
		}
		failedJoins.set(ip, { count: 1, resetAt: now + FAILED_JOIN_WINDOW_MS });
	}

	return (req, ip) => {
		if (!isAllowedOrigin(req)) {
			return new Response('Forbidden origin', { status: 403 });
		}
		if (connections >= limits.maxConnections) {
			return new Response('Too many connections', { status: 503 });
		}

		const { socket, response } = Deno.upgradeWebSocket(req);
		connections++;

		// A connection belongs to one room at most, as host or as player
		let room: Room | undefined;
		let wrongCodes = 0;
		let windowStart = 0;
		let messagesInWindow = 0;

		function sendError(message: string) {
			send(socket, { type: 'ERROR', message });
		}

		function createRoom() {
			if (room) return sendError('Already in a room');
			if (rooms.size >= limits.maxRooms) {
				return sendError('Server is full, try again later');
			}
			let id: string;
			do {
				id = generateRoomCode();
			} while (rooms.has(id));
			room = { id, host: socket, players: new Set() };
			rooms.set(id, room);
			send(socket, { type: 'ROOM_CREATED', roomId: id });
		}

		function joinRoom(code: unknown) {
			if (room) return sendError('Already in a room');
			if (isBlocked(ip)) {
				return sendError('Too many attempts, try again later');
			}
			const found = typeof code === 'string'
				? rooms.get(code.toUpperCase())
				: undefined;
			if (!found) {
				recordFailedJoin(ip);
				sendError('Room not found');
				if (++wrongCodes >= limits.maxFailedJoinsPerSocket) {
					socket.close(POLICY_VIOLATION, 'Too many attempts');
				}
				return;
			}
			if (found.players.size >= limits.maxPlayersPerRoom) {
				return sendError('Room is full');
			}
			room = found;
			room.players.add(socket);
			send(socket, { type: 'JOINED_ROOM', roomId: room.id });
			if (room.state) {
				send(socket, { type: 'GAME_UPDATE', payload: room.state });
			}
		}

		function updateGame(payload: unknown) {
			if (!room || room.host !== socket) return;
			const state = parseGameUpdate(payload);
			if (!state) return sendError('Invalid game update');
			room.state = state;
			for (const player of room.players) {
				send(player, { type: 'GAME_UPDATE', payload: state });
			}
		}

		socket.onmessage = ({ data }) => {
			// Messages already queued can still arrive after closing
			if (socket.readyState !== WebSocket.OPEN) return;

			const now = Date.now();
			if (now - windowStart >= 1000) {
				windowStart = now;
				messagesInWindow = 0;
			}
			if (++messagesInWindow > limits.maxMessagesPerSecond) {
				return socket.close(POLICY_VIOLATION, 'Too many messages');
			}
			if (typeof data !== 'string') {
				return socket.close(POLICY_VIOLATION, 'Text messages only');
			}
			if (data.length > limits.maxMessageLength) {
				return socket.close(MESSAGE_TOO_BIG, 'Message too big');
			}

			let message: unknown;
			try {
				message = JSON.parse(data);
			} catch {
				return sendError('Invalid message');
			}
			if (!isRecord(message)) return sendError('Invalid message');

			switch (message.type) {
				case 'CREATE_ROOM':
					return createRoom();
				case 'JOIN_ROOM':
					return joinRoom(message.roomId);
				case 'GAME_UPDATE':
					return updateGame(message.payload);
				default:
					return sendError('Invalid message');
			}
		};

		socket.onclose = () => {
			connections--;
			if (!room) return;
			if (room.host === socket) {
				rooms.delete(room.id);
				for (const player of room.players) {
					send(player, { type: 'HOST_DISCONNECTED' });
				}
			} else {
				room.players.delete(socket);
			}
		};

		return response;
	};
}
