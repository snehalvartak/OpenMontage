"""Stand-ins for Google's HTTP session, shared by the YouTube tests."""


class FakeResponse:
    def __init__(self, status=200, body=None):
        self.status_code = status
        self._body = {} if body is None else body
        self.ok = status < 400

    def json(self):
        if isinstance(self._body, Exception):
            raise self._body
        return self._body


class FakeSession:
    """Returns queued responses in order and records what was asked."""

    def __init__(self, responses):
        self.responses = list(responses)
        self.calls = []

    def request(self, method, url, params=None, json=None, timeout=None):
        assert timeout, "every request needs a timeout"
        self.calls.append((method, url, params, json))
        item = self.responses.pop(0)
        if isinstance(item, Exception):
            raise item
        return item


def api_error(status, reason, message="Google says no"):
    return FakeResponse(
        status,
        {"error": {"code": status, "message": message, "errors": [{"reason": reason}]}},
    )
