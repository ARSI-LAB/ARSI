import { recordSchema } from './measurement.js';

export const editText = { type: 'string', minLength: 1, pattern: '\\S' };
const nullableEditText = { anyOf: [editText, { type: 'null' }] };
const editList = (minItems = 0) => ({
  type: 'array',
  uniqueItems: true,
  minItems,
  items: editText,
});
const positive = { type: 'integer', minimum: 1 };
const text = editText;

export type EditCitation = {
  round?: number;
  taskId: string;
  rollout: number;
  attemptId: string | null;
  path: string;
  startLine: number;
  endLine: number;
  quote: string;
  callId?: string;
};
const citationProps = {
  taskId: text,
  rollout: positive,
  attemptId: nullableEditText,
  path: text,
  startLine: positive,
  endLine: positive,
  quote: { ...text, maxLength: 500 },
};
const editCitations = (minItems = 0) => ({
  type: 'array',
  minItems,
  uniqueItems: true,
  items: recordSchema(
    { ...citationProps, callId: text, round: { type: 'integer', minimum: 0 } },
    Object.keys(citationProps),
  ),
});

export type EditPattern = {
  patternId: string;
  trigger: string;
  observedFailure: string;
  citations: EditCitation[];
  counterEvidence: EditCitation[];
};
const editPatternSchema = recordSchema({
  patternId: text,
  trigger: text,
  observedFailure: text,
  citations: editCitations(1),
  counterEvidence: editCitations(),
});
export type EditSpan = {
  path: string;
  beforeStart: number;
  beforeEnd: number;
  afterStart: number;
  afterEnd: number;
};
export type EditChange = {
  changeId: string;
  action: 'add' | 'modify' | 'delete' | 'revert';
  componentLayer: string;
  componentIds: string[];
  files: string[];
  description: string;
  rationale: string;
  whyThisComponent: string;
  patternIds: string[];
  targetTasks: string[];
  expectedBehavior: string;
  expectedOutcome: string;
  riskTasks: string[];
  groupId?: string;
  atomic?: boolean;
  spans?: EditSpan[];
  revertsChangeId?: string;
  supersedesChangeIds?: string[];
};
export type EditResponse = {
  targetChangeId: string;
  disposition: 'keep' | 'revert' | 'replace' | 'investigate';
  reason: string;
  resultingChangeIds: string[];
  citations?: EditCitation[];
};
export type ChangeManifest = {
  changes: EditChange[];
  patterns: EditPattern[];
  responses: EditResponse[];
};
const common = {
  changeId: text,
  action: { enum: ['add', 'modify', 'delete', 'revert'] },
  componentLayer: { ...text, default: 'file' },
  componentIds: { ...editList(), default: [] },
  files: editList(1),
  description: text,
  patternIds: { ...editList(), default: [] },
  targetTasks: { ...editList(), default: [] },
  riskTasks: { ...editList(), default: [] },
};
const hypothesis = {
  rationale: text,
  whyThisComponent: text,
  expectedBehavior: text,
  expectedOutcome: text,
};
const changeSchema = {
  ...recordSchema(
    {
      ...common,
      ...hypothesis,
      groupId: text,
      atomic: { type: 'boolean' },
      revertsChangeId: text,
      supersedesChangeIds: editList(1),
      spans: {
        type: 'array',
        minItems: 1,
        items: recordSchema({
          path: text,
          beforeStart: positive,
          beforeEnd: positive,
          afterStart: positive,
          afterEnd: positive,
        }),
      },
    },
    [
      ...Object.keys(common).filter(
        (k) => k !== 'riskTasks' && k !== 'componentIds',
      ),
      ...Object.keys(hypothesis),
    ],
  ),
  if: { properties: { action: { const: 'revert' } } },
  then: {
    required: ['revertsChangeId'],
    not: {
      anyOf: [{ required: ['spans'] }, { required: ['supersedesChangeIds'] }],
    },
  },
  else: {
    not: { required: ['revertsChangeId'] },
  },
};
export const changeManifestSchema = recordSchema(
  {
    changes: { type: 'array', minItems: 1, items: changeSchema },
    patterns: { type: 'array', items: editPatternSchema, default: [] },
    responses: {
      type: 'array',
      default: [],
      items: recordSchema(
        {
          targetChangeId: text,
          disposition: { enum: ['keep', 'revert', 'replace', 'investigate'] },
          reason: text,
          resultingChangeIds: editList(),
          citations: editCitations(1),
        },
        ['targetChangeId', 'disposition', 'reason', 'resultingChangeIds'],
      ),
    },
  },
  ['changes', 'patterns', 'responses'],
);
