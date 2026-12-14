"""Vercel function: GET /api/health.

The backend's AI routes call `<AI_SERVICE_URL>/health`; on Vercel the AI
service is deployed as file-based Python functions under /api, so this thin
adapter normalises the path and reuses the exact same handler logic as the
local stdlib server.
"""

import os
import sys

sys.path.insert(0, os.path.dirname(os.path.dirname(os.path.abspath(__file__))))

from server import AiHandler  # noqa: E402


class handler(AiHandler):
    def do_GET(self):  # noqa: N802 - stdlib signature
        self.path = "/health"
        super().do_GET()
