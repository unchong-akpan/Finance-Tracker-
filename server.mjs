// Vercel entry point — exposes the Express app as a single Vercel Function.
// Vercel recognizes server.{js,mjs,...} at the project root and uses the
// default export as the request handler. Local development still runs
// backend/server.js directly via the npm scripts (no change there).
import app from './backend/server.js';

export default app;
