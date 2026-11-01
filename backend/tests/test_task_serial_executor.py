import importlib.util
import pathlib
import threading
import time
import unittest

ROOT = pathlib.Path(__file__).resolve().parents[1]
MODULE_PATH = ROOT / "app" / "services" / "task_serial_executor.py"
spec = importlib.util.spec_from_file_location("task_serial_executor", MODULE_PATH)
if spec is None or spec.loader is None:
    raise ImportError("task_serial_executor module spec not found")
task_serial_executor = importlib.util.module_from_spec(spec)
spec.loader.exec_module(task_serial_executor)
SerialTaskExecutor = task_serial_executor.SerialTaskExecutor


class TestTaskSerialExecutor(unittest.TestCase):
    """SerialTaskExecutor 现为 ConcurrentTaskExecutor 的兼容别名（默认 3 worker）。

    下界由 max_workers=1 保证串行；上界不再断言并发，避免依赖计时的并发断言。
    """

    def _peak_active(self, executor, workers):
        state_lock = threading.Lock()
        state = {"active": 0, "peak_active": 0}

        def critical_work():
            with state_lock:
                state["active"] += 1
                state["peak_active"] = max(state["peak_active"], state["active"])
            time.sleep(0.05)
            with state_lock:
                state["active"] -= 1

        threads = [
            threading.Thread(target=lambda: executor.run(critical_work))
            for _ in range(workers)
        ]
        for t in threads:
            t.start()
        for t in threads:
            t.join()
        executor.shutdown()
        return state["peak_active"]

    def test_single_worker_serializes_tasks(self):
        executor = SerialTaskExecutor(max_workers=1)
        self.assertEqual(self._peak_active(executor, 2), 1)

    def test_executor_runs_tasks_concurrently(self):
        executor = SerialTaskExecutor(max_workers=2)
        self.assertEqual(self._peak_active(executor, 2), 2)


if __name__ == "__main__":
    unittest.main()
