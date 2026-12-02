# Copyright (c) 2026 OpenBKN. All rights reserved.
# Licensed under the Apache License, Version 2.0. See the LICENSE file in the project root.

"""Error types, mirroring the TypeScript SDK's semantics.

`HttpError` carries the same next-step hints as `src/api/http.ts`, so an AppKey
401 tells the caller to re-issue the key rather than to retry, and a deploy that
demands a managed lifecycle session says where to get one.
"""

from __future__ import annotations

import json
from typing import Any

from .edition import EditionRequirement, edition_message

__all__ = [
    "AuthError",
    "BknError",
    "EditionRequired",
    "EditionToolRequired",
    "FormatVersionError",
    "HttpError",
    "InputError",
    "ObjectNotFound",
    "PlatformVersionError",
    "ProfessionalEditionRequired",
    "ProfessionalToolRequired",
    "SchemaDriftError",
    "ToolError",
    "lifecycle_hint",
]


class BknError(Exception):
    """Base for every error this runtime raises on purpose."""


class InputError(BknError):
    """Caller-side mistake: missing credentials, bad arguments, unusable filter."""


class AuthError(BknError):
    """A sign-in that did not happen: denied, expired, mismatched, or refused.

    `error` is the OAuth error code (`access_denied`, `invalid_grant`, …) or one
    of this SDK's own (`state_mismatch`, `timeout`, `registration_unavailable`);
    `description` is the platform's `error_description` when it sent one. Neither
    ever holds a token, so the message is safe to log.
    """

    def __init__(
        self, message: str, *, error: str | None = None, description: str | None = None
    ) -> None:
        super().__init__(message)
        self.error = error
        self.description = description


class PlatformVersionError(BknError):
    """The platform states a version older than this runtime supports; nothing was sent."""


class HttpError(BknError):
    """Non-2xx response, with the body and a next-step hint when one applies."""

    def __init__(
        self,
        status: int,
        reason: str,
        body: str,
        hint: str | None = None,
    ) -> None:
        message = f"HTTP {status} {reason}".rstrip()
        if body:
            message = f"{message}: {body[:2000]}"
        if hint:
            message = f"{message}\n\n{hint}"
        super().__init__(message)
        self.status = status
        self.reason = reason
        self.body = body
        self.hint = hint

    @property
    def payload(self) -> Any:
        """The body parsed as JSON, or None when it is not JSON."""
        return _parse_json(self.body)


class ToolError(BknError):
    """Structured MCP tool failure.

    `retryable` is honored rather than guessed at: `conversation_required` is
    `retryable: false` and means the session was never opened, which is a runtime
    bug to surface — not a condition to retry into.
    """

    def __init__(
        self,
        code: str,
        message: str,
        *,
        required_action: str | None = None,
        retryable: bool = False,
        retry_after_ms: int | None = None,
        receipt: dict[str, Any] | None = None,
    ) -> None:
        super().__init__(f"{code}: {message}")
        self.code = code
        #: The platform's own words, without the code prefix — so a caller that
        #: re-raises with more context can quote them rather than the whole line.
        self.message = message
        self.required_action = required_action
        self.retryable = retryable
        self.retry_after_ms = retry_after_ms
        #: The operation receipt the refusal came with, where there was one.
        self.receipt = receipt


class EditionRequired(HttpError):
    """A feature the platform's edition does not include.

    Still an `HttpError` carrying the original status and body, so existing
    handlers keep working; `feature` names what the platform lacks, `required` the
    edition it needs and `current` the platform's own. Raised only when the
    platform's edition was read and ranks below the minimum, never otherwise.
    """

    def __init__(
        self,
        feature: str,
        original: HttpError,
        *,
        required: str = "professional",
        current: str = "community",
        plural: bool = True,
        or_higher: bool = False,
    ) -> None:
        super().__init__(original.status, original.reason, original.body, original.hint)
        self.feature = feature
        self.required = required
        self.current = current
        self.args = (
            edition_message(EditionRequirement(feature, required, plural, or_higher), current),
        )


