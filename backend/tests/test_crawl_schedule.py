import asyncio
import unittest
from types import SimpleNamespace
from unittest.mock import AsyncMock, patch

from backend.main import schedule_crawls


class CrawlerScheduleTests(unittest.IsolatedAsyncioTestCase):
    async def test_scheduler_starts_a_crawl_after_two_hours(self):
        app = SimpleNamespace(state=SimpleNamespace(store=object(), crawl_task=None))
        with patch("backend.main.asyncio.sleep", new_callable=AsyncMock) as sleep, \
             patch("backend.main.run_crawl", new_callable=AsyncMock) as run:
            sleep.side_effect = [None, asyncio.CancelledError]
            with self.assertRaises(asyncio.CancelledError):
                await schedule_crawls(app)
            await app.state.crawl_task
        sleep.assert_any_await(7200)
        run.assert_awaited_once_with(app.state.store)

    async def test_scheduler_does_not_overlap_a_running_crawl(self):
        current = asyncio.current_task()
        app = SimpleNamespace(state=SimpleNamespace(store=object(), crawl_task=current))
        with patch("backend.main.asyncio.sleep", new_callable=AsyncMock) as sleep, \
             patch("backend.main.run_crawl", new_callable=AsyncMock) as run:
            sleep.side_effect = [None, asyncio.CancelledError]
            with self.assertRaises(asyncio.CancelledError):
                await schedule_crawls(app)
        run.assert_not_called()


if __name__ == "__main__":
    unittest.main()
