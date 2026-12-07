"""Check the transpose-copy replay contract using CPU PyTorch."""

import runpy
import sys
import unittest
from pathlib import Path
from types import SimpleNamespace

import torch


root = Path(__file__).resolve().parents[2]
sys.path.insert(0, str(root / "node_modules/arsi-evaluator/dist/plugins/benchmarks/operator/kernel/runtime"))
prepare_calls = runpy.run_path(
    str(root / "examples/artifacts/kernel/transpose-copy-triton/task/replay.py")
)["prepare_calls"]


def transpose_copy(source):
    return source.T.contiguous()


class TransposeCopyReplay(unittest.TestCase):
    def replay(self, kernel):
        problem = SimpleNamespace(
            get_inputs=lambda: [torch.arange(12, dtype=torch.float16).reshape(3, 4)],
            Model=lambda: transpose_copy,
        )
        [(case_id, reset, invoke, verify)] = prepare_calls(
            SimpleNamespace(kernel_function=kernel), problem, case_id="fixed", seed=42, rtol=0, atol=0,
        )
        self.assertEqual(case_id, "fixed")
        reset()
        verify(invoke())

    def test_correct_copy(self):
        self.replay(transpose_copy)

    def test_same_inputs_after_different_candidate_imports(self):
        observed = []

        def get_inputs():
            source = torch.rand(3, 4)
            observed.append(source)
            return [source]

        problem = SimpleNamespace(get_inputs=get_inputs, Model=lambda: transpose_copy)
        for consumed in (1, 2):
            torch.rand(consumed)
            prepare_calls(SimpleNamespace(kernel_function=transpose_copy), problem,
                          case_id="fixed", seed=42, rtol=0, atol=0)
        torch.testing.assert_close(*observed, rtol=0, atol=0)

    def test_invalid_outputs(self):
        for kernel in (lambda x: x.T, lambda x: x.view(4, 3), lambda x: torch.zeros_like(transpose_copy(x))):
            with self.subTest(kernel=kernel), self.assertRaises(AssertionError):
                self.replay(kernel)

    def test_changed_input(self):
        def changes_input(source):
            result = transpose_copy(source)
            source.zero_()
            return result

        with self.assertRaises(AssertionError):
            self.replay(changes_input)


if __name__ == "__main__":
    unittest.main()
