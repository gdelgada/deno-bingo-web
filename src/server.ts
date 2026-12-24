import { dirname, fromFileUrl, join } from '@std/path';
import { load } from '@std/dotenv';
import { createHandler } from './handler.ts';
import { createRoomHandler, isWebSocketRequest } from './rooms.ts';

// Load environment variables from .env file
try {
	await load({ export: true });
	console.log('✅ Environment variables loaded from .env file');
} catch {
	// .env file is optional, continue without it
	console.log('ℹ️  No .env file found, using system environment variables');
}

const PORT = parseInt(Deno.env.get('SERVER_PORT') || '8000', 10);

// Get the directory where this server file is located (Windows-safe)
const serverDir = dirname(fromFileUrl(import.meta.url));
// Public directory is at the root of the project
const publicDir = Deno.env.get('PUBLIC_DIR') || join(serverDir, '../public');

console.log(`🎱 Bingo Master Web Server`);
console.log(`🌐 Server running at http://localhost:${PORT}/`);
console.log(`📂 Serving files from: ${publicDir}`);
console.log(
	`\n✨ Open your browser and navigate to http://localhost:${PORT}\n`,
);
console.log(
	`📱 To play with others, use the computer's local IP address instead of localhost (e.g., http://192.168.1.X:${PORT})\n`,
);

const serveStatic = createHandler(publicDir);
const serveRooms = createRoomHandler();

Deno.serve({ port: PORT }, (req, info) => {
	if (isWebSocketRequest(req)) {
		return serveRooms(req, info.remoteAddr.hostname);
	}
	return serveStatic(req);
});
