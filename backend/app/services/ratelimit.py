"""Small in-memory rate limiter (one server process).

Good enough for a single uvicorn worker. If the app is ever run with several workers, move these counters
into the database so all workers share them.
"""

from __future__ import annotations

import time

from fastapi import HTTPException

MAX_KEYS = 20000  # hard cap so a flood of different keys cannot grow memory without limit


class RateLimiter:
    def __init__(self, name: str, limit: int, window_seconds: int, message: str):
        self.name = name
        self.limit = limit
        self.window = window_seconds
        self.message = message
        self._hits: dict[str, list[float]] = {}

    def _recent(self, key: str, now: float) -> list[float]:
        recent = [t for t in self._hits.get(key, []) if now - t < self.window]
        if recent:
            self._hits[key] = recent
        else:
            self._hits.pop(key, None)
        return recent

    def blocked(self, key: str) -> bool:
        return len(self._recent(key, time.monotonic())) >= self.limit

    def check(self, key: str) -> None:
        """Raise 429 if `key` has used up its allowance (does not count a hit)."""
        if self.blocked(key):
            raise HTTPException(429, self.message)

    def hit(self, key: str) -> None:
        now = time.monotonic()
        if len(self._hits) >= MAX_KEYS and key not in self._hits:
            self._prune(now)
            if len(self._hits) >= MAX_KEYS:
                self._hits.pop(next(iter(self._hits)))  # drop the oldest key
        recent = self._recent(key, now)
        recent.append(now)
        self._hits[key] = recent

    def consume(self, key: str) -> None:
        """Count a hit and raise 429 when that went over the limit."""
        self.check(key)
        self.hit(key)

    def clear(self, key: str) -> None:
        self._hits.pop(key, None)

    def reset(self) -> None:
        self._hits.clear()

    def _prune(self, now: float) -> None:
        for key in list(self._hits):
            self._recent(key, now)


# One limiter per risky action. Limits are per visitor IP unless the name says otherwise.
login_ip = RateLimiter("login_ip", 20, 15 * 60, "Too many sign-in tries. Please wait 15 minutes and try again.")
login_email = RateLimiter("login_email", 5, 15 * 60, "Too many wrong passwords. Please wait 15 minutes and try again.")
signup_ip = RateLimiter("signup_ip", 5, 3600, "Too many sign-up tries from here. Please try again in an hour.")
code_ip = RateLimiter("code_ip", 20, 10 * 60, "Too many tries. Please wait 10 minutes and try again.")
mail_email = RateLimiter("mail_email", 5, 3600, "We already sent several emails to this address. Please try again in an hour.")
forgot_ip = RateLimiter("forgot_ip", 10, 3600, "Too many tries from here. Please try again in an hour.")
password_user = RateLimiter("password_user", 5, 15 * 60, "Too many wrong passwords. Please wait 15 minutes and try again.")
upload_user = RateLimiter("upload_user", 30, 60, "You are uploading photos very fast. Please wait a minute and try again.")
invite_user = RateLimiter("invite_user", 20, 3600, "You have sent a lot of invitations. Please try again in an hour.")

ALL = [login_ip, login_email, signup_ip, code_ip, mail_email, forgot_ip, password_user, upload_user, invite_user]


def reset_all() -> None:
    for limiter in ALL:
        limiter.reset()


def configure_upload_limit(per_minute: int) -> None:
    upload_user.limit = max(1, per_minute)


def configure_invite_limit(per_hour: int) -> None:
    invite_user.limit = max(1, per_hour)
