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

"""Replay the task's recorded Ascend C ABI against all caller-owned outputs."""

import torch
from replay_contract import bind_candidate_call


def tensors(value):
    return tuple(value) if isinstance(value, (tuple, list)) else (value,)


def buffer_layout(tensor):
    return (
        tensor.device,
        tensor.dtype,
        tensor.untyped_storage().data_ptr(),
        tensor.storage_offset(),
        tuple(tensor.shape),
        tensor.stride(),
    )


def argument_tensors(value):
    if isinstance(value, torch.Tensor):
        yield value
    elif isinstance(value, (tuple, list, dict)):
        for item in value.values() if isinstance(value, dict) else value:
            yield from argument_tensors(item)


def input_snapshots(invocation, outputs):
    # An input view can overlap an output without making the whole allocation writable.
    seen = {id(output) for output in outputs}
    for tensor in argument_tensors((invocation["args"], invocation["kwargs"])):
        if id(tensor) in seen:
            continue
        seen.add(id(tensor))
        layout = buffer_layout(tensor)
        mask = None
        for output in outputs:
            if buffer_layout(output)[:3] != layout[:3]:
                continue
            if mask is None:
                slots = tensor.untyped_storage().nbytes() // tensor.element_size()
                mask = torch.ones(slots, dtype=torch.bool, device="cpu")
            mask.as_strided(output.shape, output.stride(), output.storage_offset()).fill_(False)
        if mask is not None:
            mask = mask.as_strided(tensor.shape, tensor.stride(), tensor.storage_offset())
        snapshot = tensor.detach().to(device="cpu", copy=True)
        yield tensor, layout, mask, snapshot if mask is None else snapshot[mask]


def prepare_calls(candidate, problem, *, case_id, seed, rtol, atol):
    if case_id != "recorded":
        raise ValueError(f"Unknown recorded case {case_id}")
    bind_candidate_call(candidate, "ascendc_build_once")()

    def unit(index):
        invocation = problem.get_ascendc_invocation(index)
        outputs = tensors(invocation["output"])
        inputs = tuple(input_snapshots(invocation, outputs))
        # Retain the caller's views even if the candidate rebinds a Tensor with set_().
        caller_views = tuple(t.detach() for t in outputs)
        layouts = tuple(buffer_layout(t) for t in caller_views)
        initial = tuple(t.clone() for t in caller_views) if invocation["has_output_init"] else ()
        reference = tensors(torch.load(invocation["reference_path"], weights_only=True, map_location="cpu"))
        if len(reference) != len(outputs):
            raise ValueError("Recorded references and output slots differ in length")

        for index, (view, expected) in enumerate(zip(caller_views, reference)):
            if not isinstance(expected, torch.Tensor) or view.shape != expected.shape or view.dtype != expected.dtype:
                raise ValueError(f"Recorded reference {index} differs from its output slot shape or dtype")
            if not torch.isfinite(expected).all().item():
                raise ValueError(f"Recorded reference {index} has nonfinite values")

        def reset():
            for output, snapshot in zip(caller_views, initial):
                output.copy_(snapshot)

        def verify(result):
            actual = tensors(result)
            if len(actual) != len(outputs) or any(a is not b for a, b in zip(actual, outputs)):
                raise AssertionError("Candidate must return every supplied output buffer in order")
            for output, view, layout, expected in zip(outputs, caller_views, layouts, reference):
                if buffer_layout(output) != layout:
                    raise AssertionError("Candidate changed a supplied output buffer's storage or layout")
                torch.testing.assert_close(view.cpu(), expected, rtol=rtol, atol=atol)
            for tensor, layout, mask, snapshot in inputs:
                if buffer_layout(tensor) != layout:
                    raise AssertionError("Candidate changed an input tensor's storage or layout")
                current = tensor.detach().cpu()
                if mask is not None:
                    current = current[mask]
                torch.testing.assert_close(
                    current, snapshot, rtol=0, atol=0, equal_nan=True,
                    msg="Candidate modified a read-only input",
                )

        invocation_id = str(invocation["index"])
        invoke = bind_candidate_call(
            candidate, "_ascendc_impl", invocation["args"], invocation["kwargs"],
            invocation_id=invocation_id,
        )
        return invocation_id, reset, invoke, verify

    return [unit(index) for index in range(problem._ASCENDC_INVOCATION_COUNT)]
