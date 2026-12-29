// Copyright 2026 Huawei Technologies Co., Ltd.
//
// Licensed under the Apache License, Version 2.0 (the "License");
// you may not use this file except in compliance with the License.
// You may obtain a copy of the License at
//
//     http://www.apache.org/licenses/LICENSE-2.0
//
// Unless required by applicable law or agreed to in writing, software
// distributed under the License is distributed on an "AS IS" BASIS,
// WITHOUT WARRANTIES OR CONDITIONS OF ANY KIND, either express or implied.
// See the License for the specific language governing permissions and
// limitations under the License.

import { definePolicy, type JsonObject } from 'arsi/policy';

export default definePolicy({
  id: 'policy.memory.dreaming',
  description: 'Review scoped experience and organize verified findings.',
  require: { stage: 'contract.memory.stage' },
  async run(ctx) {
    const lead = await ctx.invoke('stage', { role: 'lead' });
    const reports: JsonObject[] = [];
    let findings = Array.isArray(lead.findings) && lead.findings.length > 0;
    if (!Array.isArray(lead.tasks))
      throw new Error('Memory Lead did not return its tasks');
    for (const task of lead.tasks) {
      const report = await ctx.invoke('stage', { role: 'analyzer', task });
      reports.push(report);
      findings ||= Array.isArray(report.findings) && report.findings.length > 0;
    }
    return findings ? ctx.invoke('stage', { role: 'organizer', reports }) : {};
  },
});
