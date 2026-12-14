"""Vercel function: POST /api/categorize-one (single-transaction category)."""

import os
import sys

sys.path.insert(0, os.path.dirname(os.path.dirname(os.path.abspath(__file__))))

from server import AiHandler  # noqa: E402


class handler(AiHandler):
    def do_POST(self):  # noqa: N802 - stdlib signature
        self.path = "/categorize-one"
        super().do_POST()
