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

"""Replay the task's recorded Triton-Ascend call against the caller's input."""

import torch

from replay_contract import bind_candidate_call


def tensors(value):
    return tuple(value) if isinstance(value, (tuple, list)) else (value,)


def prepare_calls(candidate, problem, *, case_id, seed, rtol, atol):
    if case_id != "fixed":
        raise ValueError(f"Unknown recorded case {case_id}")
    init = problem.get_init_inputs() if hasattr(problem, "get_init_inputs") else []
    inputs = problem.get_inputs()
    if not isinstance(inputs, (list, tuple)):
        raise TypeError("get_inputs must return a positional argument list")
    input_args = tuple(inputs)
    input_snapshot = tuple(
        item.clone() for item in input_args if isinstance(item, torch.Tensor)
    )
    expected = tensors(problem.Model(*init)(*input_args))

    def reset():
        pass

    def verify(result):
        actual = tensors(result)
        if len(actual) != len(expected):
            raise AssertionError("Candidate output count differs from the reference")
        for value, reference in zip(actual, expected):
            if not isinstance(value, torch.Tensor):
                raise AssertionError("Candidate output must be a tensor")
            torch.testing.assert_close(
                value.detach().cpu(),
                reference.detach().cpu(),
                rtol=rtol,
                atol=atol,
            )
        for current, snapshot in zip(
            (item for item in input_args if isinstance(item, torch.Tensor)),
            input_snapshot,
        ):
            torch.testing.assert_close(
                current.detach().cpu(), snapshot.cpu(), rtol=0, atol=0
            )

    invocation_id = "0"
    invoke = bind_candidate_call(
        candidate, "kernel_function", input_args, invocation_id=invocation_id
    )
    return [(invocation_id, reset, invoke, verify)]
