// Copyright (c) Huawei Technologies Co., Ltd. 2026. All rights reserved.
import assert from 'node:assert/strict';
import test from 'node:test';
import { checkRecordedTask } from '../../src/plugins/evaluator-operatorbench/schema.js';
import {
  workloadScenarios,
  isObservedMetricPath,
} from '../../src/plugins/shared/operator-attempt/metric-evidence.js';

test('workload scenarios show frequency and separate device and host costs without creating counter citations', () => {
  assert.equal(workloadScenarios({}), undefined);
  const groups = workloadScenarios({
    fullCall: {
      layouts: [
        {
          key: 'stride',
          representative: '3',
          invocationIds: ['3', '1', '2'],
          samples: [
            { resetUs: 1, submitUs: 3, deviceUs: 7 },
            { resetUs: 3, submitUs: 5, deviceUs: 9 },
          ],
        },
      ],
    },
  });
  assert.deepEqual(groups?.groups, [
    {
      key: 'stride',
      representative: '3',
      frequency: 3,
      resetMeanUs: 2,
      submitMeanUs: 4,
      deviceMeanUs: 8,
    },
  ]);
  assert.equal(
    isObservedMetricPath('/workloadScenarios/groups/0/deviceMeanUs'),
    false,
  );
});

test('recorded timing preflight does not require a new SDK for legacy tasks', () => {
  const enabled = { recordedRanking: true };
  checkRecordedTask({}, false, 'triton-ascend', {});
  checkRecordedTask(
    { recordedRanking: false, profileLayouts: false },
    false,
    'ascendc',
    {},
  );
  assert.throws(
    () => checkRecordedTask({ profileLayouts: true }, true, 'ascendc', {}),
    /requires recordedRanking/,
  );
  assert.throws(
    () => checkRecordedTask(enabled, false, 'ascendc', {}),
    /replay.py/,
  );
  assert.throws(
    () => checkRecordedTask(enabled, true, 'triton-ascend', {}),
    /Ascend C/,
  );
  assert.throws(
    () => checkRecordedTask(enabled, true, 'ascendc', {}),
    /Update the SDK/,
  );
  checkRecordedTask(enabled, true, 'ascendc', {
    parseKernelRecordedTiming: () => {},
  });
});