#: The name from before the required edition varied; the same class.
ProfessionalEditionRequired = EditionRequired


class EditionToolRequired(ToolError):
    """An MCP tool the platform's edition does not register.

    Still a `ToolError`; `feature`, `required` and `current` as on `EditionRequired`.
    """

    def __init__(
        self,
        feature: str,
        tool: str,
        original: ToolError,
        *,
        required: str = "professional",
        current: str = "community",
        plural: bool = True,
    ) -> None:
        sentence = edition_message(EditionRequirement(feature, required, plural), current)
        super().__init__(
            original.code,
            f"{sentence[:-1]} (tool {tool} is not available).",
            required_action=original.required_action,
            retryable=original.retryable,
            retry_after_ms=original.retry_after_ms,
            receipt=original.receipt,
        )
        self.feature = feature
        self.required = required
        self.current = current


#: The name from before the required edition varied; the same class.
ProfessionalToolRequired = EditionToolRequired


class SchemaDriftError(BknError):
    """The live schema no longer matches the fingerprint the package was generated from."""


class FormatVersionError(BknError):
    """The generated package's emitted-code format is outside the runtime's supported range."""


class ObjectNotFound(BknError):
    """`get()` found no instance for the given primary key."""


# ---- next-step hints --------------------------------------------------------

#: `required_action` values a deploy sends when a request lacks a `bkn_context`.
#: `create_conversation` is a value, not a tool to call: a 0.1.5 deploy still
#: answers it, and `bkn_start_interaction` alone mints both ids there.
LIFECYCLE_ACTIONS = frozenset(
    {
        "create_conversation",
        "start_interaction",
        "ensure_operation",
        "bkn_start_interaction",
    }
)

#: Error codes that mean the same thing when a body names no action.
LIFECYCLE_CODES = frozenset({"conversation_required", "interaction_required"})


def hint_for(token: str, status: int, body: str) -> str | None:
    """Status-specific guidance, matching `hintFor` in `src/api/http.ts`.

    An AppKey (`bak_…`) 401 means the key is invalid / expired / revoked or its
    owner was disabled — re-issue it; there is no login or refresh to fall back on.
    """
    if status == 401 and token.startswith("bak_"):
        return (
            "AppKey invalid / expired / revoked / owner disabled — re-issue with "
            "`openbkn appkey create` (or `appkey regenerate <id>`). Do not auto-retry."
        )
    return lifecycle_hint(body)


def lifecycle_hint(body: str) -> str | None:
    """Guidance when a deploy rejects a request for want of a lifecycle session.

    Returns None for every other error, so any body can be passed in.
    """
    if (
        required_action(body) not in LIFECYCLE_ACTIONS | LIFECYCLE_CODES
        and error_code(body) not in LIFECYCLE_CODES
    ):
        return None
    return (
        "This deploy requires a managed lifecycle session: the request needs a `bkn_context` "
        "with conversation_id and interaction_id, both returned by `bkn_start_interaction`. "
        "`openbkn context info` lists the deploy's lifecycle tools."
    )


def required_action(body: str) -> str | None:
    """`required_action` from a JSON error body, or None.

    Nested under `error` on the lifecycle envelope; at the top level of a flat
    `ErrorCompact`-style body. The nested one wins where both are present.
    """
    return _error_field(body, "required_action")


def error_code(body: str) -> str | None:
    """The error `code` from a JSON error body, nested or top-level, or None."""
    return _error_field(body, "code")


def _error_field(body: str, name: str) -> str | None:
    parsed = _parse_json(body)
    if not isinstance(parsed, dict):
        return None
    error = parsed.get("error")
    nested = error.get(name) if isinstance(error, dict) else None
    if isinstance(nested, str):
        return nested
    value = parsed.get(name)
    return value if isinstance(value, str) else None


def _parse_json(body: str) -> Any:
    try:
        return json.loads(body)
    except (ValueError, TypeError):
        return None
