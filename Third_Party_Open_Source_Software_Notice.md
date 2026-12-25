# Third-party software notices

ARSI uses the [Apache License 2.0](LICENSE) for its original code. The materials below retain their upstream notices and terms. Paths refer to the source repository unless marked as package paths.

## Dashboard

The card, input and table components in `web/components/ui/` include portions of [shadcn/ui](https://github.com/shadcn-ui/ui/tree/c257f688cf4de7ec10cc1be84cad29cd4631182c/apps/v4/registry/new-york-v4/ui). ARSI changes the card layout, input styles and keyboard access to overflowing tables. The original components carry the [MIT license](https://github.com/shadcn-ui/ui/blob/c257f688cf4de7ec10cc1be84cad29cd4631182c/LICENSE.md) reproduced below.

```text
MIT License

Copyright (c) 2023 shadcn

Permission is hereby granted, free of charge, to any person obtaining a copy
of this software and associated documentation files (the "Software"), to deal
in the Software without restriction, including without limitation the rights
to use, copy, modify, merge, publish, distribute, sublicense, and/or sell
copies of the Software, and to permit persons to whom the Software is
furnished to do so, subject to the following conditions:

The above copyright notice and this permission notice shall be included in all
copies or substantial portions of the Software.

THE SOFTWARE IS PROVIDED "AS IS", WITHOUT WARRANTY OF ANY KIND, EXPRESS OR
IMPLIED, INCLUDING BUT NOT LIMITED TO THE WARRANTIES OF MERCHANTABILITY,
FITNESS FOR A PARTICULAR PURPOSE AND NONINFRINGEMENT. IN NO EVENT SHALL THE
AUTHORS OR COPYRIGHT HOLDERS BE LIABLE FOR ANY CLAIM, DAMAGES OR OTHER
LIABILITY, WHETHER IN AN ACTION OF CONTRACT, TORT OR OTHERWISE, ARISING FROM,
OUT OF OR IN CONNECTION WITH THE SOFTWARE OR THE USE OR OTHER DEALINGS IN THE
SOFTWARE.
```

The dashboard build records bundled dependency versions, license identifiers and license texts in the package file `dist/src/entries/web/public/third-party-licenses.txt`. This includes [Recharts](https://github.com/recharts/recharts), which provides the chart primitives under the MIT license.

## Bundled Evaluator

The `arsi` package bundles [ARSI-Evaluator](https://github.com/ARSI-LAB/ARSI-Evaluator/tree/394d33d470058895ed3b6312c0b1d421dd3b7e34) as `arsi-evaluator`. The locked revision is `394d33d470058895ed3b6312c0b1d421dd3b7e34` (tag `0.0.9`). Its Apache 2.0 license ships in `node_modules/arsi-evaluator/LICENSE` inside the package. Other dependencies carry their own licenses.

## Operator prompts and examples

- The Ascend C and Triton prompts in `src/policies/operator-search/prompts-ascendc/` and `src/policies/operator-search/prompts-triton/` adapt `ngo-agent` revision `a50b21135d492c077c05de16d122724c06d2f346`. Each file identifies the upstream templates, the ARSI changes and the Apache 2.0 license. Copyright (c) Huawei Technologies Co., Ltd. 2026. All rights reserved.
- In `examples/artifacts/kernel/transpose-copy-triton/prompts-triton/`, `diagnose.md` and `summarize.md` retain the Apache 2.0 notices of NVIDIA CORPORATION & AFFILIATES. `generate.md` and `repair.md` retain the Apache 2.0 notices of Meta Platforms, Inc. and affiliates.
- The same example contains three task files from `qianchuan_top3_kernel`. Its README records the original and normalized file digests. `task/test.py` retains the Apache 2.0 notice of Meta Platforms, Inc. and affiliates. The supplied `baseline/input.py` and `task/problem.py` have no file-level copyright notice. The project does not assign them a new one.

## Test data

`tests/fixtures/reflection/paragraphs-and-table.docx` comes from `test/test-data/tables.docx` in [Mammoth](https://github.com/mwilliamson/mammoth.js) 1.11.0. Copyright (c) 2013, Michael Williamson. The accompanying `tests/fixtures/reflection/MAMMOTH-LICENSE` contains the full BSD 2-Clause terms.
