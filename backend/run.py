import os

import uvicorn


def main() -> None:
    uvicorn.run(
        "backend.main:app",
        host="127.0.0.1",
        port=int(os.environ.get("PORT", "8500")),
    )


if __name__ == "__main__":
    main()
