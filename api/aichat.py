"""Vercel Python function: the finance AI service (chat, categorize, health).

The backend calls ``<AI_SERVICE_URL>/chat``, ``/categorize``, etc. In
production ``AI_SERVICE_URL`` points at ``https://<deployment>/api/aichat``
and vercel.json rewrites ``/api/aichat/(.*)`` here. This thin adapter maps
the last path segment back to the route names the stdlib handler expects
and reuses the exact same logic as the local server (``ai_service/``).
"""

import os
import sys

_HERE = os.path.dirname(os.path.abspath(__file__))
for _candidate in (
    os.path.join(os.path.dirname(_HERE), "ai_service"),
    os.path.join(_HERE, "ai_service"),
    os.path.join(os.getcwd(), "ai_service"),
    os.getcwd(),
):
    if os.path.isfile(os.path.join(_candidate, "server.py")):
        sys.path.insert(0, _candidate)
        break

from server import AiHandler  # noqa: E402

ROUTES = {
    "health": "/health",
    "chat": "/chat",
    "categorize": "/categorize",
    "categorize-one": "/categorize-one",
}


class handler(AiHandler):
    def _route(self):
        last = self.path.split("?", 1)[0].rstrip("/").rsplit("/", 1)[-1]
        self.path = ROUTES.get(last, "/" + last)

    def do_GET(self):  # noqa: N802 - stdlib signature
        self._route()
        super().do_GET()

    def do_POST(self):  # noqa: N802 - stdlib signature
        self._route()
        super().do_POST()
