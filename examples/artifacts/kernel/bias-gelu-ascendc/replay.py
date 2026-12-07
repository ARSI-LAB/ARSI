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


def prepare_calls(candidate, problem, *, case_id, seed, rtol, atol):
    if case_id != "recorded":
        raise ValueError(f"Unknown recorded case {case_id}")
    bind_candidate_call(candidate, "ascendc_build_once")()

    def unit(index):
        invocation = problem.get_ascendc_invocation(index)
        outputs = tensors(invocation["output"])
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

        invocation_id = str(invocation["index"])
        invoke = bind_candidate_call(
            candidate, "_ascendc_impl", invocation["args"], invocation["kwargs"],
            invocation_id=invocation_id,
        )
        return invocation_id, reset, invoke, verify

    return [unit(index) for index in range(problem._ASCENDC_INVOCATION_COUNT)]
