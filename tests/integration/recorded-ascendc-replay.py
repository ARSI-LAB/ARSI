# Copyright 2026 Huawei Technologies Co., Ltd.
#
# Licensed under the Apache License, Version 2.0 (the "License");
# you may not use this file except in compliance with the License.
# You may obtain a copy of the License at
#
#     http://www.apache.org/licenses/LICENSE-2.0
#
# Unless required by applicable law or agreed to in writing, software
# distributed under the License is distributed on an "AS IS" BASIS,
# WITHOUT WARRANTIES OR CONDITIONS OF ANY KIND, either express or implied.
# See the License for the specific language governing permissions and
# limitations under the License.

"""Run with a CPU PyTorch interpreter; the recorded-call adapter needs no NPU here."""

from pathlib import Path
from tempfile import TemporaryDirectory
from types import SimpleNamespace
import runpy
import sys
import unittest

import torch


root = Path(__file__).resolve().parents[2]
# The installed SDK places this module next to its evaluator worker.
runtime = root / "node_modules/arsi-evaluator/dist/domains/operator/benchmarks/kernel/runtime"
sys.path.insert(0, str(runtime))
prepare_calls = runpy.run_path(
    str(root / "examples/artifacts/kernel/bias-gelu-ascendc/replay.py")
)["prepare_calls"]


class RecordedWriteback(unittest.TestCase):
    def prepare(self, invoke, reference=None, *, inputs=(), kwargs=None, storage=None):
        storage = torch.tensor([0.0, 1.0, 0.0]) if storage is None else storage
        out = storage[1:2]
        other = torch.zeros(2)
        outputs = (out, other)
        with TemporaryDirectory() as directory:
            path = Path(directory) / "ref.pt"
            torch.save(reference if reference is not None else (torch.tensor([3.0]), torch.ones(2)), path)
            problem = SimpleNamespace(
                _ASCENDC_INVOCATION_COUNT=1,
                get_ascendc_invocation=lambda _: {
                    "index": 0, "output": outputs, "has_output_init": True,
                    "reference_path": path, "args": (*inputs, *outputs), "kwargs": kwargs or {},
                },
            )
            candidate = SimpleNamespace(ascendc_build_once=lambda: None, _ascendc_impl=invoke)
            unit, = prepare_calls(candidate, problem, case_id="recorded", seed=42, rtol=0, atol=0)
        return outputs, unit

    def test_repeated_writeback_preserves_caller_aliases(self):
        outputs, (_, reset, invoke, verify) = self.prepare(lambda a, b: (a.add_(2), b.add_(1)))
        aliases = tuple(x.detach() for x in outputs)
        for _ in range(2):
            reset()
            verify(invoke())
            torch.testing.assert_close(aliases[0], torch.tensor([3.0]))
            torch.testing.assert_close(aliases[1], torch.ones(2))

    def test_same_object_rebound_to_an_equal_result_is_rejected(self):
        outputs, (_, reset, invoke, verify) = self.prepare(lambda a, b: (a.add_(2), b.set_(b + 1)))
        original_second = outputs[1].detach()
        reset()
        result = invoke()
        self.assertIs(result[1], outputs[1])
        torch.testing.assert_close(original_second, torch.zeros(2))
        with self.assertRaises(AssertionError):
            verify(result)

    def test_shifted_output_on_the_same_storage_is_rejected(self):
        outputs, (_, reset, invoke, verify) = self.prepare(
            lambda a, b: (a.set_(a.untyped_storage(), 0, (1,), (1,)).fill_(3), b.add_(1))
        )
        original_address = outputs[0].untyped_storage().data_ptr()
        reset()
        result = invoke()
        self.assertEqual(original_address, result[0].untyped_storage().data_ptr())
        with self.assertRaises(AssertionError):
            verify(result)

    def test_ignored_singleton_stride_still_belongs_to_the_caller(self):
        outputs, (_, reset, invoke, verify) = self.prepare(
            lambda a, b: (a.as_strided_((1,), (2,)).fill_(3), b.add_(1))
        )
        original_address = outputs[0].data_ptr()
        reset()
        result = invoke()
        self.assertEqual(original_address, result[0].data_ptr())
        with self.assertRaises(AssertionError):
            verify(result)

    def test_correct_outputs_do_not_excuse_read_only_input_mutation(self):
        def mutate(x, a, b):
            x.add_(1)
            return a.add_(2), b.add_(1)

        _, (_, reset, invoke, verify) = self.prepare(mutate, inputs=(torch.ones(2),))
        reset()
        with self.assertRaisesRegex(AssertionError, "input"):
            verify(invoke())

    def test_keyword_input_rebinding_is_rejected_even_for_equal_values(self):
        def rebind(a, b, *, tensors):
            tensors[0].set_(tensors[0].clone())
            return a.add_(2), b.add_(1)

        _, (_, reset, invoke, verify) = self.prepare(rebind, kwargs={"tensors": [torch.ones(2)]})
        reset()
        with self.assertRaisesRegex(AssertionError, "input"):
            verify(invoke())

    def test_only_the_output_region_of_shared_storage_is_writable(self):
        storage = torch.tensor([0.0, 1.0, 0.0])

        def update(x, a, b):
            x[1].add_(2)
            return a, b.add_(1)

        _, (_, reset, invoke, verify) = self.prepare(update, inputs=(storage,), storage=storage)
        reset()
        verify(invoke())
        reset()
        storage[0].add_(1)
        with self.assertRaisesRegex(AssertionError, "input"):
            verify(invoke())

    def test_malformed_reference_fails_during_preparation(self):
        for wrong in ([1], torch.zeros(3), torch.zeros(2, dtype=torch.int32), torch.full((2,), float("nan"))):
            with self.subTest(reference=wrong), self.assertRaises(ValueError):
                self.prepare(lambda *args: args, reference=(torch.tensor([3.0]), wrong))


if __name__ == "__main__":
    unittest.main()
