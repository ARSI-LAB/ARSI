"""Replay the fixed transpose-copy case through its public kernel entrypoint."""

import torch
from replay_contract import bind_candidate_call


def prepare_calls(candidate, problem, *, case_id, seed, rtol, atol):
    if case_id != "fixed":
        raise ValueError(f"Unknown transpose-copy case {case_id}")
    # Candidate imports can consume random numbers before the adapter runs.
    torch.manual_seed(seed)
    (source,) = problem.get_inputs()
    input_storage = source.untyped_storage().data_ptr()
    original = source.clone()
    expected = problem.Model()(original)
    invoke = bind_candidate_call(candidate, "kernel_function", (source,), invocation_id=case_id)

    def reset():
        # The caller supplies a read-only input and no output buffer.
        pass

    def verify(result):
        if not isinstance(result, torch.Tensor) or not result.is_contiguous():
            raise AssertionError("Expected a contiguous output tensor")
        if source.untyped_storage().data_ptr() != input_storage:
            raise AssertionError("The candidate replaced the input storage")
        if result.untyped_storage().data_ptr() == input_storage:
            raise AssertionError("The output must have independent storage")
        torch.testing.assert_close(result, expected, rtol=rtol, atol=atol)
        torch.testing.assert_close(source, original, rtol=0, atol=0, check_stride=True)

    return [(case_id, reset, invoke, verify)]
