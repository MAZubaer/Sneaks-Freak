// Ports used only by the browser tests, so they never clash with `npm run dev`
// (8000/5173) and never reuse a server that might use the main database.
export const API_PORT = { plain: 8100, demo: 8101 } as const
export const WEB_PORT = { plain: 5180, demo: 5181 } as const

export const PLAIN_URL = `http://localhost:${WEB_PORT.plain}`
export const DEMO_URL = `http://localhost:${WEB_PORT.demo}`
