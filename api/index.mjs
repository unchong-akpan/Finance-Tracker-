// Vercel Function entry — exposes the Express app for every /api/* request.
// Static files (frontend/dist) are served by Vercel's CDN; API calls are
// rewritten here from vercel.json. Locally, backend/server.js still runs
// directly via the npm scripts (no change there).
import app from '../server.mjs';

export default app;
