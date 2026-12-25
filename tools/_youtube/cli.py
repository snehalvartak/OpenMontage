"""Sign in to or disconnect from YouTube.

    .venv/bin/python -m tools._youtube.cli login read
    .venv/bin/python -m tools._youtube.cli disconnect --yes
"""

from __future__ import annotations

import argparse
import sys

from lib.env_loader import load_env
from tools._youtube import auth
from tools._youtube.client import YouTubeAPIError


def main(argv: list[str] | None = None) -> int:
    parser = argparse.ArgumentParser(prog="tools._youtube.cli", description="YouTube sign-in")
    commands = parser.add_subparsers(dest="command", required=True)
    login = commands.add_parser("login", help="sign in through the browser")
    login.add_argument("kind", choices=sorted(auth.SCOPES))
    disconnect = commands.add_parser("disconnect", help="cancel access and delete YouTube data")
    disconnect.add_argument("--yes", action="store_true", help="really do it")
    args = parser.parse_args(argv)
    load_env()

    if args.command == "disconnect":
        if not args.yes:
            print(
                "This cancels access and deletes the sign-in, video links, snapshots, thumbnail "
                "reports and niche listings. Your notes stay. To go ahead, add --yes"
            )
            return 2
        print("\n".join(auth.disconnect()) or "Nothing to remove.")
        return 0

    try:
        data = auth.login(args.kind)
    except (auth.YouTubeAuthError, YouTubeAPIError) as error:
        print(error, file=sys.stderr)
        return 1
    print(f"Signed in: {data['title']} (channel locked)")
    print("Daily thumbnail reports: on")
    return 0


if __name__ == "__main__":
    sys.exit(main())
