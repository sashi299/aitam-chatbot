"""CLI entrypoint: python -m worker <command>."""

from .worker import main

if __name__ == "__main__":
    raise SystemExit(main())
